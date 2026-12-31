import { createHash, randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { verifyToken, liveUser } from '../middleware/auth.js';
import { expireActingAssignments } from '../services/authorityLifecycle.js';
import { affectedQuery, subscribable } from '../../../client/src/api/syncPolicy.js';

// No role-wide rooms: a subscription is checked using that connection's Bearer
// token against the same authorized JSON GET used by the page. Every delivery
// is therefore re-authorized by the existing route, college scope, role and
// acting authority middleware.
let io;
let origin;
let timer;
let expiryTimer;
let running = false;
let expiryRunning = false;
let sequence = 0;
const pending = new Set();
const subscriptions = new Map();
const fingerprint = (status, body) => createHash('sha256').update(`${status}:${body}`).digest('hex');
export const syncMetrics = {
  checks: 0,
  invalidations: 0,
  events: 0,
  deliveries: 0,
  denials: 0,
  errors: 0,
  lastAt: null
};

// Tokens are never used as map keys or logged; the registry is keyed by a
// digest so a memory inspection cannot recover another session's credential.
const tokenKey = (token) => createHash('sha256').update(String(token || '')).digest('hex');
const keyFor = (token, url) => `${tokenKey(token)}:${url}`;

async function snapshot(entry) {
  syncMetrics.checks += 1;
  const response = await fetch(`${origin}${entry.url}`, {
    headers: { Authorization: `Bearer ${entry.token}`, 'X-DMS-Sync-Read': '1' },
    redirect: 'error', signal: AbortSignal.timeout(8000)
  });
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > 4 * 1024 * 1024) throw new Error('Query response too large');
  const text = await response.text();
  if (text.length > 4 * 1024 * 1024) throw new Error('Query response too large');
  const isJson = Boolean(response.headers.get('content-type')?.includes('application/json'));
  // Successful subscriptions must be JSON APIs. Denied/error responses may be
  // empty or non-JSON while still carrying the authoritative 401/403/404.
  if (response.status >= 200 && response.status < 300 && !isJson) {
    throw new Error('Only authorized JSON queries can be subscribed');
  }
  return { status: response.status, hash: fingerprint(response.status, text) };
}

function detachEntry(entry) {
  for (const socket of [...entry.sockets]) {
    socket.data.keys?.delete(entry.key);
    entry.sockets.delete(socket);
  }
  if (subscriptions.get(entry.key) === entry) subscriptions.delete(entry.key);
}

async function performCheck(entry, correlationId) {
  if (!io || !entry.sockets.size || subscriptions.get(entry.key) !== entry) return;
  let next;
  try {
    next = await snapshot(entry);
  } catch {
    syncMetrics.errors += 1;
    // The 25-second active-view revalidation recovers transient network or
    // process failures. A failed snapshot never revokes access or emits data.
    return;
  }
  const denied = [401, 403, 404].includes(next.status);
  // 5xx and other unexpected statuses are transient and never revoke access or
  // masquerade as a successful read.
  if (!denied && (next.status < 200 || next.status >= 300)) return;
  if (subscriptions.get(entry.key) !== entry) return;

  const previous = entry.hash;
  const changed = Boolean(previous && previous !== next.hash);
  entry.hash = next.hash;
  if (!changed) return;

  const event = {
    id: randomUUID(),
    type: 'query.invalidated',
    url: entry.url,
    at: new Date().toISOString(),
    denied
  };
  // Preserve the exact legacy `sync` payload while publishing safe delivery
  // metadata (sequence/correlation) on a separate channel for observability
  // and duplicate/out-of-order protection. No mutation path or other user's
  // data is included in metadata.
  const deliveredAt = new Date().toISOString();
  let delivered = 0;
  for (const socket of [...entry.sockets]) {
    if (!socket.connected || !entry.sockets.has(socket)) {
      entry.sockets.delete(socket);
      socket.data.keys?.delete(entry.key);
      continue;
    }
    const meta = {
      id: randomUUID(),
      type: 'sync.meta',
      eventId: event.id,
      sequence: ++sequence,
      correlationId: correlationId || randomUUID(),
      url: entry.url,
      denied,
      status: next.status,
      at: event.at,
      deliveredAt
    };
    // Deliver the legacy data-change event first, then its metadata, so a
    // client never observes metadata for an event it has not yet processed.
    socket.emit('sync', event);
    socket.emit('sync.meta', meta);
    if (denied && next.status === 401) {
      socket.emit('auth.expired', { at: event.at });
    }
    delivered += 1;
  }
  syncMetrics.events += 1;
  syncMetrics.deliveries += delivered;
  syncMetrics.invalidations += delivered;
  syncMetrics.lastAt = event.at;
  if (denied) syncMetrics.denials += delivered;

  // Never keep a subscription alive after access has been revoked. The client
  // clears stale data immediately and re-subscribes after a later successful
  // authorized read if access is restored.
  if (denied) detachEntry(entry);
  else if (!entry.sockets.size) detachEntry(entry);
}

// Serialize checks per token+URL entry. Multiple writes coalesce into one extra
// pass instead of racing snapshots and emitting duplicate/out-of-order events.
function check(entry, correlationId) {
  if (entry.running) {
    entry.again = true;
    return entry.running;
  }
  entry.running = (async () => {
    try {
      do {
        entry.again = false;
        await performCheck(entry, correlationId);
      } while (entry.again && entry.sockets.size && subscriptions.get(entry.key) === entry);
    } finally {
      entry.running = null;
    }
  })();
  return entry.running;
}

async function flush() {
  timer = null;
  if (running || !io) return;
  running = true;
  const paths = [...pending];
  pending.clear();
  const correlationId = randomUUID();
  try {
    const entries = [...subscriptions.values()].filter((entry) =>
      entry.sockets.size && paths.some((path) => affectedQuery(entry.url, path)));
    // Bound internal HTTP/DB work and coalesce duplicate token+URL subscriptions.
    for (let i = 0; i < entries.length; i += 8) {
      await Promise.all(entries.slice(i, i + 8).map((entry) => check(entry, correlationId)));
    }
  } finally {
    running = false;
    if (pending.size && io) timer = setTimeout(flush, 100);
  }
}

export function invalidateAfterWrite(path) {
  if (!io || !path) return;
  // Query strings are cache-busting/filter inputs, never distinct mutations.
  pending.add(String(path).split('#')[0].split('?')[0]);
  if (!timer && !running) timer = setTimeout(flush, 100);
}

// Capture successful operations after the response finishes. Reads, previews,
// failed writes and aborted HTTP requests do not publish success invalidations.
export function synchronizationMiddleware(req, res, next) {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)
      && !/\/preview|\/login|\/active-role/.test(req.path)) {
    res.once('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        invalidateAfterWrite(String(req.originalUrl || '').split('?')[0]);
      }
    });
  }
  next();
}

export function attachRealtime(server) {
  if (io) return io;
  origin = `http://127.0.0.1:${server.address().port}`;
  io = new Server(server, {
    path: '/socket.io',
    cors: { origin: process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',') : true }
  });
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      socket.data.user = await liveUser(verifyToken(token));
      socket.data.token = token;
      socket.data.keys = new Set();
      socket.data.pending = new Map();
      next();
    } catch (error) {
      // Keep a machine-readable reason so the browser can stop retrying an
      // expired/revoked session instead of entering a reconnect loop.
      const authError = new Error(error?.status ? error.message : 'Unauthorized');
      authError.data = { code: error?.status ? 'AUTH_REVOKED' : 'UNAUTHORIZED', status: error?.status || 401 };
      next(authError);
    }
  });
  io.on('connection', (socket) => {
    const remove = (key) => {
      const entry = subscriptions.get(key);
      entry?.sockets.delete(socket);
      if (entry && !entry.sockets.size) subscriptions.delete(key);
      socket.data.keys?.delete(key);
    };
    const cancelPending = (url) => {
      if (socket.data.pending?.has(url)) socket.data.pending.delete(url);
    };
    socket.on('query.subscribe', async (url, acknowledge = () => {}) => {
      const pending = socket.data.pending;
      const total = (socket.data.keys?.size || 0) + (pending?.size || 0);
      if (!socket.connected || !subscribable(url) || total >= 32) {
        return acknowledge({ ok: false });
      }
      const token = socket.data.token;
      const key = keyFor(token, url);
      // Track this subscribe before awaiting the authorization snapshot so a
      // concurrent unsubscribe/disconnect cancels registration cleanly.
      const ticket = Symbol(url);
      const tickets = pending.get(url) || new Set();
      tickets.add(ticket);
      pending.set(url, tickets);
      const stillWanted = () => socket.connected && Boolean(pending.get(url)?.has(ticket));
      const finish = (result) => {
        const current = pending.get(url);
        current?.delete(ticket);
        if (current && !current.size) pending.delete(url);
        acknowledge(result);
      };

      let entry = subscriptions.get(key);
      let created = false;
      if (!entry) {
        // Enforce authorization before registering the subscription. A denied
        // initial GET is never acknowledged as a successful subscription and
        // never seeds a hash that could later leak a change notification.
        let initial;
        try {
          initial = await snapshot({ url, token });
        } catch {
          return finish({ ok: false, error: 'UNAVAILABLE' });
        }
        if (!stillWanted()) return finish({ ok: false, cancelled: true });
        if ([401, 403, 404].includes(initial.status)) {
          if (initial.status === 401) socket.emit('auth.expired', { at: new Date().toISOString() });
          return finish({ ok: false, denied: true, status: initial.status });
        }
        if (initial.status < 200 || initial.status >= 300) {
          return finish({ ok: false, status: initial.status });
        }
        entry = subscriptions.get(key);
        if (!entry) {
          entry = { key, url, token, sockets: new Set(), hash: initial.hash };
          subscriptions.set(key, entry);
          created = true;
        }
      }
      if (!stillWanted()) {
        if (created && !entry.sockets.size && subscriptions.get(key) === entry) subscriptions.delete(key);
        return finish({ ok: false, cancelled: true });
      }
      entry.sockets.add(socket);
      socket.data.keys.add(key);
      if (!socket.connected) {
        remove(key);
        return finish({ ok: false });
      }
      finish({ ok: true });
    });
    socket.on('query.unsubscribe', (url) => {
      cancelPending(url);
      remove(keyFor(socket.data.token, url));
    });
    socket.on('disconnect', () => {
      socket.data.pending?.clear();
      [...(socket.data.keys || [])].forEach(remove);
    });
  });

  // Time-based reconciliation: an acting appointment can expire while a page
  // and its socket remain open with no writes at all. Sweep only the colleges
  // with connected subscribers and publish via the same successful write path.
  expiryTimer = setInterval(() => { void reconcileActingExpiry(); }, 15000);
  expiryTimer.unref?.();
  return io;
}

/**
 * Reconcile time-expired acting appointments for colleges with live
 * subscribers. Exported so the periodic timer and tests share one code path.
 */
export async function reconcileActingExpiry() {
  // A sweep already in flight (e.g. the periodic timer) may have read the
  // database before the caller's appointment became stale. Wait for it, then
  // run a fresh sweep, so a call never reports "nothing expired" just because
  // the timer happened to be running. Expiry itself is claimed atomically in
  // expireActingAssignments, so overlapping sweeps cannot double-hand-over.
  let earlier = 0;
  while (expiryRunning) earlier += await expiryRunning.catch(() => 0);
  const sweep = sweepActingExpiry();
  expiryRunning = sweep;
  try {
    return earlier + await sweep;
  } finally {
    if (expiryRunning === sweep) expiryRunning = false;
  }
}

async function sweepActingExpiry() {
  if (!io || !subscriptions.size) return 0;
  const colleges = new Set();
  for (const entry of subscriptions.values()) {
    for (const socket of entry.sockets) {
      if (socket.connected) colleges.add(socket.data.user?.collegeId || 'MAIN');
    }
  }
  if (!colleges.size) return 0;
  let expiredCount = 0;
  for (const collegeId of colleges) {
    try {
      const expired = await expireActingAssignments({ collegeId });
      if (Array.isArray(expired)) expiredCount += expired.length;
    } catch {
      // The request middleware still enforces expiry on the next call.
    }
  }
  if (expiredCount && io) invalidateAfterWrite('/api/admin/acting-assignments');
  return expiredCount;
}

// Controller-level legacy emit calls remain backward compatible. HTTP writes
// are dispatched once by synchronizationMiddleware after success, never from a
// model post-save hook before the surrounding workflow finishes.
export function emitSync() { return false; }
export function getRealtime() { return io; }
export function closeRealtime() {
  clearTimeout(timer);
  timer = null;
  clearInterval(expiryTimer);
  expiryTimer = null;
  expiryRunning = false;
  pending.clear();
  subscriptions.clear();
  const current = io;
  io = null;
  return new Promise((resolve) => current ? current.close(() => resolve()) : resolve());
}

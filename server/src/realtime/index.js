import { createHash, randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { verifyToken, liveUser } from '../middleware/auth.js';
import { affectedQuery, subscribable } from '../../../client/src/api/syncPolicy.js';

// No role-wide rooms: a subscription is checked using that connection's Bearer
// token against the same authorized JSON GET used by the page.
let io;
let origin;
let timer;
let running = false;
const pending = new Set();
const subscriptions = new Map();
const fingerprint = (status, body) => createHash('sha256').update(`${status}:${body}`).digest('hex');
export const syncMetrics = { checks: 0, invalidations: 0 };

async function snapshot(entry) {
  syncMetrics.checks += 1;
  const response = await fetch(`${origin}${entry.url}`, {
    headers: { Authorization: `Bearer ${entry.token}`, 'X-DMS-Sync-Read': '1' },
    redirect: 'error', signal: AbortSignal.timeout(8000)
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Only authorized JSON queries can be subscribed');
  }
  const text = await response.text();
  if (text.length > 4 * 1024 * 1024) throw new Error('Query response too large');
  return { status: response.status, hash: fingerprint(response.status, text) };
}

async function check(entry) {
  try {
    const next = await snapshot(entry);
    if (next.status >= 500) return; // transient failures must not revoke access
    if (entry.hash && entry.hash !== next.hash) {
      const event = { id: randomUUID(), type: 'query.invalidated', url: entry.url,
        at: new Date().toISOString(), denied: [401, 403, 404].includes(next.status) };
      for (const socket of entry.sockets) socket.emit('sync', event);
      syncMetrics.invalidations += entry.sockets.size;
    }
    entry.hash = next.hash;
  } catch {
    // The 25-second active-view revalidation recovers network/process failures.
  }
}

async function flush() {
  timer = null;
  if (running || !io) return;
  running = true;
  const paths = [...pending];
  pending.clear();
  try {
    const entries = [...subscriptions.values()].filter((entry) =>
      paths.some((path) => affectedQuery(entry.url, path)));
    // Bound internal HTTP/DB work and coalesce duplicate token+URL subscriptions.
    for (let i = 0; i < entries.length; i += 8) {
      await Promise.all(entries.slice(i, i + 8).map(check));
    }
  } finally {
    running = false;
    if (pending.size && io) timer = setTimeout(flush, 100);
  }
}

export function invalidateAfterWrite(path) {
  if (!io) return;
  pending.add(path);
  if (!timer && !running) timer = setTimeout(flush, 100);
}

// Capture successful operations after the response finishes. Reads, previews,
// failed writes and aborted HTTP requests do not publish success invalidations.
export function synchronizationMiddleware(req, res, next) {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)
      && !/\/preview|\/login|\/active-role/.test(req.path)) {
    res.once('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) invalidateAfterWrite(req.originalUrl);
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
      next();
    } catch { next(new Error('Unauthorized')); }
  });
  io.on('connection', (socket) => {
    const remove = (key) => {
      const entry = subscriptions.get(key);
      entry?.sockets.delete(socket);
      if (entry && !entry.sockets.size) subscriptions.delete(key);
      socket.data.keys.delete(key);
    };
    socket.on('query.subscribe', async (url, acknowledge = () => {}) => {
      if (!subscribable(url) || socket.data.keys.size >= 32) return acknowledge({ ok: false });
      const token = socket.data.token;
      const key = `${token}:${url}`;
      let entry = subscriptions.get(key);
      if (!entry) {
        entry = { url, token, sockets: new Set(), hash: null };
        subscriptions.set(key, entry);
      }
      entry.sockets.add(socket);
      socket.data.keys.add(key);
      await check(entry);
      if (socket.connected && socket.data.keys.has(key)) acknowledge({ ok: true });
    });
    socket.on('query.unsubscribe', (url) => remove(`${socket.data.token}:${url}`));
    socket.on('disconnect', () => [...socket.data.keys].forEach(remove));
  });
  return io;
}

// Controller-level legacy emit calls remain backward compatible. HTTP writes
// are dispatched once by synchronizationMiddleware after success, never from a
// model post-save hook before the surrounding workflow finishes.
export function emitSync() { return false; }
export function getRealtime() { return io; }
export function closeRealtime() {
  clearTimeout(timer);
  timer = null;
  pending.clear();
  subscriptions.clear();
  const current = io;
  io = null;
  return new Promise((resolve) => current ? current.close(resolve) : resolve());
}

import api, { apiMessage } from './http';
import { subscribable } from './syncPolicy';

const queries = new Map();
let identity = '';
let watch = () => {};
let unwatch = () => {};
const empty = Object.freeze({
  data: null, error: '', loading: false, refreshing: false, denied: false, updatedAt: 0
});

function notify(entry) { entry.listeners.forEach((fn) => fn()); }
function update(entry, patch) {
  entry.state = { ...entry.state, ...patch };
  notify(entry);
}
export function resetQueries(token = '') {
  identity = token;
  for (const entry of queries.values()) {
    entry.generation += 1;
    entry.controller?.abort();
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.again = false;
    entry.lastRead = 0;
    entry.promise = null;
    entry.state = empty;
    notify(entry);
  }
}
export function setTransport(onWatch, onUnwatch) {
  watch = onWatch;
  unwatch = onUnwatch;
  for (const entry of queries.values()) if (entry.listeners.size) watch(entry.url);
}
export function activeQueries() {
  return [...queries.values()].filter((entry) => entry.listeners.size).map((entry) => entry.url);
}
export function query(url) {
  if (!queries.has(url)) queries.set(url, {
    url, state: empty, listeners: new Set(), generation: 0, promise: null, lastRead: 0,
    timer: null, controller: null, again: false
  });
  return queries.get(url);
}
export function listen(url, callback) {
  const entry = query(url);
  clearTimeout(entry.eviction);
  entry.listeners.add(callback);
  if (entry.listeners.size === 1 && subscribable(url)) watch(url);
  void read(url);
  return () => {
    entry.listeners.delete(callback);
    // StrictMode's immediate remount reuses the request and subscription.
    entry.eviction = setTimeout(() => {
      if (entry.listeners.size) return;
      unwatch(url);
      entry.generation += 1;
      entry.controller?.abort();
      clearTimeout(entry.timer);
      queries.delete(url);
    }, 0);
  };
}
export async function read(url, force = false) {
  const entry = query(url);
  if (!identity || !entry.listeners.size) return;
  if (entry.promise) {
    if (force) entry.again = true;
    return entry.promise;
  }
  if (!force && Date.now() - entry.lastRead < 1000 && entry.state.data !== null) return;
  const generation = ++entry.generation;
  const token = identity;
  const wasDenied = Boolean(entry.state.denied);
  const controller = new AbortController();
  entry.controller = controller;
  update(entry, { loading: entry.state.data === null, refreshing: true });
  entry.promise = api.get(url, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } })
    .then(({ data }) => {
      if (token !== identity || generation !== entry.generation) return;
      entry.lastRead = Date.now();
      // Stable reference for unchanged data prevents form-initialization effects
      // from running on focus/recovery/fallback reads.
      const same = JSON.stringify(data) === JSON.stringify(entry.state.data);
      update(entry, { data: same ? entry.state.data : data, error: '', loading: false,
        refreshing: false, denied: false, updatedAt: Date.now() });
      // A denied subscription was detached server-side. Once access is restored
      // and an authorized read succeeds again, re-register the active query.
      if (wasDenied && subscribable(url)) watch(url);
    })
    .catch((error) => {
      if (controller.signal.aborted || token !== identity || generation !== entry.generation) return;
      const denied = [401, 403, 404].includes(error.response?.status);
      update(entry, { ...(denied ? { data: null } : {}), denied, error: apiMessage(error, 'Could not load data'),
        loading: false, refreshing: false });
    })
    .finally(() => {
      if (generation !== entry.generation) return;
      entry.promise = null;
      if (entry.again) {
        entry.again = false;
        void read(url, true);
      }
    });
  return entry.promise;
}
export function invalidate(url, denied = false) {
  const entry = queries.get(url);
  if (!entry?.listeners.size) return;
  if (denied) {
    // Drop any in-flight authorized read immediately: its response predates
    // the access change and must never repopulate a now-unauthorized view.
    entry.generation += 1;
    entry.controller?.abort();
    entry.promise = null;
    update(entry, {
      data: null, denied: true, loading: false, refreshing: false,
      error: 'Access changed. Rechecking authorization…'
    });
  }
  if (entry.timer) return;
  entry.timer = setTimeout(() => { entry.timer = null; void read(url, true); }, 100);
}
export function revalidateActive() { activeQueries().forEach((url) => invalidate(url)); }
export function setQueryData(url, value) {
  const entry = query(url);
  update(entry, { data: typeof value === 'function' ? value(entry.state.data) : value });
}

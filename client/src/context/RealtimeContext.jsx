import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { invalidate, listen, query, revalidateActive, resetQueries, setTransport } from '../api/queryStore';
import { useAuth } from './AuthContext';

const RealtimeContext = createContext(null);
export const AUTH_CHANGED = 'dms:auth-changed';

const initialState = {
  connected: false,
  status: 'idle',
  lastSyncAt: null,
  error: ''
};

export function RealtimeProvider({ children }) {
  const { user, logout, updateLocalUser } = useAuth();
  const token = user ? localStorage.getItem('dms_token') : '';
  const authRef = useRef({ logout, updateLocalUser });
  authRef.current = { logout, updateLocalUser };
  const [state, setState] = useState(initialState);
  const resyncRef = useRef(() => {});

  useEffect(() => {
    resetQueries(token);
    if (!token) {
      resyncRef.current = () => {};
      setState(initialState);
      return undefined;
    }

    const offline = () => (typeof navigator !== 'undefined' && navigator.onLine === false);
    setState((current) => ({
      ...current, connected: false, status: offline() ? 'offline' : 'connecting', error: ''
    }));

    const unlistenSession = listen('/api/auth/me', () => {
      const current = query('/api/auth/me').state;
      if (current.denied) {
        authRef.current.logout();
        return;
      }
      if (current.data?.user) authRef.current.updateLocalUser(current.data.user);
    });
    revalidateActive();

    let disposed = false;
    let authFailed = false;
    let lastMetaSequence = 0;
    const seen = new Set();
    const remember = (id) => {
      if (!id || seen.has(id)) return false;
      seen.add(id);
      if (seen.size > 512) seen.delete(seen.values().next().value);
      return true;
    };
    const seenMeta = new Set();
    const rememberMeta = (id) => {
      if (!id || seenMeta.has(id)) return false;
      seenMeta.add(id);
      if (seenMeta.size > 512) seenMeta.delete(seenMeta.values().next().value);
      return true;
    };

    const socket = io({
      path: '/socket.io',
      autoConnect: false,
      auth: { token },
      reconnectionDelay: 500,
      reconnectionDelayMax: 10000,
      randomizationFactor: 0.5,
      timeout: 8000
    });

    const expireSession = () => {
      if (disposed || authFailed) return;
      authFailed = true;
      setState((current) => ({ ...current, connected: false, status: 'expired' }));
      try { socket.disconnect(); } catch { /* already closed */ }
      // A revoked/expired token cannot be recovered by retrying the socket.
      // Clear the session and let ProtectedRoute send the browser to /login.
      authRef.current.logout();
    };

    const subscribe = (url) => {
      if (!socket.connected) return;
      socket.emit('query.subscribe', url, (ack) => {
        if (!disposed && ack && ack.denied && ack.status === 401) expireSession();
      });
    };
    const unsubscribe = (url) => {
      if (socket.connected) socket.emit('query.unsubscribe', url);
    };

    socket.on('connect', () => {
      if (disposed || authFailed) return;
      setState((current) => ({
        ...current, connected: true, status: 'connected', error: ''
      }));
      setTransport(subscribe, unsubscribe);
      revalidateActive(); // includes changes missed before first/recovered connection
    });

    socket.on('connect_error', (error) => {
      if (disposed || authFailed) return;
      const code = error?.data?.code || '';
      const status = error?.data?.status;
      if (code === 'AUTH_REVOKED' || code === 'UNAUTHORIZED' || status === 401 || status === 403) {
        expireSession();
        return;
      }
      setState((current) => ({
        ...current,
        connected: false,
        status: offline() ? 'offline' : 'reconnecting',
        error: error?.message || 'Connection failed'
      }));
    });

    socket.on('disconnect', (reason) => {
      if (disposed || authFailed) return;
      setState((current) => ({
        ...current,
        connected: false,
        status: offline() ? 'offline'
          : reason === 'io client disconnect' ? 'idle' : 'reconnecting'
      }));
    });

    socket.on('sync', (event) => {
      if (disposed || authFailed || !event?.id || !remember(event.id)) return;
      if (event.type === 'query.invalidated') {
        invalidate(event.url, Boolean(event.denied));
        setState((current) => ({
          ...current, connected: true, status: 'connected',
          lastSyncAt: Date.now(), error: ''
        }));
      }
    });

    // Sequence/correlation metadata is delivered separately so the legacy
    // `sync` payload stays unchanged. It only updates freshness metadata and
    // ignores duplicates/out-of-order envelopes.
    socket.on('sync.meta', (meta) => {
      if (disposed || authFailed || !meta?.id) return;
      const sequence = Number(meta.sequence) || 0;
      if (sequence && sequence <= lastMetaSequence) return;
      if (!rememberMeta(meta.id)) return;
      if (sequence) lastMetaSequence = sequence;
      setState((current) => ({ ...current, lastSyncAt: Date.now() }));
    });

    socket.on('auth.expired', () => expireSession());

    // Single, visibility-aware safety net also recovers multi-instance/external
    // DB changes, time-dependent eligibility, and unavailable socket transport.
    const recover = () => {
      if (disposed || authFailed) return;
      if (offline()) {
        setState((current) => ({ ...current, connected: false, status: 'offline' }));
        return;
      }
      if (document.visibilityState === 'hidden') return;
      revalidateActive();
      if (!socket.connected && !socket.active) socket.connect();
    };
    resyncRef.current = recover;

    const interval = setInterval(recover, 25000);
    window.addEventListener('online', recover);
    window.addEventListener('offline', recover);
    window.addEventListener('focus', recover);
    document.addEventListener('visibilitychange', recover);
    socket.connect();

    return () => {
      disposed = true;
      resyncRef.current = () => {};
      unlistenSession();
      clearInterval(interval);
      window.removeEventListener('online', recover);
      window.removeEventListener('offline', recover);
      window.removeEventListener('focus', recover);
      document.removeEventListener('visibilitychange', recover);
      setTransport(() => {}, () => {});
      socket.removeAllListeners();
      socket.disconnect();
      resetQueries();
      setState(initialState);
    };
  }, [token]);

  const resync = useCallback(() => { resyncRef.current?.(); }, []);
  const value = {
    connected: state.connected,
    token,
    status: state.status,
    lastSyncAt: state.lastSyncAt,
    error: state.error,
    resync
  };
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export const useRealtime = () => useContext(RealtimeContext) || {
  connected: false, token: '', status: 'idle', lastSyncAt: null, error: '', resync: () => {}
};

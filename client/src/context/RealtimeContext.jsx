import { createContext, useContext, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { invalidate, listen, query, revalidateActive, resetQueries, setTransport } from '../api/queryStore';
import { useAuth } from './AuthContext';

const RealtimeContext = createContext(null);
export const AUTH_CHANGED = 'dms:auth-changed';
export function RealtimeProvider({ children }) {
  const { user, logout, updateLocalUser } = useAuth();
  const token = user ? localStorage.getItem('dms_token') : '';
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    resetQueries(token);
    if (!token) return undefined;
    const unlistenSession = listen('/api/auth/me', () => {
      const state = query('/api/auth/me').state;
      if (state.denied) { logout(); return; }
      if (state.data?.user) updateLocalUser(state.data.user);
    });
    revalidateActive();
    let disposed = false;
    const seen = new Set();
    const socket = io({ path: '/socket.io', autoConnect: false, auth: { token },
      reconnectionDelay: 500, reconnectionDelayMax: 10000, randomizationFactor: 0.5,
      timeout: 8000 });
    const subscribe = (url) => socket.connected && socket.emit('query.subscribe', url);
    const unsubscribe = (url) => socket.connected && socket.emit('query.unsubscribe', url);
    socket.on('connect', () => {
      if (disposed) return;
      setConnected(true);
      setTransport(subscribe, unsubscribe);
      revalidateActive(); // includes changes missed before first connection
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('sync', (event) => {
      if (disposed || !event?.id || seen.has(event.id)) return;
      seen.add(event.id);
      if (seen.size > 512) seen.delete(seen.values().next().value);
      if (event.type === 'query.invalidated') invalidate(event.url, event.denied);
    });
    // Single, visibility-aware safety net also recovers multi-instance/external
    // DB changes, time-dependent eligibility, and unavailable socket transport.
    const recover = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
      revalidateActive();
      if (!socket.connected) socket.connect();
    };
    const interval = setInterval(recover, 25000);
    window.addEventListener('online', recover);
    window.addEventListener('focus', recover);
    document.addEventListener('visibilitychange', recover);
    socket.connect();
    return () => {
      disposed = true;
      unlistenSession();
      clearInterval(interval);
      window.removeEventListener('online', recover);
      window.removeEventListener('focus', recover);
      document.removeEventListener('visibilitychange', recover);
      setTransport(() => {}, () => {});
      socket.removeAllListeners();
      socket.disconnect();
      resetQueries();
      setConnected(false);
    };
  }, [token]);
  return <RealtimeContext.Provider value={{ connected, token }}>{children}</RealtimeContext.Provider>;
}
export const useRealtime = () => useContext(RealtimeContext);

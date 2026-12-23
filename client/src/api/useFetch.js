import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { listen, query, read, setQueryData } from './queryStore';
import { useRealtime } from '../context/RealtimeContext';

const disabled = Object.freeze({
  data: null, loading: false, error: '', refreshing: false, denied: false, updatedAt: 0
});
// Existing Boolean second argument and {enabled} options remain compatible.
// The shared provider manages focus, reconnect and one 25s recovery scheduler;
// components do not open connections or create polling intervals.
export default function useFetch(url, options = true) {
  const enabled = typeof options === 'boolean' ? options : options.enabled !== false;
  const token = useRealtime()?.token;
  const active = Boolean(url && enabled && token);
  const subscribe = useCallback((callback) => active ? listen(url, callback) : () => {}, [url, active, token]);
  const getSnapshot = useCallback(() => active ? query(url).state : disabled, [url, active, token]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const reload = useCallback(() => { if (active) void read(url, true); }, [url, active]);
  const setData = useCallback((value) => setQueryData(url, value), [url]);
  useEffect(() => { if (active) void read(url); }, [url, active, token]);
  return { ...state,
    error: state.data !== null && !state.denied ? '' : state.error,
    backgroundError: state.data !== null ? state.error : '',
    stale: Boolean(state.denied),
    loading: active && state.data === null && !state.error ? true : state.loading, reload, setData };
}

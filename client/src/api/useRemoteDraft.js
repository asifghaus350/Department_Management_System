import { useEffect, useRef, useState } from 'react';

// Keep a draft separate from live query data. Compare serialized values so a
// refresh of unrelated fields does not create a false edit conflict.
export default function useRemoteDraft(remote) {
  const [draft, setDraft] = useState(null);
  const baseline = useRef('');
  const serialized = JSON.stringify(remote ?? null);
  const dirty = draft !== null;
  const conflict = dirty && baseline.current !== serialized;
  useEffect(() => {
    if (!dirty) baseline.current = serialized;
  }, [serialized, dirty]);
  const edit = (value) => {
    if (!dirty) baseline.current = serialized;
    setDraft(value);
  };
  const discard = () => {
    baseline.current = serialized;
    setDraft(null);
  };
  return [draft ?? remote, edit, conflict, discard];
}

import { useEffect, useRef, useState } from 'react';
import api, { apiMessage } from '../api/http';
import '../styles/portal.css';

// Shared, read-only conflict preview. The server applies exactly the same
// validation here as it does on save, review and publication; this panel never
// authorizes a write on its own.
const FIELDS = ['semesterId', 'day', 'time', 'startTime', 'endTime', 'roomno', 'courseId',
  'subjectId', 'facultyId', 'section', 'labGroup', 'batch', 'classType',
  'effectiveFrom', 'effectiveUntil'];

export default function ConflictPreview({ form = {}, excludeId, stage = 'draft', enabled = true }) {
  const [state, setState] = useState({ loading: false, data: null, error: '' });
  const seq = useRef(0);

  useEffect(() => {
    if (!enabled || !form.semesterId || !form.subjectId || !form.day) {
      seq.current += 1;
      setState({ loading: false, data: null, error: '' });
      return undefined;
    }
    const mine = ++seq.current;
    const controller = new AbortController();
    setState((prev) => ({ ...prev, loading: true, error: '' }));
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        FIELDS.forEach((key) => { if (form[key]) params.set(key, form[key]); });
        if (excludeId) params.set('excludeId', excludeId);
        params.set('stage', stage);
        const { data } = await api.get(`/api/timetable/conflicts/preview?${params.toString()}`, {
          signal: controller.signal
        });
        if (mine === seq.current) setState({ loading: false, data, error: '' });
      } catch (err) {
        if (controller.signal.aborted || mine !== seq.current) return;
        setState({ loading: false, data: null, error: apiMessage(err, 'Could not check conflicts') });
      }
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, excludeId, stage, ...FIELDS.map((key) => form[key])]);

  if (!enabled) return null;
  if (!form.semesterId || !form.subjectId) {
    return <div className="pt-hint info" role="status">Select a semester and subject to check conflicts.</div>;
  }
  if (state.loading) {
    return <div className="pt-hint info" role="status" aria-live="polite">Checking conflicts…</div>;
  }
  if (state.error) {
    return <div className="pt-hint warn" role="alert">Conflict check unavailable: {state.error}</div>;
  }
  if (!state.data) return null;

  const { data } = state;
  const config = data.configuration || {};
  return (
    <div className={data.ok ? 'pt-banner ok' : 'pt-banner bad'} role="status" aria-live="polite">
      <strong>{data.ok ? 'No scheduling conflicts detected' : `${data.conflicts.length} blocking conflict(s) detected`}</strong>
      {!data.ok && (
        <ul>
          {data.conflicts.map((issue, index) => (
            <li key={`${issue.type}-${index}`}>
              <span className="badge danger">{issue.type.replaceAll('_', ' ')}</span>{' '}
              {issue.message}{issue.field ? ` (check ${issue.field})` : ''}
            </li>
          ))}
        </ul>
      )}
      {data.warnings?.length > 0 && (
        <ul>
          {data.warnings.map((issue, index) => (
            <li key={`${issue.type}-${index}`}>
              <span className="badge warning">{issue.type.replaceAll('_', ' ')}</span>{' '}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
      <small className="muted-sm">
        Calendar: {config.calendar || 'not configured'} · Room capacity: {config.roomCapacity || 'not configured'}
        {data.eligibleStudents !== undefined ? ` · Eligible students: ${data.eligibleStudents}` : ''}
      </small>
      {!data.ok && data.alternatives && (
        <div className="pt-meta">
          {data.alternatives.rooms?.length > 0 && (
            <span className="muted-sm">Available rooms: {data.alternatives.rooms.map((r) => r.roomNo).join(', ')}</span>
          )}
          {data.alternatives.times?.length > 0 && (
            <span className="muted-sm">Available times: {data.alternatives.times.map((t) => `${t.startTime}–${t.endTime}`).join(', ')}</span>
          )}
          {data.alternatives.faculty?.length > 0 && (
            <span className="muted-sm">Other approved faculty: {data.alternatives.faculty.join(', ')}</span>
          )}
        </div>
      )}
    </div>
  );
}

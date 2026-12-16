import { useEffect, useRef, useState } from 'react';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { Alert, ErrorBox, Loading, Modal } from './UI';
import '../styles/portal.css';

// Grid to enter marks of one subject. Faculty: save draft / submit. Admin: always editable.
export default function MarkSheetEditor({ subjectId, context = {}, isAdmin = false, onChanged }) {
  const query = new URLSearchParams(
    Object.entries(context).filter(([, value]) => value !== undefined && value !== null && value !== '')
  ).toString();
  const url = `/api/marks/${encodeURIComponent(subjectId)}${query ? `?${query}` : ''}`;
  const { data, loading, error, reload } = useFetch(url);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const previous = useRef(null);
  const [conflict, setConflict] = useState(false);
  const [search, setSearch] = useState('');
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!data) return;
    if (dirtyRef.current && previous.current && previous.current !== data) {
      setConflict(true);
      return;
    }
    previous.current = data;
    setRows(data.students.map((s) => ({
      rollno: s.rollno,
      name: s.name,
      absent: s.absent,
      scores: Object.fromEntries(data.scheme.components.map((c) => [c.key, s.scores?.[c.key] ?? '']))
    })));
    setDirty(false);
    dirtyRef.current = false;
  }, [data]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (!data) return null;

  const { scheme, status, locked, subject } = data;
  const components = scheme.components.filter((c) => isAdmin || !/external|end|final/i.test(c.key));
  const max = components.reduce((n, c) => n + c.max, 0);
  const readOnly = (locked && !isAdmin) || conflict;

  const setScore = (i, key, value) => {
    setRows(rows.map((r, idx) => (idx === i ? { ...r, scores: { ...r.scores, [key]: value } } : r)));
    setDirty(true);
    dirtyRef.current = true;
  };
  const setAbsent = (i, absent) => {
    setRows(rows.map((r, idx) => (idx === i ? { ...r, absent } : r)));
    setDirty(true);
    dirtyRef.current = true;
  };

  const invalid = (c, v) => v !== '' && (!Number.isFinite(Number(v)) || !Number.isInteger(Number(v)) || Number(v) < 0 || Number(v) > c.max);
  const totalOf = (r) => components.reduce((n, c) => n + (Number(r.scores[c.key]) || 0), 0);
  const filled = rows.filter((r) => r.absent || components.every((c) => r.scores[c.key] !== '' && !invalid(c, r.scores[c.key]))).length;
  const invalidRows = rows.some((r) => !r.absent && components.some((c) => invalid(c, r.scores[c.key])));

  const save = async (submit) => {
    if (conflict || busy || invalidRows) return;
    setBusy(true);
    setMessage('');
    setErrorMessage('');
    try {
      const { data: res } = await api.put(`/api/marks/${encodeURIComponent(subjectId)}${query ? `?${query}` : ''}`, {
        submit,
        revision: data.revision,
        ...context,
        entries: rows.map((r) => ({ rollno: r.rollno, absent: r.absent,
          scores: Object.fromEntries(components.map((c) => [c.key, r.scores[c.key]])) }))
      });
      setMessage(res.message);
      dirtyRef.current = false;
      setDirty(false);
      reload();
      onChanged?.();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not save marks'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="pt-toolbar" style={{ alignItems: 'center' }}>
        <div>
          <strong>{subject.name}</strong> <span className="pt-code">{subject.subjectId}</span>
          <div className="muted-sm">
            {components.map((c) => `${c.name} ${c.max}`).join(' + ')} = {max} · Whole-number marks
          </div>
        </div>
        <span className="spacer" />
        <span className={`badge ${status === 'Submitted' ? 'success' : 'warning'}`}>{status}</span>
        {scheme.published && <span className="badge primary">Result published</span>}
        <span className="muted-sm">{filled}/{rows.length} filled</span>
      </div>

      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      {conflict && <div className="pt-hint warn" role="alert">
        This marksheet or roster changed while you were editing. Your unsaved marks are preserved.
        Review them before discarding and loading the latest version.
        <button type="button" className="btn ghost" onClick={() => {
          dirtyRef.current = false;
          setDirty(false);
          setConflict(false);
          previous.current = null;
          setRows(data.students.map((s) => ({ rollno: s.rollno, name: s.name, absent: s.absent,
            scores: Object.fromEntries(data.scheme.components.map((c) => [c.key, s.scores?.[c.key] ?? ''])) })));
        }}>Discard local edits and load latest</button>
      </div>}
      {readOnly && (
        <div className="pt-hint info" style={{ marginBottom: 12 }}>
          {scheme.published ? 'Results are published.' : 'Marks are submitted.'} Ask the admin to unlock if a correction is needed.
        </div>
      )}

      {!rows.length ? (
        <div className="pt-hint warn">No eligible students for this authorized teaching allocation.</div>
      ) : (
        <>
        <div className="pt-toolbar">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or roll number"
            aria-label="Search students"
          />
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Roll no</th>
                <th>Name</th>
                {components.map((c) => <th key={c.key} style={{ textAlign: 'center' }}>{c.name}<br /><span className="muted-sm">/ {c.max}</span></th>)}
                <th style={{ textAlign: 'center' }}>Total<br /><span className="muted-sm">/ {max}</span></th>
                <th style={{ textAlign: 'center' }}>Absent</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => ({ r, i })).filter(({ r }) =>
                !search || `${r.name} ${r.rollno}`.toLowerCase().includes(search.toLowerCase())
              ).map(({ r, i }) => (
                <tr key={r.rollno} className={r.absent ? 'pt-absent' : ''}>
                  <td className="mono">{r.rollno}</td>
                  <td>{r.name}</td>
                  {components.map((c) => (
                    <td key={c.key} style={{ textAlign: 'center' }}>
                      <input
                        className={`pt-table-input ${invalid(c, r.scores[c.key]) ? 'bad' : ''}`}
                        type="number"
                        min="0"
                        max={c.max}
                        step="1"
                        aria-label={`${r.rollno} ${c.name}`}
                        aria-invalid={invalid(c, r.scores[c.key])}
                        value={r.scores[c.key]}
                        disabled={readOnly || busy || r.absent}
                        onChange={(e) => setScore(i, c.key, e.target.value)}
                      />
                    </td>
                  ))}
                  <td style={{ textAlign: 'center' }}><strong>{r.absent ? 'AB' : totalOf(r)}</strong></td>
                  <td style={{ textAlign: 'center' }}>
                    <input type="checkbox" aria-label={`${r.rollno} absent`} checked={r.absent} disabled={readOnly || busy} onChange={(e) => setAbsent(i, e.target.checked)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      {!readOnly && rows.length > 0 && (
        <div className="form-actions" style={{ marginTop: 14 }}>
          {dirty && <span className="muted-sm" style={{ marginRight: 'auto' }}>Unsaved changes</span>}
          <button className="btn ghost" disabled={busy || invalidRows} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save draft'}</button>
          {(!isAdmin || status !== 'Submitted') && (
            <button
              className="btn primary"
              disabled={busy || filled < rows.length}
              title={filled < rows.length ? 'Fill marks for every student or mark them absent' : ''}
              onClick={() => setConfirming(true)}
            >
              Submit marks
            </button>
          )}
        </div>
      )}

      {confirming && (
        <Modal title="Confirm marks submission" onClose={() => setConfirming(false)}>
          <div className="pt-kv">
            <div><span>Subject</span><strong>{subject.name} ({subject.subjectId})</strong></div>
            <div><span>Eligible students</span><strong>{rows.length}</strong></div>
            <div><span>Marks entered</span><strong>{filled - rows.filter((r) => r.absent).length}</strong></div>
            <div><span>Absent students</span><strong>{rows.filter((r) => r.absent).length}</strong></div>
            <div><span>Pending entries</span><strong>{rows.length - filled}</strong></div>
            <div><span>Maximum marks</span><strong>{max}</strong></div>
          </div>
          <div className="form-actions" style={{ marginTop: 14 }}>
            <button className="btn ghost" onClick={() => setConfirming(false)}>Cancel</button>
            <button className="btn primary" disabled={busy} onClick={() => { setConfirming(false); save(true); }}>Confirm & submit</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

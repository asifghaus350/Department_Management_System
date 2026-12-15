import { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const book = XLSX.read(event.target.result, { type: 'array' });
      const sheet = book.Sheets[book.SheetNames[0]];
      resolve(XLSX.utils.sheet_to_json(sheet, { defval: '' }));
    } catch (error) { reject(error); }
  };
  reader.onerror = () => reject(new Error('Could not read file'));
  reader.readAsArrayBuffer(file);
});

export default function Academic() {
  const [tab, setTab] = useState('sessions');
  const sessions = useFetch('/api/academic-sessions');
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const [editingSession, setEditingSession] = useState(null);
  const [deletingSession, setDeletingSession] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // promotion
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [session, setSession] = useState('');
  const [section, setSection] = useState('');
  const [promoting, setPromoting] = useState(false);
  const preview = useFetch(from ? `/api/students/promotion-preview?from=${from}` : '', !!from);

  // bulk
  const fileRef = useRef(null);
  const [kind, setKind] = useState('students');
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  if (sessions.loading || courses.loading || semesters.loading) return <Loading />;
  if (sessions.error) return <ErrorBox message={sessions.error} onRetry={sessions.reload} />;

  const sessionRows = sessions.data?.rows || [];

  const saveSession = async (event) => {
    event.preventDefault();
    setError('');
    try {
      if (editingSession._id) await api.put(`/api/academic-sessions/${editingSession._id}`, editingSession);
      else await api.post('/api/academic-sessions', editingSession);
      setEditingSession(null);
      setMessage('Session saved');
      sessions.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save session')); }
  };

  const confirmDeleteSession = async () => {
    try {
      await api.delete(`/api/academic-sessions/${deletingSession._id}`);
      setDeletingSession(null);
      sessions.reload();
    } catch (err) { setError(apiMessage(err, 'Could not delete session')); }
  };

  const promote = async () => {
    if (promoting) return;
    setPromoting(true);
    setError('');
    try {
      const { data } = await api.post('/api/students/promote', { fromSemesterId: from, toSemesterId: to, session, section });
      setMessage(`${data.promoted} student(s) promoted`);
      preview.reload();
    } catch (err) { setError(apiMessage(err, 'Could not promote students')); }
    finally { setPromoting(false); }
  };

  const upload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    setResult(null);
    try {
      const parsed = await readFile(file);
      setRows(parsed);
      setFileName(file.name);
      if (!parsed.length) setError('The file has no data rows');
    } catch (err) { setError(apiMessage(err, 'Could not read the file')); }
  };

  const importRows = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post(kind === 'students' ? '/api/students/bulk' : '/api/marks/bulk', { rows });
      setResult(data);
      setMessage(kind === 'students' ? `${data.created} student(s) imported` : `${data.updated} mark entry/ies imported`);
    } catch (err) { setError(apiMessage(err, 'Could not import data')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Academic setup" subtitle="Sessions, promotion and bulk data import" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <div className="stat-grid three">
        <StatCard label="Departments / courses" value={courses.data?.length || 0} tone="primary" />
        <StatCard label="Semesters / classes" value={semesters.data?.length || 0} tone="violet" />
        <StatCard label="Academic sessions" value={sessionRows.length} tone="teal" />
      </div>

      <div className="tabs">
        <button className={tab === 'sessions' ? 'active' : ''} onClick={() => setTab('sessions')}>Sessions</button>
        <button className={tab === 'promotion' ? 'active' : ''} onClick={() => setTab('promotion')}>Promotion</button>
        <button className={tab === 'bulk' ? 'active' : ''} onClick={() => setTab('bulk')}>Bulk import</button>
      </div>

      {tab === 'sessions' && (
        <Card>
          <div className="card-title">
            <h2>Academic sessions</h2>
            <button className="btn small primary" onClick={() => setEditingSession({ sessionId: '', label: '', startDate: '', endDate: '', isCurrent: false })}>+ Add session</button>
          </div>
          <p className="muted" style={{ marginBottom: 12 }}>
            Sessions such as 2025-26, 2026-27 are used for promotion and for school classes (session + section).
          </p>
          <DataTable
            columns={[
              { key: 'sessionId', label: 'ID', render: (r) => <span className="cs-subject-code">{r.sessionId}</span> },
              { key: 'label', label: 'Label' },
              { key: 'startDate', label: 'Start', render: (r) => r.startDate ? new Date(r.startDate).toLocaleDateString() : '—' },
              { key: 'endDate', label: 'End', render: (r) => r.endDate ? new Date(r.endDate).toLocaleDateString() : '—' },
              { key: 'isCurrent', label: 'Current', render: (r) => r.isCurrent ? <span className="badge success">Current</span> : '—' },
              { key: 'actions', label: 'Actions', render: (r) => (
                <div className="row-actions">
                  <button className="btn small ghost" onClick={() => setEditingSession({ ...r, startDate: String(r.startDate || '').slice(0, 10), endDate: String(r.endDate || '').slice(0, 10) })}>Edit</button>
                  <button className="btn small danger-ghost" onClick={() => setDeletingSession(r)}>Delete</button>
                </div>
              ) }
            ]}
            rows={sessionRows}
            empty="No sessions yet"
          />
        </Card>
      )}

      {tab === 'promotion' && (
        <Card className="form-card">
          <div className="card-title"><h2>Promote students</h2><span>End of academic year</span></div>
          <div className="form-grid">
            <Field label="From semester / class">
              <select disabled={promoting} value={from} onChange={(e) => { setFrom(e.target.value); setTo(''); }}>
                <option value="">Select current class</option>
                {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name} ({s.semesterId})</option>)}
              </select>
            </Field>
            <Field label="To semester / class">
              <select disabled={!from || promoting} value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">Select next class</option>
                {(semesters.data || []).filter((s) => s.semesterId !== from && s.courseId === semesters.data?.find((source) => source.semesterId === from)?.courseId).map((s) => <option key={s._id} value={s.semesterId}>{s.name} ({s.semesterId})</option>)}
              </select>
            </Field>
            <Field label="New academic session"><input value={session} onChange={(e) => setSession(e.target.value)} placeholder="2026-27" /></Field>
            <Field label="Section (optional)"><input value={section} onChange={(e) => setSection(e.target.value)} placeholder="A" /></Field>
          </div>
          {from && (
            <p className="muted" style={{ margin: '8px 0' }}>
              {preview.loading ? 'Counting students…' : preview.error || `${preview.data?.count || 0} student(s) in the source semester. Section filter applies when submitted.`}
            </p>
          )}
          <div className="form-actions">
            <button className="btn primary" disabled={!from || !to || from === to || promoting || preview.loading || Boolean(preview.error) || !preview.data?.count} onClick={promote}>{promoting ? 'Promoting…' : 'Promote students'}</button>
          </div>
        </Card>
      )}

      {tab === 'bulk' && (
        <Card>
          <div className="card-title"><h2>Bulk import</h2><span>Excel (.xlsx) or CSV (.csv)</span></div>
          <div className="tabs" style={{ marginBottom: 12 }}>
            <button className={kind === 'students' ? 'active' : ''} onClick={() => { setKind('students'); setRows([]); setResult(null); }}>Students</button>
            <button className={kind === 'marks' ? 'active' : ''} onClick={() => { setKind('marks'); setRows([]); setResult(null); }}>Marks</button>
          </div>
          <div className="bulk-drop">
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={upload} hidden />
            <button className="btn ghost" onClick={() => fileRef.current?.click()}>Choose file</button>
            <p className="muted">
              {fileName ? `${fileName} — ${rows.length} rows` : kind === 'students'
                ? 'Columns: rollno, name, enroll, email, phone, courseId, semesterId, section, session, dob, address, password'
                : 'Columns: rollno, subjectId, marksObtained, component, maxMarks, session'}
            </p>
          </div>
          {rows.length > 0 && (
            <>
              <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto', marginTop: 12 }}>
                <table>
                  <thead><tr>{Object.keys(rows[0]).map((key) => <th key={key}>{key}</th>)}</tr></thead>
                  <tbody>
                    {rows.slice(0, 30).map((row, i) => (
                      <tr key={i}>{Object.keys(rows[0]).map((key) => <td key={key}>{String(row[key] ?? '')}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="form-actions">
                <button className="btn primary" disabled={busy} onClick={importRows}>
                  {busy ? 'Importing…' : `Import ${rows.length} rows`}
                </button>
              </div>
            </>
          )}
          {result && (
            <Alert message={`Done — ${kind === 'students' ? `${result.created} created` : `${result.updated} updated`}, ${result.skipped} skipped`} />
          )}
        </Card>
      )}

      {editingSession && (
        <Modal title={editingSession._id ? 'Edit session' : 'Add session'} onClose={() => setEditingSession(null)}>
          <form onSubmit={saveSession} className="form-grid">
            <Field label="Session ID" hint="e.g. 2026-27"><input required value={editingSession.sessionId} disabled={!!editingSession._id} onChange={(e) => setEditingSession({ ...editingSession, sessionId: e.target.value })} /></Field>
            <Field label="Label"><input required value={editingSession.label} onChange={(e) => setEditingSession({ ...editingSession, label: e.target.value })} /></Field>
            <Field label="Start date"><input type="date" value={editingSession.startDate || ''} onChange={(e) => setEditingSession({ ...editingSession, startDate: e.target.value })} /></Field>
            <Field label="End date"><input type="date" value={editingSession.endDate || ''} onChange={(e) => setEditingSession({ ...editingSession, endDate: e.target.value })} /></Field>
            <Field label="Mark as current"><input type="checkbox" checked={!!editingSession.isCurrent} onChange={(e) => setEditingSession({ ...editingSession, isCurrent: e.target.checked })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditingSession(null)}>Cancel</button>
              <button className="btn primary">Save session</button>
            </div>
          </form>
        </Modal>
      )}
      {deletingSession && (
        <ConfirmDialog message={`Delete session ${deletingSession.sessionId}?`} onConfirm={confirmDeleteSession} onCancel={() => setDeletingSession(null)} />
      )}
    </>
  );
}

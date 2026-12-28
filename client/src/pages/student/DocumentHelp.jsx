import { useEffect, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';

// Admit card / result download problems: the student picks one of their own
// semesters and published exam sessions, gets a reference at once and can
// follow the Exam Cell's verification and response here.
const TONE = { Open: 'warning', 'In review': 'info', Resolved: 'success', Rejected: 'danger' };
const LABEL = { admitCard: 'Admit card', result: 'Result' };

export default function StudentDocumentHelp() {
  const options = useFetch('/api/student/document-complaints/options');
  const mine = useFetch('/api/document-complaints', { refetchOnFocus: true });
  const [form, setForm] = useState({ kind: 'admitCard', semesterId: '', sessionId: '', description: '' });
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (options.data?.currentSemesterId) {
      setForm((f) => (f.semesterId ? f : { ...f, semesterId: options.data.currentSemesterId }));
    }
  }, [options.data?.currentSemesterId]);

  if (options.loading || mine.loading) return <Loading />;
  if (options.error) return <ErrorBox message={options.error} onRetry={options.reload} />;
  if (mine.error) return <ErrorBox message={mine.error} onRetry={mine.reload} />;

  const semesters = options.data?.semesters || [];
  const sessions = (options.data?.sessions || []).filter((s) => !form.semesterId || s.semesterId === form.semesterId);
  const needsSession = form.kind === 'admitCard';
  const valid = form.description.trim().length >= 10 && (!needsSession || form.sessionId);

  const submit = async () => {
    setBusy(true); setMessage(''); setIssue('');
    try {
      const { data } = await api.post('/api/student/document-complaints', form);
      setMessage(`Complaint registered. Reference ${data.referenceNo}`);
      setForm((f) => ({ ...f, sessionId: '', description: '' }));
      mine.reload();
    } catch (err) {
      setIssue(apiMessage(err, 'Could not submit the complaint'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Download help" subtitle="Admit card or result not downloading? Report it to the Exam Cell" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

      <Card className="form-card">
        <div className="card-title"><h2>Report a download problem</h2><span>You get a reference number immediately</span></div>
        <div className="form-grid">
          <Field label="Document">
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, sessionId: '' })}>
              <option value="admitCard">Admit card</option>
              <option value="result">Result</option>
            </select>
          </Field>
          <Field label="Semester">
            <select value={form.semesterId} onChange={(e) => setForm({ ...form, semesterId: e.target.value, sessionId: '' })}>
              {semesters.map((s) => <option key={s.semesterId} value={s.semesterId}>{s.name || s.semesterId}</option>)}
            </select>
          </Field>
          <Field label={needsSession ? 'Exam session' : 'Exam session (optional)'}>
            <select value={form.sessionId} onChange={(e) => setForm({ ...form, sessionId: e.target.value })}>
              <option value="">{sessions.length ? 'Select a session' : 'No published session for this semester'}</option>
              {sessions.map((s) => <option key={s.sessionId} value={s.sessionId}>{s.name || s.sessionId}</option>)}
            </select>
          </Field>
          <Field label="Problem" hint="At least 10 characters">
            <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="What happens when you try to download?" />
          </Field>
          <div className="form-actions">
            <button type="button" className="btn primary" disabled={busy || !valid} onClick={submit}>Submit complaint</button>
          </div>
        </div>
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>My complaints</h2></div>
        <DataTable
          columns={[
            { key: 'referenceNo', label: 'Reference' },
            { key: 'kind', label: 'Document', render: (r) => LABEL[r.kind] || r.kind },
            { key: 'semesterId', label: 'Semester', render: (r) => r.semesterId || '—' },
            { key: 'sessionId', label: 'Session', render: (r) => r.sessionId || '—' },
            { key: 'description', label: 'Problem' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={TONE[r.status] || 'neutral'}>{r.status}</Badge> },
            { key: 'verification', label: 'Verification' },
            { key: 'response', label: 'Exam Cell response', render: (r) => r.response || '—' },
            { key: 'createdAt', label: 'Raised', render: (r) => fmtDate(r.createdAt) }
          ]}
          rows={Array.isArray(mine.data) ? mine.data : []}
          empty="No complaints raised"
        />
      </Card>
    </>
  );
}

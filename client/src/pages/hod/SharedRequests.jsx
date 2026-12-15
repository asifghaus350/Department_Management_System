import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

export default function HodSharedRequests() {
  const { data, loading, error, reload } = useFetch('/api/dean/shared-requests/mine', {
    events: ['sharedRequest.created', 'sharedRequest.recommended', 'sharedRequest.approved',
      'sharedRequest.rejected', 'sharedRequest.updated'],
    refetchOnFocus: true
  });
  const departments = useFetch('/api/dean/departments');
  const subjects = useFetch('/api/subjects');
  const faculty = useFetch('/api/faculty');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ toDepartment: '', subjectId: '', semesterId: '', section: '', batch: '', requiredHours: 4, proposedFacultyId: '', startDate: '', endDate: '', reason: '' });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading || departments.loading || subjects.loading || faculty.loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/dean/shared-requests', form);
      setOpen(false);
      setMessage('Request submitted to the receiving HOD and Dean');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not submit request')); }
    finally { setBusy(false); }
  };

  const statusText = (r) => r.status === 'Forwarded' && r.forwardedTo
    ? `Dean recommended – ${r.forwardedTo} decision pending`
    : r.status;

  return (
    <>
      <PageHeader
        title="Shared faculty requests"
        subtitle="Ask another department's faculty for a subject"
        action={<button className="btn primary" onClick={() => setOpen(true)}>+ New request</button>}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card>
        <DataTable
          columns={[
            { key: 'requestId', label: 'ID' },
            { key: 'toDepartment', label: 'From → To', render: (r) => `${r.fromDepartment} → ${r.toDepartment}` },
            { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId },
            { key: 'proposedFacultyName', label: 'Faculty' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : 'warning'}>{statusText(r)}</Badge> },
            { key: 'pendingWith', label: 'Pending with', render: (r) => r.pendingWith || '—' },
            { key: 'hodRecommendation', label: 'Receiving HOD', render: (r) => r.hodRecommendation || '—' },
            { key: 'history', label: 'Decision history', render: (r) => (
              <div className="hod-history">
                {(r.history || []).map((h, i) => <p key={i}>{h.action} by {h.actor} · {h.comment || '—'} · {new Date(h.at).toLocaleString()}</p>)}
              </div>
            ) }
          ]}
          rows={data}
          empty="No shared faculty requests"
        />
      </Card>

      {open && (
        <Modal title="Request faculty from another department" onClose={() => setOpen(false)} width={640}>
          <form onSubmit={submit} className="form-grid">
            <Field label="To department">
              <select required value={form.toDepartment} onChange={(e) => setForm({ ...form, toDepartment: e.target.value })}>
                <option value="">Select department</option>
                {(departments.data || []).filter((d) => d.courseId !== 'CS').map((d) => <option key={d.courseId} value={d.courseId}>{d.name}</option>)}
              </select>
            </Field>
            <Field label="Subject">
              <select required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Semester"><input value={form.semesterId} onChange={(e) => setForm({ ...form, semesterId: e.target.value })} placeholder="BT3" /></Field>
            <Field label="Section"><input value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} placeholder="A" /></Field>
            <Field label="Batch"><input value={form.batch} onChange={(e) => setForm({ ...form, batch: e.target.value })} placeholder="2025-29" /></Field>
            <Field label="Required hours"><input type="number" min="0" value={form.requiredHours} onChange={(e) => setForm({ ...form, requiredHours: e.target.value })} /></Field>
            <Field label="Proposed faculty">
              <select value={form.proposedFacultyId} onChange={(e) => setForm({ ...form, proposedFacultyId: e.target.value })}>
                <option value="">Select faculty</option>
                {(faculty.data || []).map((f) => <option key={f._id} value={f.facultyId}>{f.name}</option>)}
              </select>
            </Field>
            <Field label="Start date"><input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
            <Field label="End date"><input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
            <Field label="Reason"><textarea rows="3" required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit request'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

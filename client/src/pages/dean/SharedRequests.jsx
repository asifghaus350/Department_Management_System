import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

const tone = (s) => s === 'Approved' ? 'success' : s === 'Rejected' ? 'warning' : s === 'Returned' ? 'warning' : s === 'Forwarded' ? 'primary' : 'primary';

export default function DeanSharedRequests() {
  const [status, setStatus] = useState('');
  const { data, loading, error, reload } = useFetch(`/api/dean/shared-requests${status ? `?status=${status}` : ''}`, {
    events: ['sharedRequest.created', 'sharedRequest.recommended', 'sharedRequest.approved',
      'sharedRequest.rejected', 'sharedRequest.updated'],
    refetchOnFocus: true
  });
  const [deciding, setDeciding] = useState(null);
  const [form, setForm] = useState({ status: 'Approved', comment: '', forwardedTo: 'Finance' });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const context = useFetch(deciding ? `/api/dean/shared-requests/${deciding._id}/context` : '');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const decide = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.put(`/api/dean/shared-requests/${deciding._id}/decision`, form);
      setDeciding(null);
      setMessage(`Request ${form.status.toLowerCase()}`);
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not decide request')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Cross-department faculty requests" subtitle="Review shared-faculty proposals from both departments" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <div className="tabs">
        {['', 'Pending HOD', 'Pending Dean', 'Approved', 'Rejected', 'Returned', 'Forwarded'].map((s) => (
          <button key={s || 'all'} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>{s || 'All'}</button>
        ))}
      </div>
      <Card>
        <DataTable
          columns={[
            { key: 'fromDepartment', label: 'From' },
            { key: 'toDepartment', label: 'To' },
            { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId },
            { key: 'semesterId', label: 'Sem' },
            { key: 'section', label: 'Sec', render: (r) => r.section || '—' },
            { key: 'proposedFacultyName', label: 'Proposed faculty' },
            { key: 'hodRecommendation', label: 'HOD recommendation', render: (r) => r.hodRecommendation || '—' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
            { key: 'pendingWith', label: 'Pending with', render: (r) => r.pendingWith || '—' },
            { key: 'actions', label: 'Actions', render: (r) => (
              r.status === 'Pending Dean' ? <button className="btn small primary" onClick={() => { setDeciding(r); setForm({ status: 'Approved', comment: '', forwardedTo: 'Finance' }); }}>Decide</button> : '—'
            ) }
          ]}
          rows={data}
          empty="No shared faculty requests"
        />
      </Card>

      {deciding && (
        <Modal title={`Decision · ${deciding.subjectName}`} onClose={() => setDeciding(null)}>
          <div className="pt-hint info">{deciding.fromDepartment} → {deciding.toDepartment} · {deciding.proposedFacultyName} · {deciding.requiredHours || 0} hours · {String(deciding.startDate || '').slice(0, 10)} to {String(deciding.endDate || '').slice(0, 10)}</div>
          {deciding.hodRecommendation && <div className="pt-hint ok">Receiving HOD: {deciding.hodRecommendation}</div>}
          {!context.loading && context.data && (
            <div className="pt-hint info">
              Faculty workload: <strong>{context.data.existingClasses} class(es)</strong> ·
              Published slots: <strong>{context.data.publishedSlots?.length || 0}</strong> ·
              Pending slots: <strong>{context.data.pendingSlots?.length || 0}</strong>
            </div>
          )}
          <form onSubmit={decide} className="form-grid">
            <Field label="Decision">
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="Approved">Approve & create allocation</option>
                <option value="Returned">Return for changes</option>
                <option value="Rejected">Reject</option>
                <option value="Forwarded">Forward to authority</option>
              </select>
            </Field>
            {form.status === 'Forwarded' && <Field label="Forward to"><input value={form.forwardedTo} onChange={(e) => setForm({ ...form, forwardedTo: e.target.value })} /></Field>}
            <Field label="Comment"><textarea rows="3" value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setDeciding(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save decision'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

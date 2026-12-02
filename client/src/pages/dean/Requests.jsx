import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

export default function DeanRequests() {
  const [status, setStatus] = useState('');
  const { data, loading, error, reload } = useFetch(`/api/dean/requests${status ? `?status=${status}` : ''}`);
  const [deciding, setDeciding] = useState(null);
  const [form, setForm] = useState({ status: 'Approved', comment: '', forwardedTo: 'Finance' });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const decide = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.put(`/api/dean/requests/${deciding._id}/decision`, form);
      setDeciding(null);
      setMessage(`Request ${form.status.toLowerCase()}`);
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not decide request')); }
    finally { setBusy(false); }
  };

  const statusText = (r) => r.status === 'Forwarded' && r.forwardedTo
    ? `Dean recommended – ${r.forwardedTo} decision pending`
    : r.status;

  return (
    <>
      <PageHeader title="Department requests" subtitle="Lab hours, resources, events and budget approvals" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <div className="tabs">
        {['', 'Pending Dean', 'Forwarded', 'Approved', 'Rejected', 'Returned'].map((s) => (
          <button key={s || 'all'} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>{s || 'All'}</button>
        ))}
      </div>
      <Card>
        <DataTable
          columns={[
            { key: 'title', label: 'Request' },
            { key: 'departmentId', label: 'Department' },
            { key: 'type', label: 'Type' },
            { key: 'budget', label: 'Budget', render: (r) => r.budget ? `₹${r.budget}` : '—' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : 'warning'}>{statusText(r)}</Badge> },
            { key: 'pendingWith', label: 'Pending with', render: (r) => r.pendingWith || '—' },
            { key: 'createdAt', label: 'Date', render: (r) => new Date(r.createdAt).toLocaleDateString() },
            { key: 'actions', label: 'Actions', render: (r) => r.status === 'Pending Dean' ? (
              <button className="btn small primary" onClick={() => { setDeciding(r); setForm({ status: 'Approved', comment: '', forwardedTo: 'Finance' }); }}>Decide</button>
            ) : '—' }
          ]}
          rows={data}
          empty="No department requests"
        />
      </Card>

      {deciding && (
        <Modal title={`Decision · ${deciding.title}`} onClose={() => setDeciding(null)}>
          <div className="pt-hint info">{deciding.details || 'No details provided'}</div>
          <form onSubmit={decide} className="form-grid">
            <Field label="Decision">
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="Approved">Approve</option>
                <option value="Forwarded">Forward with recommendation</option>
                <option value="Returned">Return for correction</option>
                <option value="Rejected">Reject</option>
              </select>
            </Field>
            {form.status === 'Forwarded' && <Field label="Forward to"><input value={form.forwardedTo} onChange={(e) => setForm({ ...form, forwardedTo: e.target.value })} /></Field>}
            <Field label="Comment / reason"><textarea rows="3" value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} /></Field>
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

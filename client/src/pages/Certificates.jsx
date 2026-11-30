import { useState } from 'react';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import {
  Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../components/UI';

const TYPES = ['Bonafide', 'Transfer Certificate', 'Migration Certificate', 'Character Certificate'];

export default function Certificates() {
  const { user } = useAuth();
  const isStudent = user.role === 'student';
  const requests = useFetch('/api/certificates');
  const [form, setForm] = useState({ type: 'Bonafide', purpose: '' });
  const [reviewing, setReviewing] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (requests.loading) return <Loading />;
  if (requests.error) return <ErrorBox message={requests.error} onRetry={requests.reload} />;

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/api/certificates', form);
      setForm({ type: 'Bonafide', purpose: '' });
      setMessage('Certificate request submitted');
      requests.reload();
    } catch (err) { setError(apiMessage(err, 'Could not submit request')); }
    finally { setBusy(false); }
  };

  const review = async (status) => {
    try {
      await api.put(`/api/certificates/${reviewing._id}/review`, { status, remark: '' });
      setReviewing(null);
      setMessage(`Request ${status.toLowerCase()}`);
      requests.reload();
    } catch (err) { setError(apiMessage(err, 'Could not review request')); }
  };

  const statusBadge = (status) => (
    <Badge tone={status === 'Issued' ? 'success' : status === 'Rejected' ? 'warning' : status === 'Approved' ? 'primary' : 'neutral'}>{status}</Badge>
  );

  const columns = [
    { key: 'rollno', label: 'Roll no' },
    { key: 'studentName', label: 'Student' },
    { key: 'type', label: 'Certificate' },
    { key: 'purpose', label: 'Purpose' },
    { key: 'status', label: 'Status', render: (r) => statusBadge(r.status) },
    { key: 'createdAt', label: 'Requested', render: (r) => new Date(r.createdAt).toLocaleDateString() },
    {
      key: 'actions', label: 'Actions', render: (r) => (
        <div className="row-actions">
          {['Approved', 'Issued'].includes(r.status) && (
            <a className="btn small ghost" href={`/api/certificates/${r._id}/print`} target="_blank" rel="noreferrer">Print</a>
          )}
          {!isStudent && r.status !== 'Issued' && <button className="btn small primary" onClick={() => setReviewing(r)}>Review</button>}
        </div>
      )
    }
  ];

  return (
    <>
      <PageHeader title="Certificate requests" subtitle={isStudent ? 'Request bonafide, TC and other certificates' : 'Review certificate requests from students'} />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      {isStudent && (
        <Card className="form-card">
          <form onSubmit={submit} className="form-grid">
            <Field label="Certificate type">
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {TYPES.map((t) => <option key={t}>{t}</option>)}
              </select>
            </Field>
            <Field label="Purpose"><input value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} placeholder="e.g. Passport application" /></Field>
            <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Request certificate'}</button></div>
          </form>
        </Card>
      )}

      <Card>
        <div className="card-title"><h2>{isStudent ? 'My requests' : 'All requests'}</h2><span>{requests.data?.length || 0} total</span></div>
        <DataTable columns={columns} rows={requests.data} empty="No certificate requests yet" />
      </Card>

      {reviewing && (
        <Modal title={`Review — ${reviewing.type}`} onClose={() => setReviewing(null)}>
          <p>{reviewing.studentName} ({reviewing.rollno}) · {reviewing.purpose || 'No purpose given'}</p>
          <div className="form-actions">
            <button className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
            <button className="btn danger-ghost" onClick={() => review('Rejected')}>Reject</button>
            <button className="btn ghost" onClick={() => review('Approved')}>Approve</button>
            <button className="btn primary" onClick={() => review('Issued')}>Approve & issue</button>
          </div>
        </Modal>
      )}
    </>
  );
}

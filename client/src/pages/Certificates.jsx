import { useState } from 'react';
import api, { apiMessage, openBlob } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import {
  Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../components/UI';

const FALLBACK_TYPES = [
  { type: 'Bonafide', description: 'Proof of enrolment', requirements: ['Active enrolment'] },
  { type: 'Transfer Certificate', description: 'Issued when leaving', requirements: ['No dues', 'No library books'] },
  { type: 'Migration Certificate', description: 'For university transfer', requirements: ['Passed final semester'] },
  { type: 'Character Certificate', description: 'Certificate of conduct', requirements: ['Active enrolment'] }
];

export default function Certificates() {
  const { user } = useAuth();
  const isStudent = user.role === 'student';
  const requests = useFetch('/api/certificates');
  const options = useFetch(isStudent ? '/api/student/certificates/options' : '', isStudent);
  const [form, setForm] = useState({ type: 'Bonafide', purpose: '' });
  const [reviewing, setReviewing] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (requests.loading || (isStudent && options.loading)) return <Loading />;
  if (requests.error) return <ErrorBox message={requests.error} onRetry={requests.reload} />;

  const types = options.data?.length ? options.data : FALLBACK_TYPES;
  // The server reports eligibility per type; the fallback list has none.
  const selected = types.find((t) => t.type === form.type);
  const blocked = selected?.eligible === false;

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
    <Badge tone={status === 'Issued' ? 'success' : status === 'Rejected' ? 'danger' : status === 'Approved' ? 'primary' : 'warning'}>{status}</Badge>
  );

  const columns = [
    ...(isStudent ? [] : [{ key: 'rollno', label: 'Roll no' }, { key: 'studentName', label: 'Student' }]),
    { key: 'type', label: 'Certificate' },
    { key: 'purpose', label: 'Purpose' },
    { key: 'status', label: 'Status', render: (r) => statusBadge(r.status) },
    { key: 'createdAt', label: 'Requested', render: (r) => new Date(r.createdAt).toLocaleDateString() },
    {
      key: 'actions', label: 'Actions', render: (r) => (
        <div className="row-actions">
          {['Approved', 'Issued'].includes(r.status) && (
            <button className="btn small primary" onClick={() => openBlob(`/api/certificates/${r._id}/print`)}>Open certificate</button>
          )}
          {!isStudent && r.status !== 'Issued' && <button className="btn small ghost" onClick={() => setReviewing(r)}>Review</button>}
        </div>
      )
    }
  ];

  return (
    <>
      <PageHeader title="Certificates" subtitle={isStudent ? 'Available certificates, requirements and status' : 'Review certificate requests'} />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      {isStudent && (
        <>
          <Card className="form-card" style={{ marginBottom: 16 }}>
            <div className="card-title"><h2>Available certificates</h2><span>Choose a type to apply</span></div>
            <div className="certificate-types">
              {types.map((t) => (
                <button
                  key={t.type}
                  className={`certificate-type ${form.type === t.type ? 'selected' : ''}`}
                  onClick={() => setForm({ ...form, type: t.type })}
                >
                  <strong>{t.type}</strong>
                  <small>{t.description}</small>
                  <ul>{t.requirements.map((r, i) => <li key={i}>{r}</li>)}</ul>
                  {t.eligible === false && <small className="muted">Not available now: {t.reasons.join('; ')}</small>}
                </button>
              ))}
            </div>
          </Card>

          <Card className="form-card">
            <form onSubmit={submit} className="form-grid">
              <Field label="Certificate type">
                <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                  {types.map((t) => <option key={t.type} value={t.type}>{t.type}</option>)}
                </select>
              </Field>
              <Field label="Purpose"><input value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} placeholder="e.g. Passport application" /></Field>
              {blocked && <p className="muted">You can't request this yet: {selected.reasons.join('; ')}</p>}
              <div className="form-actions"><button className="btn primary" disabled={busy || blocked}>{busy ? 'Submitting…' : 'Request certificate'}</button></div>
            </form>
          </Card>
        </>
      )}

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>{isStudent ? 'My requests' : 'All requests'}</h2><span>{requests.data?.length || 0} total</span></div>
        <DataTable columns={columns} rows={requests.data} empty="No certificate requests yet" />
      </Card>

      {reviewing && (
        <Modal title={`Review — ${reviewing.type}`} onClose={() => setReviewing(null)}>
          <p>{reviewing.studentName} ({reviewing.rollno}) · {reviewing.purpose || 'No purpose given'}</p>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
            <button className="btn danger-ghost" onClick={() => review('Rejected')}>Reject</button>
            <button className="btn ghost" onClick={() => review('Approved')}>Approve</button>
            <button className="btn primary" onClick={() => review('Issued')}>Approve & issue</button>
          </div>
        </Modal>
      )}
    </>
  );
}

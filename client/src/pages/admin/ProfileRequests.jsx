import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';

const LABELS = { name: 'Full name', qualification: 'Qualification' };

export default function ProfileRequests() {
  const requests = useFetch('/api/profile-requests/all');
  const [reviewing, setReviewing] = useState(null);
  const [status, setStatus] = useState('approved');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  if (requests.loading) return <Loading />;
  if (requests.error) return <ErrorBox message={requests.error} onRetry={requests.reload} />;

  const columns = [
    { key: 'name', label: 'User' },
    { key: 'identifier', label: 'Login ID' },
    { key: 'role', label: 'Role' },
    { key: 'field', label: 'Field', render: (row) => LABELS[row.field] || row.field },
    { key: 'currentValue', label: 'Current' },
    { key: 'requestedValue', label: 'Requested' },
    { key: 'reason', label: 'Reason' },
    { key: 'createdAt', label: 'Date', render: (row) => new Date(row.createdAt).toLocaleDateString('en-IN') },
    {
      key: 'actions', label: 'Actions', render: (row) => (
        <div className="row-actions">
          <button className="btn small primary" onClick={() => { setReviewing(row); setStatus('approved'); setNote(''); }}>Approve</button>
          <button className="btn small danger-ghost" onClick={() => { setReviewing(row); setStatus('rejected'); setNote(''); }}>Reject</button>
        </div>
      )
    }
  ];

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.put(`/api/profile-requests/${reviewing._id}/review`, { status, reviewNote: note });
      setMessage(`Request ${status} successfully`);
      setReviewing(null);
      requests.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not review request'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Profile change requests"
        subtitle="Review requested changes to names and qualifications"
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <Card>
        <DataTable
          columns={columns}
          rows={requests.data}
          empty="No pending change requests"
        />
      </Card>

      {reviewing && (
        <Modal title={`${status === 'approved' ? 'Approve' : 'Reject'} request`} onClose={() => setReviewing(null)}>
          <form onSubmit={submit}>
            <div className="review-summary">
              <div><span>User</span><strong>{reviewing.name || reviewing.identifier}</strong></div>
              <div><span>Field</span><strong>{LABELS[reviewing.field] || reviewing.field}</strong></div>
              <div><span>Change</span><strong>{reviewing.currentValue || '—'} to {reviewing.requestedValue}</strong></div>
              <div><span>Reason</span><strong>{reviewing.reason || '—'}</strong></div>
            </div>
            <Field label="Note (optional)">
              <textarea rows="3" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note for the user" />
            </Field>
            <div className="modal-footer">
              <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
              <button className={`btn ${status === 'approved' ? 'primary' : 'danger'}`} disabled={busy}>
                {busy ? 'Saving...' : status === 'approved' ? 'Approve change' : 'Reject request'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

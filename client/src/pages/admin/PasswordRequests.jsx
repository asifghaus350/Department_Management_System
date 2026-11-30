import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';

export default function PasswordRequests() {
  const requests = useFetch('/api/auth/reset-requests');
  const [resetting, setResetting] = useState(null);
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (requests.loading) return <Loading />;
  if (requests.error) return <ErrorBox message={requests.error} onRetry={requests.reload} />;

  const doReset = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.put(`/api/auth/reset-requests/${resetting._id}/reset`, { newPassword: password });
      setResetting(null);
      setPassword('');
      setMessage('Password reset successfully');
      requests.reload();
    } catch (err) { setError(apiMessage(err, 'Could not reset password')); }
    finally { setBusy(false); }
  };

  const reject = async (row) => {
    try {
      await api.put(`/api/auth/reset-requests/${row._id}/reject`, {});
      setMessage('Request rejected');
      requests.reload();
    } catch (err) { setError(apiMessage(err, 'Could not reject request')); }
  };

  const columns = [
    { key: 'username', label: 'User ID' },
    { key: 'usertype', label: 'Role' },
    { key: 'name', label: 'Name', render: (r) => r.name || '—' },
    { key: 'reason', label: 'Reason', render: (r) => r.reason || '—' },
    { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Reset' ? 'success' : r.status === 'Rejected' ? 'warning' : 'primary'}>{r.status}</Badge> },
    { key: 'createdAt', label: 'Requested', render: (r) => new Date(r.createdAt).toLocaleDateString() },
    { key: 'actions', label: 'Actions', render: (r) => r.status === 'Pending' ? (
      <div className="row-actions">
        <button className="btn small primary" onClick={() => setResetting(r)}>Reset</button>
        <button className="btn small danger-ghost" onClick={() => reject(r)}>Reject</button>
      </div>
    ) : '—' }
  ];

  return (
    <>
      <PageHeader title="Password reset requests" subtitle="Verify identity and reset passwords manually" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <Card>
        <DataTable columns={columns} rows={requests.data} empty="No reset requests" />
      </Card>
      {resetting && (
        <Modal title={`Reset password for ${resetting.username}`} onClose={() => setResetting(null)}>
          <p className="muted">Role: {resetting.usertype} · Reason: {resetting.reason || '—'}</p>
          <form onSubmit={doReset} className="form-grid">
            <Field label="New password" hint="Minimum 4 characters" required>
              <input type="password" minLength="4" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setResetting(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Resetting…' : 'Reset password'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

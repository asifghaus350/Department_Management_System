import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

export default function DeanResults() {
  const [status, setStatus] = useState('');
  const { data, loading, error, reload } = useFetch(`/api/dean/results${status ? `?status=${status}` : ''}`);
  const [deciding, setDeciding] = useState(null);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const decide = async (statusValue) => {
    setBusy(true);
    setErrorMessage('');
    try {
      await api.put(`/api/dean/results/${deciding._id}/decision`, { status: statusValue, reason });
      setDeciding(null);
      setReason('');
      setMessage(`Result ${statusValue.toLowerCase()}`);
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not decide result')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Internal result approvals" subtitle="Approve vs publish are separate permissions; final university result stays with the exam role" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <div className="tabs">
        {['', 'Pending', 'Approved', 'Returned'].map((s) => (
          <button key={s || 'all'} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>{s || 'All'}</button>
        ))}
      </div>
      <Card>
        <DataTable
          columns={[
            { key: 'departmentId', label: 'Department' },
            { key: 'semesterId', label: 'Semester' },
            { key: 'version', label: 'Version' },
            { key: 'submittedBy', label: 'Submitted by' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : r.status === 'Returned' ? 'warning' : 'primary'}>{r.status}</Badge> },
            { key: 'reason', label: 'Reason', render: (r) => r.reason || '—' },
            { key: 'actions', label: 'Actions', render: (r) => r.status === 'Pending' ? (
              <button className="btn small primary" onClick={() => { setDeciding(r); setReason(''); }}>Review</button>
            ) : '—' }
          ]}
          rows={data}
          empty="No result approvals"
        />
      </Card>

      {deciding && (
        <Modal title={`Result · ${deciding.semesterId}`} onClose={() => setDeciding(null)}>
          <div className="pt-hint info">{deciding.departmentId} · version {deciding.version} · by {deciding.submittedBy}</div>
          <Field label="Reason / comment"><textarea rows="3" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Required when returning" /></Field>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setDeciding(null)}>Cancel</button>
            <button className="btn danger-ghost" disabled={busy} onClick={() => decide('Returned')}>Return to HOD</button>
            <button className="btn primary" disabled={busy} onClick={() => decide('Approved')}>Approve & publish</button>
          </div>
        </Modal>
      )}
    </>
  );
}

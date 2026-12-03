import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { useAuth } from '../../context/AuthContext';
import {
  Alert, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';
import { fileUrl, fmtDate } from '../../utils/format';
import '../../styles/student-profile.css';

const LABELS = {
  name: 'Official name',
  qualification: 'Qualification',
  dob: 'Date of birth',
  photo: 'ID / admit-card photo',
  academicRecord: 'Academic record error'
};

const SCOPE = {
  admin: 'All pending requests',
  hod: 'Students and faculty of your department',
  dean: 'Requests from your school'
};

function Change({ row }) {
  if (row.field === 'photo') {
    return (
      <div className="photo-change">
        {row.currentValue ? <img src={fileUrl(row.currentValue)} alt="Current" /> : <em>None</em>}
        <span>→</span>
        <img src={fileUrl(row.requestedValue)} alt="Requested" />
      </div>
    );
  }
  return <span>{row.currentValue || '—'} → <strong>{row.requestedValue}</strong></span>;
}

function Documents({ docs }) {
  if (!docs?.length) return '—';
  return (
    <div className="row-actions">
      {docs.map((d) => <a key={d.file} href={fileUrl(d.file)} target="_blank" rel="noreferrer">📎 {d.name}</a>)}
    </div>
  );
}

export default function ProfileRequests() {
  const { user } = useAuth();
  const requests = useFetch('/api/profile-requests/all');
  const [reviewing, setReviewing] = useState(null);
  const [status, setStatus] = useState('approved');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  if (requests.loading) return <Loading />;
  if (requests.error) return <ErrorBox message={requests.error} onRetry={requests.reload} />;

  const open = (row, nextStatus) => {
    setReviewing(row);
    setStatus(nextStatus);
    setNote('');
    setError('');
  };

  const columns = [
    { key: 'reference', label: 'Ref.', render: (row) => row.reference || '—' },
    { key: 'name', label: 'User', render: (row) => <span>{row.name || row.identifier}<br /><small className="muted">{row.identifier} · {row.role}</small></span> },
    { key: 'field', label: 'Field', render: (row) => LABELS[row.field] || row.field },
    { key: 'change', label: 'Change', render: (row) => <Change row={row} /> },
    { key: 'reason', label: 'Reason' },
    { key: 'documents', label: 'Documents', render: (row) => <Documents docs={row.documents} /> },
    { key: 'createdAt', label: 'Date', render: (row) => fmtDate(row.createdAt) },
    {
      key: 'actions', label: 'Actions', render: (row) => (
        <div className="row-actions">
          <button className="btn small primary" onClick={() => open(row, 'approved')}>Approve</button>
          <button className="btn small danger-ghost" onClick={() => open(row, 'rejected')}>Reject</button>
        </div>
      )
    }
  ];

  const manual = reviewing?.field === 'academicRecord';
  const noteRequired = status === 'rejected' || (status === 'approved' && manual);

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
        title="Profile correction requests"
        subtitle={`${SCOPE[user?.role] || ''}. Approved name, date of birth and photo changes update the official record.`}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Card>
        <DataTable columns={columns} rows={requests.data} empty="No pending correction requests" />
      </Card>

      {reviewing && (
        <Modal title={`${status === 'approved' ? 'Approve' : 'Reject'} request`} onClose={() => setReviewing(null)} width={560}>
          <form onSubmit={submit}>
            <Alert type="error" message={error} onClose={() => setError('')} />
            <div className="review-summary">
              <div><span>User</span><strong>{reviewing.name || reviewing.identifier} ({reviewing.identifier})</strong></div>
              <div><span>Field</span><strong>{LABELS[reviewing.field] || reviewing.field}</strong></div>
              <div><span>Change</span><strong><Change row={reviewing} /></strong></div>
              <div><span>Reason</span><strong>{reviewing.reason || '—'}</strong></div>
              <div><span>Documents</span><strong><Documents docs={reviewing.documents} /></strong></div>
            </div>
            {manual && status === 'approved' && (
              <p className="muted">
                Academic record corrections are not applied automatically. Make the correction in the
                relevant module first, then describe what was changed.
              </p>
            )}
            <Field label={noteRequired ? 'Note for the student (required)' : 'Note (optional)'}>
              <textarea
                rows="3" value={note} required={noteRequired} minLength={noteRequired ? 3 : undefined}
                onChange={(e) => setNote(e.target.value)}
                placeholder={status === 'rejected' ? 'Why is this request rejected?' : 'Add a note for the user'}
              />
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

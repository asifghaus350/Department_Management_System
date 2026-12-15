import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, ConfirmDialog, Empty, ErrorBox, Loading, Modal, PageHeader } from '../../components/UI';
import { fileUrl, fmtDate } from '../../utils/format';
import '../../styles/portal.css';

const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const sizeText = (bytes) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round((bytes || 0) / 1024))} KB`);

function stateOf(item) {
  if (item.submissionStatus === 'Submitted') return { label: item.late ? 'Submitted late' : 'Submitted', tone: item.late ? 'warning' : 'success' };
  if (!item.window.open) return { label: 'Closed', tone: 'danger' };
  if (item.submissionStatus === 'Draft') return { label: 'Draft saved', tone: 'primary' };
  return { label: 'Not started', tone: 'neutral' };
}

function Receipt({ receipt, onClose }) {
  return (
    <Modal title="Submission receipt" onClose={onClose}>
      <div className="print-area">
        <div className="review-summary">
          <div><span>Receipt no.</span><strong className="mono">{receipt.receiptNo}</strong></div>
          {receipt.student && <div><span>Student</span><strong>{receipt.student.name} ({receipt.student.rollno})</strong></div>}
          <div><span>Assignment</span><strong>{receipt.assignmentName}</strong></div>
          <div><span>Subject</span><strong>{receipt.subjectId}</strong></div>
          <div><span>Submitted</span><strong>{when(receipt.submittedAt)}{receipt.late ? ' (late)' : ''}</strong></div>
          <div><span>Attempt</span><strong>{receipt.attempt}</strong></div>
          <div><span>File</span><strong>{receipt.fileName || 'Text answer only'}</strong></div>
        </div>
      </div>
      <div className="form-actions no-print">
        <button className="btn ghost" onClick={() => window.print()}>Print</button>
        <button className="btn primary" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

function AssignmentCard({ item, onUpdate, onReceipt, setMessage, setError }) {
  const [answer, setAnswer] = useState(item.draftAnswer || '');
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState(false);
  const p = item.policy;
  const submitted = item.submissionStatus === 'Submitted';
  const editable = item.window.open && (!submitted || p.allowResubmission);
  const state = stateOf(item);

  const run = async (key, fn, ok) => {
    setBusy(key);
    setError('');
    setMessage('');
    try {
      const { data } = await fn();
      onUpdate(data);
      if (data.receipt) onReceipt({ ...data.receipt, assignmentName: item.assignmentName, subjectId: item.subjectId });
      if (ok) setMessage(ok);
    } catch (err) {
      setError(apiMessage(err, 'Something went wrong. Nothing was changed.'));
    } finally {
      setBusy('');
    }
  };

  const uploadFile = (file) => {
    if (!file) return;
    const ext = `.${file.name.split('.').pop().toLowerCase()}`;
    if (!p.acceptedTypes.includes(ext)) return setError(`Only ${p.acceptedTypes.join(', ')} files are accepted`);
    if (file.size > p.maxSizeMb * 1024 * 1024) return setError(`File is larger than ${p.maxSizeMb} MB`);
    const body = new FormData();
    body.append('file', file);
    run('file', () => api.post(`/api/assignments/${item._id}/attachment`, body, { headers: { 'Content-Type': 'multipart/form-data' } }), 'Attachment saved to your draft');
  };

  const lateText = p.allowLate
    ? `Late submissions accepted${p.lateUntil ? ` until ${fmtDate(p.lateUntil)}` : ''} and marked late`
    : 'No late submissions';

  return (
    <Card className="assignment-card">
      <div className="assignment-top">
        <div>
          <h3>{item.assignmentName}</h3>
          <small>{item.subjectName || item.subjectId} · Due {p.dueDate ? fmtDate(p.dueDate) : 'no due date'}{item.window.late ? ' · now in late period' : ''}</small>
        </div>
        <Badge tone={state.tone}>{state.label}</Badge>
      </div>

      {item.instructions && <p style={{ whiteSpace: 'pre-wrap' }}>{item.instructions}</p>}
      <p className="muted-sm">
        Accepted: {p.acceptedTypes.join(', ')} · max {p.maxSizeMb} MB · {lateText} · {p.allowResubmission ? 'resubmission allowed until the deadline' : 'one submission only'}
      </p>

      {submitted && (
        <div className="pt-hint ok">
          Submitted {when(item.submittedAt)}{item.late ? ' (late)' : ''} · receipt <span className="mono">{item.receiptNo}</span>
          {item.submissionFile && <> · <a href={fileUrl(item.submissionFile)} target="_blank" rel="noreferrer">📎 {item.submissionName || 'file'}</a></>}
          {' '}<button type="button" className="btn small ghost" onClick={() => onReceipt({ fetchId: item._id })}>Receipt</button>
        </div>
      )}

      {item.graded && (
        <div className="pt-hint info">
          {item.marks !== null && item.marks !== undefined && <strong>Marks: {item.marks}{p.maxMarks ? ` / ${p.maxMarks}` : ''}. </strong>}
          {item.feedback && <>Feedback: {item.feedback}</>}
        </div>
      )}

      {editable ? (
        <>
          <textarea
            rows="3" placeholder="Write your answer (saved as a draft until you submit)…"
            value={answer} onChange={(e) => setAnswer(e.target.value)}
          />
          <div className="assignment-file-row">
            {item.draftFile ? (
              <a className="assignment-file-link" href={fileUrl(item.draftFile)} target="_blank" rel="noreferrer">
                📎 {item.draftFileName} ({sizeText(item.draftFileSize)})
              </a>
            ) : <small className="muted">No attachment in draft</small>}
            <label className="btn small ghost file-btn">
              {busy === 'file' ? 'Uploading…' : item.draftFile ? 'Replace file' : 'Attach file'}
              <input type="file" hidden accept={p.acceptedTypes.join(',')} disabled={Boolean(busy)}
                onChange={(e) => { uploadFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            {item.draftFile && (
              <button type="button" className="btn small danger-ghost" disabled={Boolean(busy)}
                onClick={() => run('remove', () => api.delete(`/api/assignments/${item._id}/attachment`), 'Attachment removed from draft')}>
                Remove
              </button>
            )}
            {item.draftSavedAt && <small className="muted">Draft saved {when(item.draftSavedAt)}</small>}
          </div>
          <div className="assignment-actions">
            <button className="btn ghost" disabled={Boolean(busy)}
              onClick={() => run('draft', () => api.put(`/api/assignments/${item._id}`, { answer }), 'Draft saved')}>
              {busy === 'draft' ? 'Saving…' : 'Save draft'}
            </button>
            <button className="btn primary" disabled={Boolean(busy) || (!answer.trim() && !item.draftFile)} onClick={() => setConfirming(true)}>
              {busy === 'submit' ? 'Submitting…' : submitted ? 'Resubmit' : 'Final submit'}
            </button>
          </div>
        </>
      ) : !submitted && (
        <p className="pt-hint bad">The deadline has passed. Submissions are closed.</p>
      )}

      {confirming && (
        <ConfirmDialog
          message={`${submitted ? 'Resubmit' : 'Submit'} "${item.assignmentName}"${item.window.late ? ' (it will be marked late)' : ''}? ${p.allowResubmission ? 'You can resubmit until the deadline.' : 'You cannot change it afterwards.'}`}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            run('submit', () => api.post(`/api/assignments/${item._id}/submit`, { answer }), 'Submitted successfully');
          }}
        />
      )}
    </Card>
  );
}

export default function Assignments() {
  const { data, setData, loading, error, reload } = useFetch('/api/assignments', {
    events: ['assignment.created', 'assignment.published', 'assignment.updated', 'assignment.deleted',
      'assignment.evaluated', 'assignment.submitted', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [filter, setFilter] = useState('pending');
  const [receipt, setReceipt] = useState(null);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const rows = (data || []).filter((item) => {
    if (filter === 'all') return true;
    if (filter === 'submitted') return item.submissionStatus === 'Submitted';
    return item.submissionStatus !== 'Submitted';
  });

  const update = (updated) => setData((current) => current.map((row) => (row._id === updated._id ? { ...row, ...updated } : row)));

  const openReceipt = async (r) => {
    if (!r.fetchId) return setReceipt(r);
    try {
      const { data: full } = await api.get(`/api/assignments/${r.fetchId}/receipt`);
      setReceipt(full);
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not load receipt'));
    }
  };

  return (
    <>
      <PageHeader title="Assignments" subtitle="Save a draft, attach your file and submit before the deadline" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <div className="tabs">
        {[['pending', 'To do'], ['submitted', 'Submitted'], ['all', 'All']].map(([value, label]) => (
          <button key={value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{label}</button>
        ))}
      </div>
      <div className="assignment-list">
        {rows.length
          ? rows.map((item) => (
            <AssignmentCard key={item._id} item={item} onUpdate={update} onReceipt={openReceipt}
              setMessage={setMessage} setError={setErrorMessage} />
          ))
          : <Card><Empty message="No assignments in this view" /></Card>}
      </div>
      {receipt && <Receipt receipt={receipt} onClose={() => setReceipt(null)} />}
    </>
  );
}

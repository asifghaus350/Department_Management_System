import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';

export default function HodAttendance() {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const { data, loading, error, reload } = useFetch(`/api/hod/attendance?date=${date}`);
  const corrections = useFetch('/api/hod/corrections?status=Pending');
  const sessions = useFetch(`/api/hod/attendance/sessions?date=${date}`);
  const [reminding, setReminding] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [remark, setRemark] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading || corrections.loading || sessions.loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const remind = async () => {
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/hod/attendance/remind', { allocationId: reminding._id, date, message: 'Please submit today\'s attendance register.' });
      setReminding(null);
      setMessage('Reminder sent to faculty');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not send reminder')); }
    finally { setBusy(false); }
  };

  const cancelSession = async (row) => {
    setBusy(true);
    setErrorMessage('');
    try {
      await api.put(`/api/hod/attendance/sessions/${row._id}/cancel`, { remark: 'Cancelled by HOD' });
      setMessage('Session cancelled');
      sessions.reload();
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not cancel session')); }
    finally { setBusy(false); }
  };

  const review = async (status) => {
    setBusy(true);
    setErrorMessage('');
    try {
      await api.put(`/api/hod/corrections/${reviewing._id}/review`, { status, remark });
      setReviewing(null);
      setRemark('');
      setMessage(`Correction ${status.toLowerCase()}`);
      corrections.reload();
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not review correction')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader
        title="Students & attendance"
        subtitle="Register status, reminders and locked-register corrections"
        action={<input type="date" value={date} onChange={(e) => setDate(e.target.value)} />}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <Card>
        <div className="card-title"><h2>Register status</h2><span>{date}</span></div>
        <DataTable
          columns={[
            { key: 'subjectName', label: 'Subject' },
            { key: 'facultyName', label: 'Faculty' },
            { key: 'semesterId', label: 'Sem' },
            { key: 'section', label: 'Sec', render: (r) => r.section || '—' },
            { key: 'marked', label: 'Marked', render: (r) => `${r.marked}/${r.students}` },
            { key: 'status', label: 'Register', render: (r) => <Badge tone={r.status === 'Submitted' ? 'success' : 'warning'}>{r.status}</Badge> },
            { key: 'actions', label: 'Actions', render: (r) => r.status === 'Pending' ? (
              <button className="btn small primary" onClick={() => setReminding(r)}>Remind</button>
            ) : '—' }
          ]}
          rows={data?.rows}
          empty="No approved allocations for this date"
        />
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Session status</h2><span>{date}</span></div>
        <DataTable
          columns={[
            { key: 'subjectId', label: 'Subject' },
            { key: 'semesterId', label: 'Semester' },
            { key: 'section', label: 'Section', render: (r) => r.section || '—' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Submitted' ? 'success' : r.status === 'Cancelled' ? 'warning' : 'primary'}>{r.status}</Badge> },
            { key: 'actions', label: 'Actions', render: (r) => r.status === 'Scheduled' ? (
              <button className="btn small danger-ghost" disabled={busy} onClick={() => cancelSession(r)}>Cancel</button>
            ) : '—' }
          ]}
          rows={sessions.data}
          empty="No scheduled sessions for this date"
        />
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Correction requests</h2><span>{corrections.data?.length || 0} pending</span></div>
        <DataTable
          columns={[
            { key: 'facultyName', label: 'Faculty' },
            { key: 'rollno', label: 'Roll no' },
            { key: 'subjectId', label: 'Subject' },
            { key: 'attendanceDate', label: 'Date', render: (r) => new Date(r.attendanceDate).toLocaleDateString() },
            { key: 'change', label: 'Change', render: (r) => `${r.oldStatus} → ${r.newStatus}` },
            { key: 'reason', label: 'Reason', render: (r) => (
              <span>
                {r.reason}
                <small className="muted" style={{ display: 'block' }}>
                  {r.raisedBy === 'student' ? `Raised by student · verified by faculty${r.facultyRemark ? `: ${r.facultyRemark}` : ''}` : 'Raised by faculty'}
                </small>
              </span>
            ) },
            { key: 'actions', label: 'Actions', render: (r) => (
              <div className="row-actions">
                <button className="btn small primary" onClick={() => { setReviewing(r); setRemark(''); }}>Decide</button>
              </div>
            ) }
          ]}
          rows={corrections.data}
          empty="No correction requests"
        />
      </Card>

      {reminding && (
        <Modal title={`Remind ${reminding.facultyName}`} onClose={() => setReminding(null)}>
          <p className="muted">{reminding.subjectName} · {reminding.semesterId} {reminding.section || ''}</p>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setReminding(null)}>Cancel</button>
            <button className="btn primary" disabled={busy} onClick={remind}>{busy ? 'Sending…' : 'Send reminder'}</button>
          </div>
        </Modal>
      )}

      {reviewing && (
        <Modal title={`Correction · ${reviewing.rollno}`} onClose={() => setReviewing(null)}>
          <div className="pt-hint info">Old: {reviewing.oldStatus} → Proposed: {reviewing.newStatus} · Reason: {reviewing.reason}</div>
          {(reviewing.history || []).length > 0 && (
            <div className="hod-history">
              {(reviewing.history || []).map((h, i) => (
                <p key={i}><strong>{h.action}</strong> by {h.user} · {h.reason || h.remark || '—'} · {new Date(h.at).toLocaleString()}</p>
              ))}
            </div>
          )}
          <Field label="Decision remark"><textarea rows="3" value={remark} onChange={(e) => setRemark(e.target.value)} /></Field>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
            <button className="btn danger-ghost" disabled={busy} onClick={() => review('Rejected')}>Reject</button>
            <button className="btn primary" disabled={busy} onClick={() => review('Approved')}>Approve</button>
          </div>
        </Modal>
      )}
    </>
  );
}

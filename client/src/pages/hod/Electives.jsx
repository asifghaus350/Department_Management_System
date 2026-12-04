import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';

const TONE = { Pending: 'warning', Approved: 'success', Rejected: 'danger' };
const toInputDate = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '');

// Used by HOD (own department) and admin (all departments).
export default function Electives({ base = '/api/hod' }) {
  const [semesterId, setSemesterId] = useState('');
  const [status, setStatus] = useState('Pending');
  const query = new URLSearchParams({ ...(semesterId ? { semesterId } : {}), ...(status ? { status } : {}) }).toString();
  const { data, loading, error, reload } = useFetch(`${base}/electives?${query}`);
  const [reviewing, setReviewing] = useState(null);
  const [decision, setDecision] = useState({ status: 'Approved', remark: '' });
  const [windowForm, setWindowForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [err, setErr] = useState('');

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const run = async (fn, ok) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
      setMessage(ok);
      setReviewing(null);
      setWindowForm(null);
      reload();
    } catch (e) {
      setErr(apiMessage(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };

  const semesters = data.semesters.filter((s) => s.electives > 0);

  const columns = [
    { key: 'student', label: 'Student', render: (r) => <span>{r.studentName}<br /><small className="muted">{r.rollno}{r.section ? ` · Sec ${r.section}` : ''}</small></span> },
    { key: 'subject', label: 'Elective', render: (r) => <span>{r.subjectName}<br /><small className="muted">{r.subjectId}{r.electiveGroup ? ` · ${r.electiveGroup}` : ''}</small></span> },
    { key: 'semesterId', label: 'Semester' },
    { key: 'createdAt', label: 'Chosen on', render: (r) => fmtDate(r.createdAt) },
    { key: 'status', label: 'Status', render: (r) => <Badge tone={TONE[r.status]}>{r.status}</Badge> },
    {
      key: 'actions', label: '', render: (r) => r.status === 'Pending' && (
        <div className="row-actions">
          <button className="btn small primary" onClick={() => { setReviewing(r); setDecision({ status: 'Approved', remark: '' }); }}>Approve</button>
          <button className="btn small danger-ghost" onClick={() => { setReviewing(r); setDecision({ status: 'Rejected', remark: '' }); }}>Reject</button>
        </div>
      )
    }
  ];

  return (
    <>
      <PageHeader title="Elective registrations" subtitle="Open the selection window, then approve or reject student choices" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={err} onClose={() => setErr('')} />

      <Card>
        <div className="card-title"><h2>Selection windows</h2><span>Only semesters that offer electives are listed</span></div>
        <DataTable
          rows={semesters}
          empty="No semester has elective subjects yet. Mark subjects as type “Elective” first."
          columns={[
            { key: 'name', label: 'Semester', render: (s) => `${s.name} (${s.semesterId})` },
            { key: 'electives', label: 'Electives' },
            { key: 'open', label: 'Selection', render: (s) => <Badge tone={s.electiveSelectionOpen ? 'success' : 'neutral'}>{s.electiveSelectionOpen ? 'Open' : 'Closed'}</Badge> },
            { key: 'deadline', label: 'Deadline', render: (s) => (s.electiveDeadline ? fmtDate(s.electiveDeadline) : '—') },
            { key: 'actions', label: '', render: (s) => <button className="btn small ghost" onClick={() => setWindowForm({ semesterId: s.semesterId, name: s.name, open: s.electiveSelectionOpen, deadline: toInputDate(s.electiveDeadline) })}>Edit</button> }
          ]}
        />
      </Card>

      <Card>
        <div className="card-title">
          <h2>Student choices</h2>
          <div className="row-actions">
            <select value={semesterId} onChange={(e) => setSemesterId(e.target.value)} aria-label="Semester">
              <option value="">All semesters</option>
              {semesters.map((s) => <option key={s.semesterId} value={s.semesterId}>{s.name}</option>)}
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
              <option value="">All</option>
              <option value="Pending">Pending</option>
              <option value="Approved">Approved</option>
              <option value="Rejected">Rejected</option>
            </select>
          </div>
        </div>
        <DataTable columns={columns} rows={data.rows} empty="No elective choices" />
      </Card>

      {reviewing && (
        <Modal title={`${decision.status === 'Approved' ? 'Approve' : 'Reject'} · ${reviewing.subjectName}`} onClose={() => setReviewing(null)}>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); run(() => api.put(`${base}/electives/${reviewing._id}/review`, decision), `Choice ${decision.status.toLowerCase()}`); }}>
            <p>{reviewing.studentName} ({reviewing.rollno})</p>
            <Field label={decision.status === 'Rejected' ? 'Reason (required)' : 'Note (optional)'}>
              <textarea rows="3" required={decision.status === 'Rejected'} minLength={decision.status === 'Rejected' ? 3 : undefined}
                value={decision.remark} onChange={(e) => setDecision({ ...decision, remark: e.target.value })} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
              <button className={`btn ${decision.status === 'Approved' ? 'primary' : 'danger'}`} disabled={busy}>{busy ? 'Saving…' : decision.status === 'Approved' ? 'Approve' : 'Reject'}</button>
            </div>
          </form>
        </Modal>
      )}

      {windowForm && (
        <Modal title={`Elective selection · ${windowForm.name}`} onClose={() => setWindowForm(null)}>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); run(() => api.put(`${base}/electives/window`, windowForm), 'Selection window saved'); }}>
            <Field label="Selection">
              <select value={windowForm.open ? 'open' : 'closed'} onChange={(e) => setWindowForm({ ...windowForm, open: e.target.value === 'open' })}>
                <option value="open">Open for students</option>
                <option value="closed">Closed</option>
              </select>
            </Field>
            <Field label="Last date for students" hint="Students can choose or withdraw until the end of this day">
              <input type="date" value={windowForm.deadline} onChange={(e) => setWindowForm({ ...windowForm, deadline: e.target.value })} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setWindowForm(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

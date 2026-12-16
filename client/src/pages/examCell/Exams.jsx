import { useEffect, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import { fmtDate, rupees, toInputDate } from '../../utils/format';
import '../../styles/portal.css';

const TABS = ['sessions', 'schedule', 'registrations', 'admit', 'corrections'];
const SESSION_EMPTY = {
  sessionId: '', name: '', academicYear: '', semesterId: '', courseId: '',
  registrationOpen: '', registrationDeadline: '', examFee: 0, backlogSubjectIds: '',
  schedulePublished: false, admitReleaseDate: '', centre: '', instructions: '', status: 'Draft', active: true
};
const PAPER_EMPTY = { subjectId: '', subjectName: '', paperCode: '', date: '', time: '', reportingTime: '', room: '', examType: 'Regular' };

export default function ExamCellExams() {
  const [tab, setTab] = useState('sessions');
  const sessions = useFetch('/api/exam-cell/sessions');
  const [sessionId, setSessionId] = useState('');
  const [sessionEdit, setSessionEdit] = useState(null);
  const [paperEdit, setPaperEdit] = useState(null);
  const [decision, setDecision] = useState(null);
  const [hold, setHold] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const list = sessions.data || [];
  useEffect(() => {
    if (!sessionId && list.length) setSessionId(list[0].sessionId);
  }, [list, sessionId]);
  const active = list.find((s) => s.sessionId === sessionId) || null;

  const act = async (url, body, success, method = 'post') => {
    setBusy(true); setError(''); setMessage('');
    try {
      await api[method](url, body);
      setMessage(success);
      sessions.reload();
      return true;
    } catch (err) {
      setError(apiMessage(err, 'Could not save changes'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveSession = async (event) => {
    event.preventDefault();
    const f = sessionEdit;
    const body = {
      ...f,
      examFee: Number(f.examFee) || 0,
      backlogSubjects: String(f.backlogSubjectIds || '').split(',').map((s) => s.trim()).filter(Boolean)
        .map((subjectId) => ({ subjectId, name: subjectId })),
      registrationOpen: f.registrationOpen || null,
      registrationDeadline: f.registrationDeadline || null,
      admitReleaseDate: f.admitReleaseDate || null
    };
    delete body.backlogSubjectIds;
    if (await act(f._id ? `/api/exam-cell/sessions/${f._id}` : '/api/exam-cell/sessions', body, 'Exam session saved', f._id ? 'put' : 'post')) {
      setSessionId(body.sessionId);
      setSessionEdit(null);
    }
  };

  const togglePublish = async (row, patch) => {
    await act(`/api/exam-cell/sessions/${row._id}`, {
      sessionId: row.sessionId, name: row.name, academicYear: row.academicYear, semesterId: row.semesterId,
      courseId: row.courseId, registrationOpen: row.registrationOpen, registrationDeadline: row.registrationDeadline,
      examFee: row.examFee, schedulePublished: patch.schedulePublished ?? row.schedulePublished,
      admitReleaseDate: row.admitReleaseDate, centre: row.centre, instructions: row.instructions,
      status: patch.status ?? row.status, active: row.active, backlogSubjects: row.backlogSubjects || []
    }, patch.message, 'put');
  };

  if (sessions.loading) return <Loading />;
  if (sessions.error) return <ErrorBox message={sessions.error} onRetry={sessions.reload} />;

  return (
    <>
      <PageHeader title="Examination Cell" subtitle="Sessions, date sheets, forms, admit cards and corrections" />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <div className="stat-grid four exam-stats">
        <StatCard label="Sessions" value={list.length} hint="Configured exam sessions" tone="primary" />
        <StatCard label="Published" value={list.filter((s) => s.status === 'Published').length} hint="Visible to students" tone="teal" />
        <StatCard label="Date sheets" value={list.filter((s) => s.schedulePublished).length} hint="Ready for admit cards" tone="teal" />
        <StatCard label="Active" value={list.filter((s) => s.active).length} hint="Open in student portal" tone="primary" />
      </div>

      <div className="tabs exam-tabs">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab !== 'sessions' && (
        <Card style={{ marginBottom: 16 }}>
          <div className="pt-toolbar">
            <Field label="Exam session">
              <select value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
                <option value="">Select session</option>
                {list.map((s) => <option key={s.sessionId} value={s.sessionId}>{s.name} ({s.academicYear})</option>)}
              </select>
            </Field>
            <div className="spacer" />
            {active && <span className="muted-sm">{active.semesterId} · {active.status} · fee {rupees(active.examFee)}</span>}
          </div>
          {!sessionId && <div className="pt-hint warn">Select a session to manage this section.</div>}
        </Card>
      )}

      {tab === 'sessions' && (
        <Card>
          <div className="card-title">
            <h2>Exam sessions</h2>
            <button className="btn primary small" onClick={() => setSessionEdit({ ...SESSION_EMPTY, academicYear: new Date().getFullYear() + '-' + String(new Date().getFullYear() + 1).slice(-2) })}>+ New session</button>
          </div>
          <DataTable
            rows={list}
            empty="No exam sessions configured yet"
            columns={[
              { key: 'name', label: 'Session', render: (r) => <><strong>{r.name}</strong><div className="muted-sm">{r.sessionId}</div></> },
              { key: 'academicYear', label: 'Year' },
              { key: 'semesterId', label: 'Semester' },
              { key: 'window', label: 'Registration', render: (r) => r.registrationDeadline ? fmtDate(r.registrationDeadline) : '—' },
              { key: 'fee', label: 'Fee', render: (r) => rupees(r.examFee) },
              { key: 'counts', label: 'Forms / cards', render: (r) => `${r.counts?.registrations || 0} / ${r.counts?.cards || 0}` },
              { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Published' ? 'success' : 'neutral'}`}>{r.status}</span> },
              { key: 'actions', label: 'Actions', render: (r) => (
                <div className="row-actions">
                  <button className="btn small ghost" onClick={() => setSessionEdit({
                    ...r,
                    registrationOpen: toInputDate(r.registrationOpen),
                    registrationDeadline: toInputDate(r.registrationDeadline),
                    admitReleaseDate: toInputDate(r.admitReleaseDate),
                    backlogSubjectIds: (r.backlogSubjects || []).map((b) => b.subjectId).join(', ')
                  })}>Edit</button>
                  <button
                    className="btn small ghost" disabled={busy}
                    onClick={() => togglePublish(r, { status: r.status === 'Published' ? 'Draft' : 'Published', message: r.status === 'Published' ? 'Session moved to draft' : 'Session published to students' })}
                  >{r.status === 'Published' ? 'Unpublish' : 'Publish'}</button>
                  <button
                    className={`btn small ${r.schedulePublished ? 'ghost' : 'primary'}`} disabled={busy}
                    onClick={() => togglePublish(r, { schedulePublished: !r.schedulePublished, message: r.schedulePublished ? 'Date sheet hidden' : 'Date sheet published' })}
                  >{r.schedulePublished ? 'Hide sheet' : 'Publish sheet'}</button>
                </div>
              ) }
            ]}
          />
        </Card>
      )}

      {tab === 'schedule' && sessionId && <SchedulePanel sessionId={sessionId} setPaperEdit={setPaperEdit} />}
      {tab === 'registrations' && sessionId && <RegistrationPanel sessionId={sessionId} setDecision={setDecision} />}
      {tab === 'admit' && sessionId && <AdmitPanel sessionId={sessionId} setHold={setHold} act={act} busy={busy} />}
      {tab === 'corrections' && sessionId && <CorrectionPanel sessionId={sessionId} setDecision={setDecision} />}

      {/* Session editor */}
      {sessionEdit && (
        <Modal title={sessionEdit._id ? 'Edit exam session' : 'New exam session'} onClose={() => setSessionEdit(null)} width={680}>
          <form onSubmit={saveSession} className="form-grid">
            <Field label="Session ID"><input required value={sessionEdit.sessionId} disabled={!!sessionEdit._id} onChange={(e) => setSessionEdit({ ...sessionEdit, sessionId: e.target.value })} /></Field>
            <Field label="Display name"><input required value={sessionEdit.name} onChange={(e) => setSessionEdit({ ...sessionEdit, name: e.target.value })} placeholder="Odd Semester Examination 2026-27" /></Field>
            <Field label="Academic year"><input required value={sessionEdit.academicYear} onChange={(e) => setSessionEdit({ ...sessionEdit, academicYear: e.target.value })} placeholder="2026-27" /></Field>
            <Field label="Semester"><input required value={sessionEdit.semesterId} onChange={(e) => setSessionEdit({ ...sessionEdit, semesterId: e.target.value })} placeholder="BT1" /></Field>
            <Field label="Course (optional)"><input value={sessionEdit.courseId} onChange={(e) => setSessionEdit({ ...sessionEdit, courseId: e.target.value })} placeholder="CS" /></Field>
            <Field label="Exam fee (total)"><input type="number" min="0" value={sessionEdit.examFee} onChange={(e) => setSessionEdit({ ...sessionEdit, examFee: e.target.value })} /></Field>
            <Field label="Registration opens"><input type="date" value={sessionEdit.registrationOpen} onChange={(e) => setSessionEdit({ ...sessionEdit, registrationOpen: e.target.value })} /></Field>
            <Field label="Registration deadline"><input type="date" value={sessionEdit.registrationDeadline} onChange={(e) => setSessionEdit({ ...sessionEdit, registrationDeadline: e.target.value })} /></Field>
            <Field label="Admit card release date"><input type="date" value={sessionEdit.admitReleaseDate} onChange={(e) => setSessionEdit({ ...sessionEdit, admitReleaseDate: e.target.value })} /></Field>
            <Field label="Centre"><input value={sessionEdit.centre} onChange={(e) => setSessionEdit({ ...sessionEdit, centre: e.target.value })} /></Field>
            <Field label="Backlog subject IDs" hint="Comma separated"><input value={sessionEdit.backlogSubjectIds} onChange={(e) => setSessionEdit({ ...sessionEdit, backlogSubjectIds: e.target.value })} /></Field>
            <div className="field full">
              <span>Instructions printed on the card</span>
              <textarea rows="3" value={sessionEdit.instructions} onChange={(e) => setSessionEdit({ ...sessionEdit, instructions: e.target.value })} />
            </div>
            <label className="field" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="checkbox" checked={!!sessionEdit.schedulePublished} onChange={(e) => setSessionEdit({ ...sessionEdit, schedulePublished: e.target.checked })} />
              <span>Date sheet published</span>
            </label>
            <label className="field" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="checkbox" checked={sessionEdit.active !== false} onChange={(e) => setSessionEdit({ ...sessionEdit, active: e.target.checked })} />
              <span>Visible to students</span>
            </label>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setSessionEdit(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save session'}</button>
            </div>
          </form>
        </Modal>
      )}

      {paperEdit && (
        <PaperEditor sessionId={sessionId} paper={paperEdit} onClose={() => setPaperEdit(null)} reloadKey={sessionId} />
      )}

      {decision && (
        <DecisionModal
          title={decision.kind === 'registration' ? 'Review exam form' : 'Review card correction'}
          onClose={() => setDecision(null)}
          onConfirm={async (status, remark) => {
            const ok = await act(
              decision.kind === 'registration'
                ? `/api/exam-cell/registrations/${decision.id}/review`
                : `/api/exam-cell/corrections/${decision.id}/review`,
              { status, remark },
              `${decision.kind === 'registration' ? 'Exam form' : 'Correction request'} ${status.toLowerCase()}`,
              'put'
            );
            if (ok) setDecision(null);
          }}
          busy={busy}
        />
      )}

      {hold && (
        <Modal title={`Place ${hold.rollno} on hold`} onClose={() => setHold(null)}>
          <form onSubmit={(e) => {
            e.preventDefault();
            act('/api/exam-cell/admit/hold', { sessionId: hold.sessionId, rollno: hold.rollno, holdReason: hold.holdReason }, 'Card placed on hold')
              .then((ok) => { if (ok) setHold(null); });
          }}>
            <Field label="Authorised reason"><textarea rows="3" required value={hold.holdReason} onChange={(e) => setHold({ ...hold, holdReason: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setHold(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>Place on hold</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

/* ---------------- Date sheet ---------------- */
function SchedulePanel({ sessionId, setPaperEdit }) {
  const papers = useFetch(`/api/exam-cell/schedule?sessionId=${encodeURIComponent(sessionId)}`);
  const subjects = useFetch('/api/subjects');
  const sessions = useFetch('/api/exam-cell/sessions');
  if (papers.loading || subjects.loading) return <Loading />;
  if (papers.error) return <ErrorBox message={papers.error} onRetry={papers.reload} />;
  const session = (sessions.data || []).find((s) => s.sessionId === sessionId);
  return (
    <Card>
      <div className="card-title">
        <h2>Date sheet · {session?.name || sessionId}</h2>
        <button className="btn primary small" onClick={() => setPaperEdit({ ...PAPER_EMPTY, paperCode: '', venue: '' })}>+ Add paper</button>
      </div>
      {!session?.schedulePublished && <div className="pt-hint warn" style={{ marginBottom: 12 }}>This date sheet is not published to students yet.</div>}
      <DataTable
        rows={papers.data}
        empty="No papers added to this session"
        columns={[
          { key: 'paperCode', label: 'Code', render: (r) => <span className="pt-code">{r.paperCode || r.subjectId}</span> },
          { key: 'subjectName', label: 'Subject' },
          { key: 'examType', label: 'Type', render: (r) => <span className={`badge ${r.examType === 'Backlog' ? 'warning' : 'primary'}`}>{r.examType || 'Regular'}</span> },
          { key: 'date', label: 'Date', render: (r) => fmtDate(r.date) },
          { key: 'time', label: 'Timing', render: (r) => r.time || '—' },
          { key: 'reportingTime', label: 'Reporting', render: (r) => r.reportingTime || '—' },
          { key: 'venue', label: 'Venue', render: (r) => r.venue || r.room || '—' },
          { key: 'actions', label: 'Actions', render: (r) => <button className="btn small ghost" onClick={() => setPaperEdit({ ...r, date: toInputDate(r.date) })}>Edit</button> }
        ]}
      />
    </Card>
  );
}

function PaperEditor({ sessionId, paper, onClose }) {
  const [form, setForm] = useState({ ...paper, sessionId });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const subjects = useFetch('/api/subjects');
  const save = async (event) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await api[form._id ? 'put' : 'post'](form._id ? `/api/exam-cell/schedule/${form._id}` : '/api/exam-cell/schedule', form);
      onClose();
    } catch (err) {
      setError(apiMessage(err, 'Could not save paper'));
    } finally { setBusy(false); }
  };
  return (
    <Modal title={form._id ? 'Edit paper' : 'Add paper'} onClose={onClose}>
      <form onSubmit={save} className="form-grid">
        <Alert type="error" message={error} onClose={() => setError('')} />
        <div className="field full">
          <span>Subject</span>
          <select required value={form.subjectId} onChange={(e) => {
            const s = (subjects.data || []).find((x) => x.subjectId === e.target.value);
            setForm({ ...form, subjectId: e.target.value, subjectName: s?.name || form.subjectName, paperCode: form.paperCode || e.target.value });
          }}>
            <option value="">Select subject</option>
            {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name} ({s.subjectId})</option>)}
          </select>
        </div>
        <Field label="Paper code"><input value={form.paperCode} onChange={(e) => setForm({ ...form, paperCode: e.target.value })} /></Field>
        <Field label="Type">
          <select value={form.examType} onChange={(e) => setForm({ ...form, examType: e.target.value })}>
            <option value="Regular">Regular</option><option value="Backlog">Backlog</option>
          </select>
        </Field>
        <Field label="Date"><input type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
        <Field label="Timing"><input value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} placeholder="09:00 – 12:00" /></Field>
        <Field label="Reporting time"><input value={form.reportingTime} onChange={(e) => setForm({ ...form, reportingTime: e.target.value })} placeholder="08:30 AM" /></Field>
        <Field label="Room"><input value={form.room} onChange={(e) => setForm({ ...form, room: e.target.value })} placeholder="F24" /></Field>
        <Field label="Venue / centre"><input value={form.venue} onChange={(e) => setForm({ ...form, venue: e.target.value })} placeholder="Exam Hall A" /></Field>
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save paper'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- Registrations ---------------- */
function RegistrationPanel({ sessionId, setDecision }) {
  const rows = useFetch(`/api/exam-cell/registrations?sessionId=${encodeURIComponent(sessionId)}`);
  if (rows.loading) return <Loading />;
  if (rows.error) return <ErrorBox message={rows.error} onRetry={rows.reload} />;
  return (
    <Card>
      <div className="card-title"><h2>Exam forms</h2><span>{rows.data?.length || 0} submission(s)</span></div>
      <DataTable
        rows={rows.data}
        empty="No exam forms submitted for this session"
        columns={[
          { key: 'rollno', label: 'Roll no', render: (r) => <span className="pt-code">{r.rollno}</span> },
          { key: 'name', label: 'Student' },
          { key: 'ack', label: 'Acknowledgement', render: (r) => <span className="mono">{r.acknowledgementNo}</span> },
          { key: 'papers', label: 'Papers', render: (r) => r.papers.length },
          { key: 'submitted', label: 'Submitted', render: (r) => fmtDate(r.submittedAt) },
          { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Approved' ? 'success' : r.status === 'Rejected' ? 'danger' : 'warning'}`}>{r.status}</span> },
          { key: 'actions', label: 'Review', render: (r) => <button className="btn small ghost" onClick={() => setDecision({ kind: 'registration', id: r._id, label: `${r.name} · ${r.acknowledgementNo}` })}>Decide</button> }
        ]}
      />
    </Card>
  );
}

/* ---------------- Admit cards ---------------- */
function AdmitPanel({ sessionId, setHold, act, busy }) {
  const queue = useFetch(`/api/exam-cell/admit-queue?sessionId=${encodeURIComponent(sessionId)}`);
  if (queue.loading) return <Loading />;
  if (queue.error) return <ErrorBox message={queue.error} onRetry={queue.reload} />;
  const rows = queue.data?.rows || [];
  return (
    <Card>
      <div className="card-title">
        <h2>Admit card issue</h2>
        <span>{rows.filter((r) => ['Available', 'Reissued'].includes(r.card?.status)).length} issued · {rows.filter((r) => r.card?.status === 'On hold').length} on hold</span>
      </div>
      <DataTable
        rows={rows}
        empty="No students enrolled in this semester"
        columns={[
          { key: 'rollno', label: 'Roll no', render: (r) => <span className="pt-code">{r.rollno}</span> },
          { key: 'name', label: 'Student' },
          { key: 'attendance', label: 'Attendance', render: (r) => r.attendance === null ? '—' : `${r.attendance}%` },
          { key: 'fee', label: 'Fee due', render: (r) => r.feeBalance ? <span className="text-danger">{rupees(r.feeBalance)}</span> : r.feeBalance === null ? '—' : 'Nil' },
          { key: 'form', label: 'Form', render: (r) => <span className={`badge ${r.registration?.status === 'Approved' ? 'success' : 'warning'}`}>{r.registration?.status || 'Not submitted'}</span> },
          { key: 'card', label: 'Card', render: (r) => (
            <span className={`badge ${['Available', 'Reissued'].includes(r.card?.status) ? 'success' : r.card?.status === 'On hold' ? 'danger' : 'neutral'}`}>
              {r.card?.status || 'Not issued yet'}{r.card?.version ? ` · v${r.card.version}` : ''}
            </span>
          ) },
          { key: 'reasons', label: 'Hold reasons', render: (r) => r.reasons?.length ? <span className="muted-sm">{r.reasons.join('; ')}</span> : '—' },
          { key: 'actions', label: 'Actions', render: (r) => (
            <div className="row-actions">
              <button
                className="btn small primary" disabled={busy || r.registration?.status !== 'Approved'}
                onClick={() => act('/api/exam-cell/admit/issue', { sessionId, rollno: r.rollno }, `Admit card processed for ${r.rollno}`)}
              >Issue</button>
              {r.card && ['Available', 'Reissued'].includes(r.card.status) && (
                <button
                  className="btn small ghost" disabled={busy}
                  onClick={() => act('/api/exam-cell/admit/reissue', { sessionId, rollno: r.rollno }, `Admit card reissued for ${r.rollno}`)}
                >Reissue</button>
              )}
              <button
                className="btn small danger-ghost" disabled={busy}
                onClick={() => setHold({ sessionId, rollno: r.rollno, holdReason: '' })}
              >Hold</button>
            </div>
          ) }
        ]}
      />
    </Card>
  );
}

/* ---------------- Corrections ---------------- */
function CorrectionPanel({ sessionId, setDecision }) {
  const rows = useFetch(`/api/exam-cell/corrections?sessionId=${encodeURIComponent(sessionId)}`);
  if (rows.loading) return <Loading />;
  if (rows.error) return <ErrorBox message={rows.error} onRetry={rows.reload} />;
  return (
    <Card>
      <div className="card-title"><h2>Card correction requests</h2><span>{rows.data?.length || 0} request(s)</span></div>
      <DataTable
        rows={rows.data}
        empty="No correction requests for this session"
        columns={[
          { key: 'reference', label: 'Reference', render: (r) => <span className="mono">{r.reference}</span> },
          { key: 'rollno', label: 'Student', render: (r) => <><strong>{r.name}</strong><div className="muted-sm">{r.rollno}</div></> },
          { key: 'field', label: 'Field' },
          { key: 'requested', label: 'Requested', render: (r) => r.requestedValue || '—' },
          { key: 'reason', label: 'Reason', render: (r) => <span className="muted-sm">{r.reason}</span> },
          { key: 'document', label: 'Document', render: (r) => r.document ? <a href={r.document} target="_blank" rel="noreferrer">View</a> : '—' },
          { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Approved' ? 'success' : r.status === 'Rejected' ? 'danger' : 'warning'}`}>{r.status}</span> },
          { key: 'actions', label: 'Review', render: (r) => (r.status === 'Pending'
            ? <button className="btn small ghost" onClick={() => setDecision({ kind: 'correction', id: r._id, label: `${r.reference} · ${r.field}` })}>Decide</button>
            : <span className="muted-sm">Decided</span>) }
        ]}
      />
    </Card>
  );
}

function DecisionModal({ title, onClose, onConfirm, busy }) {
  const [status, setStatus] = useState('Approved');
  const [remark, setRemark] = useState('');
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onConfirm(status, remark); }}>
        <Field label="Decision">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="Approved">Approve</option><option value="Rejected">Reject</option>
          </select>
        </Field>
        <Field label="Remark"><textarea rows="3" value={remark} onChange={(e) => setRemark(e.target.value)} /></Field>
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Submit decision'}</button>
        </div>
      </form>
    </Modal>
  );
}

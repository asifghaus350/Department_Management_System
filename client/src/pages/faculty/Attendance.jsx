import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiMessage, downloadFile } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

const REQ_TONE = { Pending: 'warning', Approved: 'success', Rejected: 'danger', Returned: 'warning', Withdrawn: 'neutral' };
const STATUS_TONE = { Present: 'success', Absent: 'danger', Late: 'warning', Excused: 'primary' };
const SESSION_TONE = {
  Scheduled: 'neutral', Open: 'primary', Draft: 'warning', Submitted: 'success',
  Finalized: 'success', Locked: 'neutral', Reopened: 'warning', Cancelled: 'danger'
};
const TYPE_TONE = { Substitute: 'primary', Makeup: 'warning', Rescheduled: 'warning', Scheduled: 'neutral' };

const pad = (n) => String(n).padStart(2, '0');
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const shiftDate = (key, days) => {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const qs = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v !== null && v !== undefined)).toString();

// Student-raised requests waiting for this faculty member, plus recent decisions.
function CorrectionRequests({ onChanged }) {
  const list = useFetch('/api/faculty/corrections');
  const [acting, setActing] = useState(null);
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  if (list.loading && !list.data) return null;
  if (list.error) return <ErrorBox message={list.error} onRetry={list.reload} />;
  const rows = (list.data || []).filter((c) => c.raisedBy === 'student');
  if (!rows.length) return null;
  const waiting = rows.filter((c) => c.status === 'Pending' && c.stage === 'Faculty').length;

  const decide = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.put(`/api/faculty/corrections/${acting.row._id}/verify`, { decision: acting.decision, remark });
      setMsg(data.status === 'Approved' ? 'Register corrected' : data.stage === 'HOD' ? 'Verified and sent to the HOD (register is locked)' : 'Request rejected');
      setActing(null);
      list.reload();
      onChanged();
    } catch (e) {
      setErr(apiMessage(e, 'Could not save decision'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="card-title"><h2>Student correction requests</h2><span>{waiting} waiting for you</span></div>
      <Alert message={msg} onClose={() => setMsg('')} />
      <DataTable
        rows={rows}
        columns={[
          { key: 'rollno', label: 'Student' },
          { key: 'class', label: 'Class', render: (c) => <span>{c.subjectId}<br /><small className="muted">{fmtDate(c.attendanceDate)}</small></span> },
          { key: 'change', label: 'Change', render: (c) => `${c.oldStatus} → ${c.newStatus}` },
          { key: 'reason', label: 'Reason', render: (c) => <span>{c.reason}{c.evidence && <small className="muted" style={{ display: 'block' }}>Evidence: {c.evidence}</small>}</span> },
          { key: 'status', label: 'Status', render: (c) => <Badge tone={REQ_TONE[c.status]}>{c.status === 'Pending' ? (c.stage === 'Faculty' ? 'Needs your check' : 'With HOD') : c.status}</Badge> },
          {
            key: 'actions', label: '', render: (c) => c.status === 'Pending' && c.stage === 'Faculty' && (
              <div className="row-actions">
                <button className="btn small primary" onClick={() => { setActing({ row: c, decision: 'Verified' }); setRemark(''); setErr(''); }}>Verify</button>
                <button className="btn small danger-ghost" onClick={() => { setActing({ row: c, decision: 'Rejected' }); setRemark(''); setErr(''); }}>Reject</button>
              </div>
            )
          }
        ]}
      />
      {acting && (
        <Modal title={acting.decision === 'Verified' ? 'Verify correction' : 'Reject correction'} onClose={() => setActing(null)}>
          <form className="form-grid" onSubmit={decide}>
            <Alert type="error" message={err} onClose={() => setErr('')} />
            <p>{acting.row.rollno} · {acting.row.subjectId} · {fmtDate(acting.row.attendanceDate)}: {acting.row.oldStatus} → {acting.row.newStatus}</p>
            {acting.decision === 'Verified' && (
              <p className="muted-sm">{acting.row.locked
                ? 'This register is locked. After your verification the HOD approves the change.'
                : 'The register is still open, so the entry is corrected right away.'}</p>
            )}
            <Field label={acting.decision === 'Rejected' ? 'Reason (required, shown to the student)' : 'Note (optional)'}>
              <textarea rows="3" required={acting.decision === 'Rejected'} minLength={acting.decision === 'Rejected' ? 3 : undefined}
                value={remark} onChange={(e) => setRemark(e.target.value)} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setActing(null)}>Cancel</button>
              <button className={`btn ${acting.decision === 'Verified' ? 'primary' : 'danger'}`} disabled={busy}>{busy ? 'Saving…' : acting.decision === 'Verified' ? 'Verify' : 'Reject'}</button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}

// Faculty confirms what was taught once the register is submitted.
function DeliveryForm({ session, onSaved }) {
  const [form, setForm] = useState({
    topicCovered: session.topicCovered || '',
    deliveredMinutes: session.deliveredMinutes || session.durationMinutes || '',
    teachingRemarks: session.teachingRemarks || '',
    actualStartTime: '', actualEndTime: ''
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const save = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.post(`/api/attendance/sessions/${session._id}/delivery`, {
        ...form, deliveredMinutes: Number(form.deliveredMinutes)
      });
      setMsg(data.replayed ? 'Delivery was already confirmed with these details' : 'Class delivery confirmed');
      onSaved();
    } catch (e) {
      setErr(apiMessage(e, 'Could not confirm delivery'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <div className="card-title">
        <h2>Class delivery</h2>
        <span>{session.deliveryConfirmedAt ? <Badge tone="success">Confirmed {fmtDate(session.deliveryConfirmedAt)}</Badge> : <Badge tone="warning">Not confirmed</Badge>}</span>
      </div>
      <Alert message={msg} onClose={() => setMsg('')} />
      <Alert type="error" message={err} onClose={() => setErr('')} />
      <form className="form-grid two" onSubmit={save}>
        <Field label="Topic covered">
          <input required minLength={3} maxLength={200} value={form.topicCovered} onChange={(e) => setForm({ ...form, topicCovered: e.target.value })} />
        </Field>
        <Field label="Delivered duration (minutes)">
          <input type="number" required min={1} max={600} step={1} value={form.deliveredMinutes} onChange={(e) => setForm({ ...form, deliveredMinutes: e.target.value })} />
        </Field>
        <Field label="Actual start (optional)">
          <input type="time" value={form.actualStartTime} onChange={(e) => setForm({ ...form, actualStartTime: e.target.value })} />
        </Field>
        <Field label="Actual end (optional)">
          <input type="time" value={form.actualEndTime} onChange={(e) => setForm({ ...form, actualEndTime: e.target.value })} />
        </Field>
        <Field label="Teaching remarks (optional)">
          <textarea rows="2" maxLength={500} value={form.teachingRemarks} onChange={(e) => setForm({ ...form, teachingRemarks: e.target.value })} />
        </Field>
        <div className="form-actions">
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : session.deliveryConfirmedAt ? 'Update delivery' : 'Confirm delivery'}</button>
        </div>
      </form>
    </Card>
  );
}

// Faculty raises a correction for an already submitted (locked) entry.
function FacultyCorrectionModal({ student, subjectId, date, allowed, onClose, onSaved }) {
  const [newStatus, setNewStatus] = useState(allowed.find((s) => s !== student.status) || 'Present');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const send = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await api.post('/api/faculty/corrections', { subjectId, attendanceDate: date, rollno: student.rollno, newStatus, reason, evidence });
      onSaved(`Correction request for ${student.rollno} sent to the HOD`);
    } catch (e) {
      setErr(apiMessage(e, 'Could not send the correction request'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Request attendance correction" onClose={onClose}>
      <form className="form-grid" onSubmit={send}>
        <Alert type="error" message={err} onClose={() => setErr('')} />
        <p>{student.rollno} · {student.name} · {fmtDate(date)} · currently <strong>{student.status}</strong></p>
        <Field label="Change to">
          <select value={newStatus} onChange={(e) => setNewStatus(e.target.value)}>
            {allowed.filter((s) => s !== student.status).map((s) => <option key={s}>{s}</option>)}
          </select>
        </Field>
        <Field label="Reason"><textarea rows="3" required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label="Evidence (optional)"><input maxLength={500} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="e.g. lab sign-in sheet row 12" /></Field>
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function FacultyAttendance() {
  const allocations = useFetch('/api/faculty/allocations');
  const [searchParams] = useSearchParams();
  const [date, setDate] = useState(searchParams.get('date') || localToday());
  const [target, setTarget] = useState(() => (searchParams.get('subject')
    ? { subjectId: searchParams.get('subject'), section: searchParams.get('section') || '', labGroup: searchParams.get('labGroup') || '', slotId: '' }
    : null));
  const classes = useFetch(`/api/attendance/occurrences?${qs({ from: date, to: date })}`, {
    events: ['timetable.updated', 'attendance.updated']
  });

  const rosterUrl = target && date ? `/api/attendance/students?${qs({ subjectId: target.subjectId, date, section: target.section, labGroup: target.labGroup, slotId: target.slotId })}` : '';
  const roster = useFetch(rosterUrl);
  const historyUrl = target ? `/api/attendance/sessions?${qs({ subjectId: target.subjectId, from: shiftDate(date, -30), to: date, limit: 60 })}` : '';
  const history = useFetch(historyUrl);

  const [marks, setMarks] = useState({});
  const [remarks, setRemarks] = useState({});
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const dirty = useRef(false);
  const busyRef = useRef(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [correcting, setCorrecting] = useState(null);

  const loadRoster = (data) => {
    setMarks(Object.fromEntries(data.students.map((s) => [s.rollno, s.status || ''])));
    setRemarks(Object.fromEntries(data.students.map((s) => [s.rollno, s.remark || ''])));
  };
  useEffect(() => { dirty.current = false; setConflict(false); setMarks({}); setRemarks({}); }, [rosterUrl]);
  useEffect(() => {
    if (!roster.data) return;
    if (dirty.current) { setConflict(true); return; }
    loadRoster(roster.data);
  }, [roster.data]);

  const students = roster.data?.students || [];
  const policy = roster.data?.statusPolicy || { allowed: ['Present', 'Absent'], requireCompleteRoster: true, allowDraft: true };
  const session = roster.data?.session || { status: 'Scheduled' };
  const locked = Boolean(roster.data?.locked);
  const submitted = ['Submitted', 'Finalized', 'Locked'].includes(session.status);
  const editable = !locked && session.status !== 'Cancelled' && (!submitted || session.status === 'Reopened');

  const counts = useMemo(() => {
    const c = { Present: 0, Absent: 0, Late: 0, Excused: 0, unmarked: 0 };
    students.forEach((s) => { const v = marks[s.rollno]; if (v) c[v] = (c[v] || 0) + 1; else c.unmarked += 1; });
    return c;
  }, [students, marks]);

  const visible = students.filter((s) => {
    const term = search.trim().toLowerCase();
    if (term && !`${s.rollno} ${s.name}`.toLowerCase().includes(term)) return false;
    if (filter === 'unmarked') return !marks[s.rollno];
    if (filter) return marks[s.rollno] === filter;
    return true;
  });

  if (allocations.loading && !allocations.data) return <Loading />;
  if (allocations.error) return <ErrorBox message={allocations.error} onRetry={allocations.reload} />;
  const allocationList = allocations.data?.allocations || [];
  const subjectName = (id) => allocationList.find((a) => a.subjectId === id)?.subjectName || id;
  const todays = (classes.data?.occurrences || []).slice().sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));

  const setMark = (rollno, status) => { dirty.current = true; setMarks((m) => ({ ...m, [rollno]: m[rollno] === status ? '' : status })); };
  const markAll = (status) => { dirty.current = true; setMarks(Object.fromEntries(students.map((s) => [s.rollno, status]))); };
  const clearAll = () => { dirty.current = true; setMarks(Object.fromEntries(students.map((s) => [s.rollno, '']))); };

  const save = async (action) => {
    if (busyRef.current || conflict || roster.denied) return;
    busyRef.current = true;
    setBusy(action);
    setMessage('');
    setErrorMessage('');
    try {
      const { data } = await api.post('/api/attendance', {
        subjectId: target.subjectId, attendanceDate: date, section: target.section, labGroup: target.labGroup,
        slotId: target.slotId || undefined, action, draft: action === 'draft',
        records: students.map((s) => ({ rollno: s.rollno, status: marks[s.rollno] || '', remark: remarks[s.rollno] || '' }))
      });
      setMessage(action === 'draft'
        ? `Draft saved (${data.unmarked || 0} student(s) still unmarked)`
        : `Submitted: ${data.present} attended of ${data.total} students`);
      dirty.current = false;
      setConfirming(false);
      roster.reload();
      history.reload();
      classes.reload();
    } catch (err) {
      const unmarked = err.response?.data?.unmarked;
      setErrorMessage(apiMessage(err, 'Could not save attendance') + (unmarked?.length ? ` (${unmarked.slice(0, 8).join(', ')}${unmarked.length > 8 ? '…' : ''})` : ''));
      setConfirming(false);
    } finally {
      busyRef.current = false;
      setBusy('');
    }
  };

  const openRegister = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('open');
    setErrorMessage('');
    try {
      await api.post('/api/attendance/sessions/open', { subjectId: target.subjectId, date, section: target.section, labGroup: target.labGroup, slotId: target.slotId || undefined });
      roster.reload();
      classes.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not open the register'));
    } finally {
      busyRef.current = false;
      setBusy('');
    }
  };

  const downloadRegister = async () => {
    try {
      await downloadFile(`/api/step047/reports/class_attendance_register/export?${qs({
        format: 'pdf', subjectId: target.subjectId, section: target.section, from: shiftDate(date, -30), to: date
      })}`, `attendance-register-${target.subjectId}-${date}.pdf`);
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not download the register'));
    }
  };

  const pickClass = (occ) => {
    setTarget({ subjectId: occ.subjectId, section: occ.section || '', labGroup: occ.labGroup || '', slotId: occ.slotId || '', occurrence: occ });
    setSearch('');
    setFilter('');
  };

  return (
    <>
      <PageHeader title="Attendance" subtitle="Mark attendance for your timetabled classes" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <Card className="form-card">
        <div className="form-grid two">
          <Field label="Class date">
            <input type="date" value={date} max={localToday()} onChange={(e) => { setDate(e.target.value); setTarget(null); }} />
          </Field>
          <Field label="Other subject (no timetable class)" hint="Use only for a class missing from the published timetable">
            <select value={target && !target.slotId ? target.subjectId : ''} onChange={(e) => {
              const a = allocationList.find((x) => x.subjectId === e.target.value);
              setTarget(a ? { subjectId: a.subjectId, section: a.section || '', labGroup: a.labGroup || '', slotId: '' } : null);
            }}>
              <option value="">Select subject</option>
              {allocationList.map((a) => (
                <option key={a._id} value={a.subjectId}>{a.subjectName} · {a.semesterId}{a.section ? ` · Sec ${a.section}` : ''}</option>
              ))}
            </select>
          </Field>
        </div>
      </Card>

      <Card>
        <div className="card-title"><h2>{date === localToday() ? "Today's classes" : `Classes on ${fmtDate(date)}`}</h2><span>{todays.length} class(es)</span></div>
        {classes.loading && !classes.data ? <Loading /> : classes.error ? <ErrorBox message={classes.error} onRetry={classes.reload} /> : !todays.length ? (
          <p className="muted">No published timetable classes for you on this date.</p>
        ) : (
          <div className="pt-cards">
            {todays.map((occ) => {
              const active = target?.slotId && target.slotId === occ.slotId && target.subjectId === occ.subjectId;
              return (
                <Card key={occ.occurrenceKey || `${occ.slotId}-${occ.startTime}`} className="pt-card" style={{ outline: active ? '2px solid var(--primary)' : 'none' }}>
                  <div className="pt-card-head">
                    <div>
                      <span className="pt-code">{occ.startTime}–{occ.endTime}</span>
                      <h3 style={{ marginTop: 8 }}>{subjectName(occ.subjectId)}</h3>
                    </div>
                    <Badge tone={TYPE_TONE[occ.occurrenceType] || 'neutral'}>{occ.occurrenceType || 'Scheduled'}</Badge>
                  </div>
                  <div className="muted-sm">
                    {occ.semesterId}{occ.section ? ` · Sec ${occ.section}` : ''}{occ.labGroup ? ` · Lab ${occ.labGroup}` : ''}{occ.room ? ` · Room ${occ.room}` : ''}
                  </div>
                  {occ.blocked ? (
                    <div className="pt-hint bad">{occ.message || occ.note || 'Attendance is not allowed for this class'}</div>
                  ) : (
                    <div className="form-actions">
                      <button type="button" className="btn small primary" onClick={() => pickClass(occ)}>{active ? 'Selected' : 'Take attendance'}</button>
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </Card>

      <CorrectionRequests onChanged={() => roster.reload()} />

      {target && roster.error && <ErrorBox message={roster.error} onRetry={roster.reload} />}
      {conflict && (
        <div role="alert" className="pt-hint warn">
          The register changed on the server. Your marks are preserved; saving is paused.
          <button type="button" className="btn ghost" onClick={() => { dirty.current = false; setConflict(false); loadRoster(roster.data); }}>
            Discard my marks and load latest
          </button>
        </div>
      )}

      {target && roster.data && !roster.denied && (
        <>
          <div className="stat-grid four">
            <StatCard label="Students" value={students.length} hint={`${subjectName(target.subjectId)}${target.section ? ` · Sec ${target.section}` : ''}`} />
            <StatCard label="Present / Late" value={`${counts.Present} / ${counts.Late}`} hint="Attended" tone="teal" />
            <StatCard label="Absent" value={counts.Absent} hint={counts.Excused ? `${counts.Excused} excused` : 'Not attended'} tone="amber" />
            <StatCard label="Unmarked" value={counts.unmarked} hint={policy.requireCompleteRoster ? 'All must be marked to submit' : 'Unmarked are not saved'} tone={counts.unmarked ? 'rose' : 'teal'} />
          </div>

          {locked && (
            <p className="pt-hint bad">
              This register is locked (more than {roster.data.lockDays} day(s) old). Changes now go through a correction request approved by the HOD.
            </p>
          )}

          <Card>
            <div className="card-title">
              <h2>Register <Badge tone={SESSION_TONE[session.status] || 'neutral'}>{session.status === 'Scheduled' ? 'Not opened' : session.status}</Badge></h2>
              <span className="row-actions">
                {session.status === 'Scheduled' && target.slotId && !locked && (
                  <button type="button" className="btn small ghost" disabled={Boolean(busy)} onClick={openRegister}>{busy === 'open' ? 'Opening…' : 'Open register'}</button>
                )}
                <button type="button" className="btn small ghost" onClick={downloadRegister}>Download register (PDF)</button>
              </span>
            </div>
            <div className="pt-toolbar">
              <label className="field"><span>Search</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Roll no or name" /></label>
              <label className="field">
                <span>Show</span>
                <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">All students</option>
                  <option value="unmarked">Unmarked</option>
                  {policy.allowed.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              {editable && (
                <div className="row-actions" style={{ alignSelf: 'end' }}>
                  <button type="button" className="btn small ghost" onClick={() => markAll('Present')}>Mark all present</button>
                  <button type="button" className="btn small ghost" onClick={() => markAll('Absent')}>Mark all absent</button>
                  <button type="button" className="btn small ghost" onClick={clearAll}>Clear</button>
                </div>
              )}
            </div>
            {roster.loading && !roster.data ? <Loading /> : students.length ? (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Roll no</th><th>Name</th><th>Status</th><th>Faculty note (not shown to students)</th><th /></tr></thead>
                  <tbody>
                    {visible.map((student) => (
                      <tr key={student.rollno}>
                        <td>{student.rollno}</td>
                        <td>{student.name}</td>
                        <td>
                          {editable ? (
                            <div className="row-actions" role="radiogroup" aria-label={`Status for ${student.rollno}`}>
                              {policy.allowed.map((status) => (
                                <button key={status} type="button" role="radio" aria-checked={marks[student.rollno] === status}
                                  className={`btn small ${marks[student.rollno] === status ? 'primary' : 'ghost'}`}
                                  onClick={() => setMark(student.rollno, status)}>{status}</button>
                              ))}
                            </div>
                          ) : marks[student.rollno] ? <Badge tone={STATUS_TONE[marks[student.rollno]]}>{marks[student.rollno]}</Badge> : <span className="muted">—</span>}
                        </td>
                        <td>
                          {editable ? (
                            <input value={remarks[student.rollno] || ''} maxLength={300} placeholder="Optional"
                              onChange={(e) => { dirty.current = true; setRemarks((r) => ({ ...r, [student.rollno]: e.target.value })); }} />
                          ) : (remarks[student.rollno] || '')}
                        </td>
                        <td>
                          {!editable && marks[student.rollno] && (
                            <button type="button" className="btn small ghost" onClick={() => setCorrecting(student)}>Correct</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!visible.length && <p className="muted">No students match this filter.</p>}
              </div>
            ) : <p className="muted">No eligible students for this class.</p>}
          </Card>

          {editable && students.length > 0 && (
            <div className="form-actions">
              {policy.allowDraft && (
                <button type="button" className="btn ghost" disabled={Boolean(busy) || conflict} onClick={() => save('draft')}>
                  {busy === 'draft' ? 'Saving…' : session.status === 'Draft' ? 'Update draft' : 'Save draft'}
                </button>
              )}
              <button type="button" className="btn primary" disabled={Boolean(busy) || conflict || (policy.requireCompleteRoster && counts.unmarked > 0)}
                onClick={() => setConfirming(true)}>
                Submit attendance
              </button>
            </div>
          )}

          {submitted && session._id && <DeliveryForm key={session._id} session={session} onSaved={() => roster.reload()} />}
        </>
      )}

      {target && (
        <Card>
          <div className="card-title"><h2>Recent registers</h2><span>{subjectName(target.subjectId)} · last 30 days</span></div>
          {history.loading && !history.data ? <Loading /> : (
            <DataTable
              rows={history.data?.sessions || []}
              empty="No registers in the last 30 days"
              columns={[
                { key: 'date', label: 'Date', render: (s) => fmtDate(s.attendanceDate) },
                { key: 'section', label: 'Section', render: (s) => `${s.section || '—'}${s.labGroup ? ` / ${s.labGroup}` : ''}` },
                { key: 'status', label: 'Status', render: (s) => <Badge tone={SESSION_TONE[s.status] || 'neutral'}>{s.status}</Badge> },
                { key: 'counts', label: 'Present / Absent', render: (s) => `${s.presentCount ?? 0} / ${s.absentCount ?? 0}${s.lateCount ? ` · ${s.lateCount} late` : ''}${s.excusedCount ? ` · ${s.excusedCount} excused` : ''}` },
                { key: 'delivery', label: 'Delivery', render: (s) => s.deliveryConfirmed ? <Badge tone="success">Confirmed</Badge> : ['Submitted', 'Finalized', 'Locked'].includes(s.status) ? <Badge tone="warning">Unconfirmed</Badge> : '—' },
                { key: 'topic', label: 'Topic', render: (s) => s.topicCovered || '—' },
                { key: 'open', label: '', render: (s) => <button type="button" className="btn small ghost" onClick={() => setDate(new Date(s.attendanceDate).toISOString().slice(0, 10))}>View</button> }
              ]}
            />
          )}
        </Card>
      )}

      {confirming && (
        <Modal title="Submit attendance?" onClose={() => setConfirming(false)}>
          <p>
            {subjectName(target.subjectId)} · {fmtDate(date)}{target.section ? ` · Sec ${target.section}` : ''}
          </p>
          <div className="review-summary">
            <div><span>Present</span><strong>{counts.Present}</strong></div>
            {policy.allowed.includes('Late') && <div><span>Late</span><strong>{counts.Late}</strong></div>}
            <div><span>Absent</span><strong>{counts.Absent}</strong></div>
            {policy.allowed.includes('Excused') && <div><span>Excused</span><strong>{counts.Excused}</strong></div>}
            {counts.unmarked > 0 && <div><span>Unmarked (not saved)</span><strong>{counts.unmarked}</strong></div>}
          </div>
          <p className="muted-sm">After submission, changes need a correction request once the register locks.</p>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setConfirming(false)}>Back</button>
            <button type="button" className="btn primary" disabled={Boolean(busy)} onClick={() => save('submit')}>{busy === 'submit' ? 'Submitting…' : 'Submit'}</button>
          </div>
        </Modal>
      )}

      {correcting && (
        <FacultyCorrectionModal
          student={{ ...correcting, status: marks[correcting.rollno] }}
          subjectId={target.subjectId}
          date={date}
          allowed={policy.allowed}
          onClose={() => setCorrecting(null)}
          onSaved={(text) => { setCorrecting(null); setMessage(text); }}
        />
      )}
    </>
  );
}

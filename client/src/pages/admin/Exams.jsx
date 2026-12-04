import { useEffect, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';
import { fmtDate, naturalSort, rupees, toInputDate } from '../../utils/format';
import '../../styles/portal.css';

export default function Exams() {
  const [tab, setTab] = useState('datesheet');
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const [courseId, setCourseId] = useState('');
  const [semesterId, setSemesterId] = useState('');

  if (courses.loading || semesters.loading) return <Loading />;
  const courseList = courses.data || [];
  const activeCourse = courseId || courseList[0]?.courseId || '';
  const sems = (semesters.data || []).filter((s) => s.courseId === activeCourse).sort(naturalSort);
  const activeSem = sems.some((s) => s.semesterId === semesterId) ? semesterId : sems[0]?.semesterId || '';

  return (
    <>
      <PageHeader title="Exams & admit cards" subtitle="Date sheet, admit card rules and student eligibility" />
      <div className="tabs">
        <button className={tab === 'datesheet' ? 'active' : ''} onClick={() => setTab('datesheet')}>Date sheet</button>
        <button className={tab === 'admit' ? 'active' : ''} onClick={() => setTab('admit')}>Admit card</button>
      </div>

      <Card style={{ marginBottom: 16 }}>
        <div className="pt-toolbar" style={{ marginBottom: 10 }}>
          <Field label="Course">
            <select value={activeCourse} onChange={(e) => { setCourseId(e.target.value); setSemesterId(''); }}>
              {courseList.map((c) => <option key={c._id} value={c.courseId}>{c.courseId} — {c.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="pt-chips" style={{ marginBottom: 0 }}>
          {sems.map((s) => (
            <button key={s._id} className={`pt-chip ${activeSem === s.semesterId ? 'active' : ''}`} onClick={() => setSemesterId(s.semesterId)}>{s.name}</button>
          ))}
          {!sems.length && <span className="muted-sm">This course has no semesters.</span>}
        </div>
      </Card>

      {activeSem && (tab === 'datesheet'
        ? <DateSheet key={activeSem} semesterId={activeSem} />
        : <Admit key={activeSem} semesterId={activeSem} courseId={activeCourse} />)}
    </>
  );
}

/* ---------------- Date sheet ---------------- */

function DateSheet({ semesterId }) {
  const exams = useFetch(`/api/exams?semesterId=${encodeURIComponent(semesterId)}`);
  const subjects = useFetch('/api/subjects');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (exams.loading || subjects.loading) return <Loading />;
  if (exams.error) return <ErrorBox message={exams.error} onRetry={exams.reload} />;

  const semSubjects = (subjects.data || []).filter((s) => s.semesterId === semesterId);
  const scheduled = new Set((exams.data || []).map((e) => e.subjectId));
  const unscheduled = semSubjects.filter((s) => !scheduled.has(s.subjectId));

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const subject = semSubjects.find((s) => s.subjectId === editing.subjectId);
      const payload = { ...editing, subjectName: subject?.name || editing.subjectName };
      if (editing._id) await api.put(`/api/exams/${editing._id}`, payload);
      else await api.post('/api/exams', payload);
      setEditing(null);
      exams.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not save exam'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      await api.delete(`/api/exams/${deleting._id}`);
      setDeleting(null);
      exams.reload();
    } catch (err) {
      setDeleting(null);
      setError(apiMessage(err, 'Could not delete exam'));
    }
  };

  return (
    <>
      <Alert type="error" message={error} onClose={() => setError('')} />
      {unscheduled.length > 0 && (
        <div className="pt-hint warn" style={{ marginBottom: 14 }}>
          Not scheduled yet: {unscheduled.map((s) => s.name).join(', ')}
        </div>
      )}
      <Card>
        <div className="card-title">
          <h2>Date sheet</h2>
          <button className="btn primary small" onClick={() => { setError(''); setEditing({ subjectId: unscheduled[0]?.subjectId || '', date: '', time: '10:00 AM - 1:00 PM', room: '' }); }}>+ Add paper</button>
        </div>
        <DataTable
          rows={exams.data}
          empty="No papers scheduled for this semester"
          columns={[
            { key: 'date', label: 'Date', render: (r) => fmtDate(r.date, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) },
            { key: 'time', label: 'Time', render: (r) => r.time || '—' },
            { key: 'subjectId', label: 'Code', render: (r) => <span className="pt-code">{r.subjectId}</span> },
            { key: 'subjectName', label: 'Subject' },
            { key: 'room', label: 'Room', render: (r) => r.room || '—' },
            {
              key: 'a', label: '', render: (r) => (
                <div className="row-actions">
                  <button className="btn small ghost" onClick={() => { setError(''); setEditing({ ...r, date: toInputDate(r.date) }); }}>Edit</button>
                  <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
                </div>
              )
            }
          ]}
        />
      </Card>

      {editing && (
        <Modal title={editing._id ? 'Edit paper' : 'Add paper'} onClose={() => setEditing(null)}>
          <form onSubmit={save} className="form-grid">
            <div className="field full">
              <span>Subject</span>
              <select required value={editing.subjectId} onChange={(e) => setEditing({ ...editing, subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {semSubjects.map((s) => <option key={s._id} value={s.subjectId}>{s.name} ({s.subjectId}){scheduled.has(s.subjectId) && s.subjectId !== editing.subjectId ? ' — scheduled' : ''}</option>)}
              </select>
            </div>
            <Field label="Date"><input type="date" required value={editing.date} onChange={(e) => setEditing({ ...editing, date: e.target.value })} /></Field>
            <Field label="Time"><input value={editing.time || ''} onChange={(e) => setEditing({ ...editing, time: e.target.value })} /></Field>
            <Field label="Room / hall"><input value={editing.room || ''} onChange={(e) => setEditing({ ...editing, room: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && <ConfirmDialog message={`Remove ${deleting.subjectName || deleting.subjectId} from the date sheet?`} onConfirm={remove} onCancel={() => setDeleting(null)} />}
    </>
  );
}

/* ---------------- Admit card rules + eligibility ---------------- */

function Admit({ semesterId, courseId }) {
  const settings = useFetch('/api/admit/settings');
  const list = useFetch(`/api/admit/eligibility?semesterId=${encodeURIComponent(semesterId)}`);
  const [form, setForm] = useState(null);
  const [filter, setFilter] = useState('all');
  const [override, setOverride] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (settings.data) setForm({ ...settings.data, admitReleaseDate: toInputDate(settings.data.admitReleaseDate) });
  }, [settings.data]);

  if (settings.loading || list.loading || !form) return <Loading />;
  if (list.error) return <ErrorBox message={list.error} onRetry={list.reload} />;

  const rows = (list.data.rows || []).filter((r) => (filter === 'blocked' ? !r.eligible : filter === 'eligible' ? r.eligible : true));
  const s = list.data.summary;

  const saveSettings = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.put('/api/admit/settings', { ...form, minAttendance: Number(form.minAttendance), attendanceLockDays: Number(form.attendanceLockDays ?? 3) });
      setMessage('Admit card rules saved');
      settings.reload();
      list.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not save rules'));
    } finally {
      setBusy(false);
    }
  };

  const allow = async (event) => {
    event.preventDefault();
    try {
      await api.post('/api/admit/override', override);
      setOverride(null);
      setMessage('Student allowed');
      list.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not allow student'));
    }
  };

  const revoke = async (rollno) => {
    try {
      await api.delete(`/api/admit/override/${encodeURIComponent(rollno)}`);
      list.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not remove override'));
    }
  };

  return (
    <>
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <div className="pt-two">
        <div>
          <div className="stat-grid three">
            <StatCard label="Eligible" value={`${s.eligible}/${s.total}`} hint={s.overridden ? `${s.overridden} allowed manually` : 'Can download'} tone="teal" />
            <StatCard label="On hold" value={s.blocked} hint="Fees / attendance" tone="rose" />
            <StatCard label="Course" value={courseId} hint={semesterId} tone="primary" />
          </div>
          <Card>
            <div className="card-title">
              <h2>Eligibility</h2>
              <div className="row-actions">
                {['all', 'blocked', 'eligible'].map((f) => (
                  <button key={f} className={`pt-chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)}</button>
                ))}
              </div>
            </div>
            <DataTable
              rows={rows}
              empty="No students"
              columns={[
                { key: 'rollno', label: 'Roll no', render: (r) => <span className="pt-code">{r.rollno}</span> },
                { key: 'name', label: 'Student' },
                { key: 'attendance', label: 'Attendance', render: (r) => (r.attendance === null ? '—' : `${r.attendance}%`) },
                { key: 'fee', label: 'Fee due', render: (r) => (r.feeBalance ? <span className="text-danger">{rupees(r.feeBalance)}</span> : r.feeBalance === null ? '—' : 'Nil') },
                {
                  key: 'status', label: 'Status', render: (r) => (
                    <>
                      <span className={`badge ${r.eligible ? 'success' : 'danger'}`}>{r.eligible ? (r.override ? 'Allowed' : 'Eligible') : 'On hold'}</span>
                      {r.reasons.length > 0 && <div className="muted-sm" style={{ marginTop: 4, maxWidth: 320 }}>{r.reasons.join('; ')}</div>}
                      {r.override && <div className="muted-sm" style={{ marginTop: 4 }}>Override: {r.override.reason}</div>}
                    </>
                  )
                },
                {
                  key: 'a', label: '', render: (r) => (r.override
                    ? <button className="btn small danger-ghost" onClick={() => revoke(r.rollno)}>Revoke</button>
                    : !r.eligible && <button className="btn small ghost" onClick={() => setOverride({ rollno: r.rollno, name: r.name, reason: '' })}>Allow</button>)
                }
              ]}
            />
          </Card>
        </div>

        <Card>
          <div className="card-title"><h2>Admit card rules</h2><span>All courses</span></div>
          <form onSubmit={saveSettings}>
            <Field label="Exam title"><input value={form.examTitle} onChange={(e) => setForm({ ...form, examTitle: e.target.value })} /></Field>
            <Field label="Institution name (printed on cards)"><input value={form.institutionName} onChange={(e) => setForm({ ...form, institutionName: e.target.value })} /></Field>
            <Field label="Release date" hint="Leave empty to release now">
              <input type="date" value={form.admitReleaseDate} onChange={(e) => setForm({ ...form, admitReleaseDate: e.target.value })} />
            </Field>
            <Field label="Minimum attendance %" hint="Also used on the student attendance page">
              <input type="number" min="0" max="100" value={form.minAttendance} onChange={(e) => setForm({ ...form, minAttendance: e.target.value })} />
            </Field>
            <Field label="Register locks after (days)" hint="After this, attendance changes need a correction approved by the HOD">
              <input type="number" min="0" max="60" value={form.attendanceLockDays ?? 3} onChange={(e) => setForm({ ...form, attendanceLockDays: e.target.value })} />
            </Field>
            <label className="field" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="checkbox" checked={form.odCountsAsPresent !== false} onChange={(e) => setForm({ ...form, odCountsAsPresent: e.target.checked })} />
              <span>Approved OD counts as present</span>
            </label>
            <label className="field" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="checkbox" checked={Boolean(form.leaveExcludedFromAttendance)} onChange={(e) => setForm({ ...form, leaveExcludedFromAttendance: e.target.checked })} />
              <span>Approved leave days are not counted (neither present nor absent)</span>
            </label>
            <label className="field" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="checkbox" checked={form.admitRequireAttendance} onChange={(e) => setForm({ ...form, admitRequireAttendance: e.target.checked })} />
              <span>Block if attendance is short in any subject</span>
            </label>
            <label className="field" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="checkbox" checked={form.admitRequireFees} onChange={(e) => setForm({ ...form, admitRequireFees: e.target.checked })} />
              <span>Block if any fee is pending</span>
            </label>
            <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Save rules'}</button>
          </form>
          <p className="muted-sm" style={{ marginTop: 10 }}>Current release: {form.admitReleaseDate ? fmtDate(form.admitReleaseDate) : 'released'}</p>
        </Card>
      </div>

      {override && (
        <Modal title={`Allow ${override.name}`} onClose={() => setOverride(null)}>
          <form onSubmit={allow}>
            <p className="muted-sm" style={{ marginBottom: 12 }}>The student will be able to download the admit card even though a rule blocks it.</p>
            <Field label="Reason (kept on record)">
              <textarea rows="3" required value={override.reason} onChange={(e) => setOverride({ ...override, reason: e.target.value })} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setOverride(null)}>Cancel</button>
              <button className="btn primary">Allow</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

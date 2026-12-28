import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';
import '../../styles/portal.css';

const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const enc = (value) => encodeURIComponent(String(value ?? ''));
const contextOf = (a) => `subject=${enc(a.subjectId)}&section=${enc(a.section)}&labGroup=${enc(a.labGroup)}`
  + `&batch=${enc(a.batch)}&allocation=${enc(a._id)}`;

export default function FacultySubjects() {
  const { data, loading, error, reload } = useFetch('/api/faculty/allocations', {
    events: ['allocation.created', 'allocation.approved', 'allocation.revoked', 'allocation.updated',
      'sharedRequest.approved', 'timetable.published'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const corrections = useFetch('/api/faculty/corrections', {
    events: ['attendance.corrected', 'notification.created']
  });
  const [form, setForm] = useState({ rollno: '', subjectId: '', attendanceDate: '', oldStatus: 'Absent', newStatus: 'Present', reason: '' });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading || corrections.loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const today = DAYS[new Date().getDay()];
  const slots = (data?.slots || []).filter((s) => s.day === today);
  const allocations = data?.allocations || [];
  const summary = data?.summary || {};

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/faculty/corrections', form);
      setForm({ ...form, rollno: '', reason: '' });
      setMessage('Correction request sent to HOD');
      corrections.reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not send request')); }
    finally { setBusy(false); }
  };

  const stats = [
    ['Assigned subjects', summary.totalAssignedSubjects ?? allocations.length],
    ['Assigned sections', summary.totalAssignedSections ?? 0],
    ['Eligible students', summary.totalEligibleStudents ?? 0],
    ['Weekly allocated hours', summary.weeklyAllocatedTeachingHours ?? 0],
    ["Today's classes", summary.todayClasses ?? slots.length],
    ['Active allocations', summary.activeAllocations ?? allocations.length]
  ];

  return (
    <>
      <PageHeader title="My teaching allocations" subtitle="Your approved teaching responsibilities and their academic scope" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <div className="grid-2">
        {stats.map(([label, value]) => (
          <Card key={label} className="stat-card">
            <div className="stat-label">{label}</div>
            <strong>{value}</strong>
          </Card>
        ))}
      </div>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Today's classes</h2><span>{today.toLowerCase()}</span></div>
        {slots.length ? slots.map((slot) => {
          // Match the allocation of this exact class (subject + section + lab
          // group); a subject taught to several sections must not open the
          // first section's register. Fall back to the slot's own placement.
          const sameSubject = allocations.filter((a) => a.subjectId === slot.subjectId);
          const allocation = sameSubject.find((a) => (!slot.section || a.section === slot.section)
            && (!slot.labGroup || a.labGroup === slot.labGroup))
            || (sameSubject.length === 1 && !slot.section ? sameSubject[0] : null);
          return (
            <div key={slot._id} className="faculty-row">
              <div>
                <strong>{slot.subjectName || slot.subjectId}</strong>
                <small>{slot.time} · Room {slot.roomno || '—'} · Semester {slot.semesterId}{(allocation?.section || slot.section) ? ` · Section ${allocation?.section || slot.section}` : ''}</small>
              </div>
              <a className="btn small primary" href={`/faculty/attendance?${contextOf(allocation || slot)}`}>Open register</a>
            </div>
          );
        }) : <p className="muted">No classes scheduled for today.</p>}
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title">
          <h2>Teaching allocations</h2>
          <span>{allocations.length} approved · {(data?.requests || []).length} other</span>
        </div>
        <DataTable
          columns={[
            { key: 'subjectCode', label: 'Subject code', render: (r) => r.subjectCode || r.subjectId },
            { key: 'subjectName', label: 'Subject', render: (r) => (
              <><strong>{r.subjectName || r.subjectId}</strong><small className="muted-sm">{r.teachingType || r.teachingComponent || 'Theory'} · {r.credits ?? '—'} credits</small></>
            ) },
            { key: 'departmentName', label: 'Programme / Dept', render: (r) => r.departmentName || r.courseId || '—' },
            { key: 'academicSession', label: 'Session', render: (r) => r.academicSession || r.batch || '—' },
            { key: 'batch', label: 'Batch', render: (r) => r.batch || '—' },
            { key: 'semesterId', label: 'Semester' },
            { key: 'section', label: 'Section', render: (r) => r.section || '—' },
            { key: 'labGroup', label: 'Lab group', render: (r) => r.labGroup || '—' },
            { key: 'weeklyHours', label: 'Weekly hrs', render: (r) => r.weeklyHours || 0 },
            { key: 'eligibleStudents', label: 'Eligible students' },
            { key: 'effective', label: 'Effective period', render: (r) => `${r.startDate ? new Date(r.startDate).toLocaleDateString() : '—'} → ${r.endDate ? new Date(r.endDate).toLocaleDateString() : 'open'}` },
            { key: 'status', label: 'Status', render: (r) => (
              <Badge tone={r.effectiveNow ? 'success' : 'warning'}>{r.effectiveNow ? `${r.status} · active` : r.status}</Badge>
            ) },
            { key: 'timetable', label: 'Timetable', render: (r) => (
              r.timetablePublished
                ? <Badge tone="success">Published</Badge>
                : <span className="muted-sm">Teaching allocation approved. Timetable not published yet.</span>
            ) },
            { key: 'actions', label: 'Quick actions', render: (r) => {
              const ctx = contextOf(r);
              return (
                <div className="row-actions">
                  <a className="btn small" href={`/faculty/attendance?${ctx}`}>View students / Attendance</a>
                  <a className="btn small" href={`/faculty/assignments?${ctx}`}>Assignment</a>
                  <a className="btn small" href={`/faculty/materials?${ctx}`}>Study material</a>
                  <a className="btn small" href={`/faculty/marks?${ctx}`}>Internal marks</a>
                  <a className="btn small" href={`/faculty/timetable?subject=${enc(r.subjectId)}`}>Timetable</a>
                </div>
              );
            } }
          ]}
          rows={allocations}
          empty="No approved teaching allocations yet"
        />
      </Card>

      {(data?.requests || []).length > 0 && (
        <Card style={{ marginTop: 16 }}>
          <div className="card-title"><h2>Allocation requests and history</h2></div>
          <DataTable
            columns={[
              { key: 'subjectId', label: 'Subject' },
              { key: 'semesterId', label: 'Semester' },
              { key: 'section', label: 'Section' },
              { key: 'status', label: 'Status', render: (r) => <Badge tone="warning">{r.status}</Badge> },
              { key: 'remark', label: 'Remark', render: (r) => r.remark || '—' }
            ]}
            rows={data.requests}
            empty="No other allocation records"
          />
        </Card>
      )}

      <div className="grid-2" style={{ marginTop: 16 }}>
        <Card className="form-card">
          <div className="card-title"><h2>Request attendance correction</h2></div>
          <form onSubmit={submit} className="form-grid">
            <Field label="Subject">
              <select required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {allocations.map((a) => <option key={a._id} value={a.subjectId}>{a.subjectName || a.subjectId}</option>)}
              </select>
            </Field>
            <Field label="Roll number"><input required value={form.rollno} onChange={(e) => setForm({ ...form, rollno: e.target.value })} /></Field>
            <Field label="Date"><input type="date" required value={form.attendanceDate} onChange={(e) => setForm({ ...form, attendanceDate: e.target.value })} /></Field>
            <Field label="From"><select value={form.oldStatus} onChange={(e) => setForm({ ...form, oldStatus: e.target.value })}><option>Absent</option><option>Present</option></select></Field>
            <Field label="To"><select value={form.newStatus} onChange={(e) => setForm({ ...form, newStatus: e.target.value })}><option>Present</option><option>Absent</option></select></Field>
            <Field label="Reason"><textarea rows="3" required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
            <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button></div>
          </form>
        </Card>
        <Card>
          <div className="card-title"><h2>My correction requests</h2></div>
          <DataTable
            columns={[
              { key: 'rollno', label: 'Roll no' },
              { key: 'subjectId', label: 'Subject' },
              { key: 'change', label: 'Change', render: (r) => `${r.oldStatus} → ${r.newStatus}` },
              { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : r.status === 'Rejected' ? 'warning' : 'primary'}>{r.status}</Badge> },
              { key: 'reason', label: 'Reason' }
            ]}
            rows={corrections.data}
            empty="No correction requests"
          />
        </Card>
      </div>
    </>
  );
}

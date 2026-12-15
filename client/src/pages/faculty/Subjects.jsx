import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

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

  return (
    <>
      <PageHeader title="My subjects" subtitle="Your approved teaching allocations and today's classes" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <Card>
        <div className="card-title"><h2>Today's classes</h2><span>{today.toLowerCase()}</span></div>
        {slots.length ? slots.map((slot) => {
          const allocation = allocations.find((a) => a.subjectId === slot.subjectId);
          return (
            <div key={slot._id} className="faculty-row">
              <div>
                <strong>{slot.subjectName || slot.subjectId}</strong>
                <small>{slot.time} · Room {slot.roomno || '—'} · Semester {slot.semesterId}{allocation?.section ? ` · Section ${allocation.section}` : ''}</small>
              </div>
              <a className="btn small primary" href={`/faculty/attendance?subject=${slot.subjectId}`}>Open register</a>
            </div>
          );
        }) : <p className="muted">No classes scheduled for today.</p>}
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Allocated subjects</h2></div>
        <DataTable
          columns={[
            { key: 'subjectName', label: 'Subject' },
            { key: 'semesterId', label: 'Semester' },
            { key: 'batch', label: 'Batch', render: (r) => r.batch || '—' },
            { key: 'section', label: 'Section', render: (r) => r.section || '—' },
            { key: 'labGroup', label: 'Lab group', render: (r) => r.labGroup || '—' },
            { key: 'startDate', label: 'Start date', render: (r) => r.startDate ? new Date(r.startDate).toLocaleDateString() : '—' },
            { key: 'status', label: 'Status', render: () => <Badge tone="success">Approved</Badge> }
          ]}
          rows={allocations}
          empty="No approved allocations yet"
        />
      </Card>

      <div className="grid-2" style={{ marginTop: 16 }}>
        <Card className="form-card">
          <div className="card-title"><h2>Request attendance correction</h2></div>
          <form onSubmit={submit} className="form-grid">
            <Field label="Subject">
              <select required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {allocations.map((a) => <option key={a._id} value={a.subjectId}>{a.subjectName}</option>)}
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

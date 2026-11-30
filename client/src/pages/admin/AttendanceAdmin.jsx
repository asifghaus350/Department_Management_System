import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';

export default function AttendanceAdmin() {
  const [filters, setFilters] = useState({ subjectId: '', rollno: '', status: '', from: '', to: '' });
  const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v))).toString();
  const { data, loading, error, reload } = useFetch(`/api/attendance/all${query ? `?${query}` : ''}`);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.put(`/api/attendance/${editing._id}`, editing);
      setEditing(null);
      setMessage('Attendance corrected');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not update attendance')); }
    finally { setBusy(false); }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/attendance/${deleting._id}`);
      setDeleting(null);
      setMessage('Attendance record removed');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not delete attendance')); }
  };

  const columns = [
    { key: 'attendanceDate', label: 'Date', render: (r) => new Date(r.attendanceDate).toLocaleDateString() },
    { key: 'rollno', label: 'Roll no' },
    { key: 'subjectId', label: 'Subject' },
    { key: 'semesterId', label: 'Semester' },
    { key: 'facultyId', label: 'Marked by' },
    { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Present' ? 'success' : 'warning'}`}>{r.status}</span> },
    { key: 'actions', label: 'Actions', render: (r) => (
      <div className="row-actions">
        <button className="btn small ghost" onClick={() => setEditing({ ...r, attendanceDate: String(r.attendanceDate).slice(0, 10) })}>Edit</button>
        <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
      </div>
    ) }
  ];

  return (
    <>
      <PageHeader title="Attendance control" subtitle="Admin can correct attendance marked by faculty" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card className="form-card">
        <form onSubmit={(e) => e.preventDefault()}>
          <div className="form-grid two">
            <Field label="Subject ID"><input value={filters.subjectId} onChange={(e) => setFilters({ ...filters, subjectId: e.target.value })} placeholder="BTCS111EST" /></Field>
            <Field label="Roll number"><input value={filters.rollno} onChange={(e) => setFilters({ ...filters, rollno: e.target.value })} /></Field>
            <Field label="Status">
              <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
                <option value="">All</option><option>Present</option><option>Absent</option>
              </select>
            </Field>
            <Field label="From date"><input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></Field>
            <Field label="To date"><input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></Field>
          </div>
        </form>
      </Card>
      <Card>
        <div className="card-title"><h2>Records</h2><span>{data?.length || 0} shown</span></div>
        <DataTable columns={columns} rows={data} empty="No attendance records match" />
      </Card>

      {editing && (
        <Modal title="Correct attendance" onClose={() => setEditing(null)}>
          <form onSubmit={save} className="form-grid">
            <Field label="Status">
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option>Present</option><option>Absent</option>
              </select>
            </Field>
            <Field label="Date"><input type="date" value={editing.attendanceDate || ''} onChange={(e) => setEditing({ ...editing, attendanceDate: e.target.value })} /></Field>
            <Field label="Subject ID"><input value={editing.subjectId || ''} onChange={(e) => setEditing({ ...editing, subjectId: e.target.value })} /></Field>
            <Field label="Roll number"><input value={editing.rollno || ''} onChange={(e) => setEditing({ ...editing, rollno: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save correction'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog message="Delete this attendance record?" onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}

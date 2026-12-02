import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

export default function DeanBookings() {
  const [filters, setFilters] = useState({ departmentId: '', labName: '', day: '', facultyId: '', date: '', status: '' });
  const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v))).toString();
  const { data, loading, error, reload } = useFetch(`/api/dean/bookings${query ? `?${query}` : ''}`);
  const [deciding, setDeciding] = useState(null);
  const [form, setForm] = useState({ status: 'Approved', comment: '', alternatives: '' });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(null);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const decide = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      const alternatives = form.alternatives.split('\n').map((line) => {
        const [day, startTime, endTime, labName] = line.split('|').map((s) => s?.trim());
        return day ? { day, startTime, endTime, labName: labName || deciding.labName } : null;
      }).filter(Boolean);
      await api.put(`/api/dean/bookings/${deciding._id}/decision`, { status: form.status, comment: form.comment, alternatives });
      setDeciding(null);
      setMessage(`Booking ${form.status.toLowerCase()}`);
      reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not decide booking'));
      setConflict(err.response?.data || null);
    } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Shared labs & rooms" subtitle="Combined school timetable and conflict resolution" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <div className="filter-bar">
        <input value={filters.departmentId} onChange={(e) => setFilters({ ...filters, departmentId: e.target.value })} placeholder="Department" />
        <input value={filters.labName} onChange={(e) => setFilters({ ...filters, labName: e.target.value })} placeholder="Lab name" />
        <input value={filters.day} onChange={(e) => setFilters({ ...filters, day: e.target.value })} placeholder="MONDAY" />
        <input value={filters.facultyId} onChange={(e) => setFilters({ ...filters, facultyId: e.target.value })} placeholder="Faculty ID" />
        <input type="date" value={filters.date} onChange={(e) => setFilters({ ...filters, date: e.target.value })} />
        <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
          <option value="">All statuses</option><option>Pending</option><option>Approved</option><option>Rejected</option>
        </select>
      </div>
      <Card>
        <DataTable
          columns={[
            { key: 'departmentId', label: 'Department' },
            { key: 'labName', label: 'Lab' },
            { key: 'day', label: 'Day' },
            { key: 'time', label: 'Time', render: (r) => `${r.startTime} – ${r.endTime}` },
            { key: 'subjectId', label: 'Subject', render: (r) => r.subjectId || '—' },
            { key: 'facultyId', label: 'Faculty', render: (r) => r.facultyId || '—' },
            { key: 'date', label: 'Date', render: (r) => r.date ? new Date(r.date).toLocaleDateString() : '—' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : r.status === 'Rejected' ? 'warning' : 'primary'}>{r.status}</Badge> },
            { key: 'actions', label: 'Actions', render: (r) => r.status === 'Pending' ? (
              <button className="btn small primary" onClick={() => { setDeciding(r); setConflict(null); setForm({ status: 'Approved', comment: '', alternatives: '' }); }}>Review</button>
            ) : '—' }
          ]}
          rows={data}
          empty="No lab bookings"
        />
      </Card>

      {deciding && (
        <Modal title={`Booking · ${deciding.labName}`} onClose={() => setDeciding(null)}>
          <div className="pt-hint info">{deciding.departmentId} · {deciding.day} {deciding.startTime} – {deciding.endTime}</div>
          {conflict && (
            <div className="pt-hint bad">
              Occupied by {conflict.occupied?.departmentId || 'another booking'} at {conflict.occupied?.startTime} – {conflict.occupied?.endTime}.
              {(conflict.alternatives || []).map((a, i) => <div key={i}>Alternative: {a.day} {a.startTime} – {a.endTime} · {a.labName}</div>)}
            </div>
          )}
          <form onSubmit={decide} className="form-grid">
            <Field label="Decision">
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="Approved">Approve (availability rechecked)</option>
                <option value="Rejected">Reject</option>
              </select>
            </Field>
            <Field label="Alternative slots (one per line: day|start|end|lab)" hint="Shown to affected HODs if the slot is occupied">
              <textarea rows="3" value={form.alternatives} onChange={(e) => setForm({ ...form, alternatives: e.target.value })} placeholder="MONDAY|02:00 PM|03:00 PM|Lab A" />
            </Field>
            <Field label="Comment"><textarea rows="2" value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setDeciding(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save decision'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

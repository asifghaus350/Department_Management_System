import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';

const EMPTY = { roomNo: '', hostelName: 'Boys Hostel', capacity: 2, feePerMonth: 0, status: 'Available' };

export default function AdminHostel() {
  const [tab, setTab] = useState('rooms');
  const rooms = useFetch('/api/hostel/rooms');
  const allocations = useFetch('/api/hostel/allocations');
  const complaints = useFetch('/api/hostel/complaints');
  const stats = useFetch('/api/hostel/stats');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [allocForm, setAllocForm] = useState({ rollno: '', roomNo: '', bedNo: '' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (rooms.loading || allocations.loading || complaints.loading || stats.loading) return <Loading />;
  if (rooms.error) return <ErrorBox message={rooms.error} onRetry={rooms.reload} />;

  const saveRoom = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = { ...editing, capacity: Number(editing.capacity), feePerMonth: Number(editing.feePerMonth) };
      if (editing._id) await api.put(`/api/hostel/rooms/${editing._id}`, payload);
      else await api.post('/api/hostel/rooms', payload);
      setEditing(null);
      setMessage('Room saved');
      rooms.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save room')); }
    finally { setBusy(false); }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/hostel/rooms/${deleting._id}`);
      setDeleting(null);
      rooms.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not delete room')); }
  };

  const allocate = async (event) => {
    event.preventDefault();
    setError('');
    try {
      await api.post('/api/hostel/allocate', allocForm);
      setAllocForm({ rollno: '', roomNo: '', bedNo: '' });
      setMessage('Room allocated');
      allocations.reload();
      rooms.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not allocate room')); }
  };

  const deallocate = async (row) => {
    try {
      await api.post(`/api/hostel/deallocate/${row._id}`);
      setMessage('Room deallocated');
      allocations.reload();
      rooms.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not deallocate room')); }
  };

  const resolve = async (row) => {
    try {
      await api.put(`/api/hostel/complaints/${row._id}`, { status: 'Resolved' });
      setMessage('Complaint resolved');
      complaints.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not resolve complaint')); }
  };

  return (
    <>
      <PageHeader title="Hostel" subtitle="Rooms, allocations and complaints" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <div className="stat-grid four">
        <StatCard label="Rooms" value={stats.data?.rooms} tone="primary" />
        <StatCard label="Occupied beds" value={stats.data?.occupied} tone="violet" />
        <StatCard label="Active allocations" value={stats.data?.active} tone="teal" />
        <StatCard label="Open complaints" value={stats.data?.openComplaints} tone="rose" />
      </div>

      <div className="tabs">
        <button className={tab === 'rooms' ? 'active' : ''} onClick={() => setTab('rooms')}>Rooms</button>
        <button className={tab === 'allocations' ? 'active' : ''} onClick={() => setTab('allocations')}>Allocations</button>
        <button className={tab === 'complaints' ? 'active' : ''} onClick={() => setTab('complaints')}>Complaints</button>
      </div>

      {tab === 'rooms' && (
        <Card>
          <div className="card-title"><h2>Rooms</h2><button className="btn small primary" onClick={() => setEditing({ ...EMPTY })}>+ Add room</button></div>
          <DataTable
            columns={[
              { key: 'roomNo', label: 'Room' },
              { key: 'hostelName', label: 'Hostel' },
              { key: 'capacity', label: 'Capacity' },
              { key: 'occupants', label: 'Occupants', render: (r) => r.occupants?.join(', ') || '—' },
              { key: 'feePerMonth', label: 'Fee / month', render: (r) => r.feePerMonth ? `₹${r.feePerMonth}` : '—' },
              { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Full' ? 'warning' : 'success'}>{r.status}</Badge> },
              { key: 'actions', label: 'Actions', render: (r) => (
                <div className="row-actions">
                  <button className="btn small ghost" onClick={() => setEditing({ ...r })}>Edit</button>
                  <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
                </div>
              ) }
            ]}
            rows={rooms.data}
            empty="No rooms yet"
          />
        </Card>
      )}

      {tab === 'allocations' && (
        <>
          <Card className="form-card">
            <form onSubmit={allocate} className="form-grid">
              <Field label="Roll number"><input required value={allocForm.rollno} onChange={(e) => setAllocForm({ ...allocForm, rollno: e.target.value })} /></Field>
              <Field label="Room">
                <select required value={allocForm.roomNo} onChange={(e) => setAllocForm({ ...allocForm, roomNo: e.target.value })}>
                  <option value="">Select room</option>
                  {(rooms.data || []).filter((r) => r.status !== 'Full').map((r) => <option key={r._id} value={r.roomNo}>{r.roomNo} — {r.hostelName}</option>)}
                </select>
              </Field>
              <Field label="Bed (optional)"><input value={allocForm.bedNo} onChange={(e) => setAllocForm({ ...allocForm, bedNo: e.target.value })} /></Field>
              <div className="form-actions"><button className="btn primary">Allocate</button></div>
            </form>
          </Card>
          <Card>
            <DataTable
              columns={[
                { key: 'rollno', label: 'Roll no' },
                { key: 'studentName', label: 'Student' },
                { key: 'roomNo', label: 'Room' },
                { key: 'bedNo', label: 'Bed' },
                { key: 'checkIn', label: 'Check-in', render: (r) => new Date(r.checkIn).toLocaleDateString() },
                { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Active' ? 'success' : 'neutral'}>{r.status}</Badge> },
                { key: 'actions', label: 'Actions', render: (r) => r.status === 'Active' ? (
                  <button className="btn small danger-ghost" onClick={() => deallocate(r)}>Deallocate</button>
                ) : '—' }
              ]}
              rows={allocations.data}
              empty="No allocations yet"
            />
          </Card>
        </>
      )}

      {tab === 'complaints' && (
        <Card>
          <DataTable
            columns={[
              { key: 'studentName', label: 'Student' },
              { key: 'roomNo', label: 'Room', render: (r) => r.roomNo || '—' },
              { key: 'type', label: 'Type' },
              { key: 'description', label: 'Description' },
              { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Open' ? 'warning' : 'success'}>{r.status}</Badge> },
              { key: 'actions', label: 'Actions', render: (r) => r.status === 'Open' ? (
                <button className="btn small primary" onClick={() => resolve(r)}>Resolve</button>
              ) : '—' }
            ]}
            rows={complaints.data}
            empty="No complaints"
          />
        </Card>
      )}

      {editing && (
        <Modal title={editing._id ? 'Edit room' : 'Add room'} onClose={() => setEditing(null)}>
          <form onSubmit={saveRoom} className="form-grid">
            <Field label="Room number"><input required value={editing.roomNo} disabled={!!editing._id} onChange={(e) => setEditing({ ...editing, roomNo: e.target.value })} /></Field>
            <Field label="Hostel">
              <select value={editing.hostelName} onChange={(e) => setEditing({ ...editing, hostelName: e.target.value })}>
                <option>Boys Hostel</option><option>Girls Hostel</option>
              </select>
            </Field>
            <Field label="Capacity"><input type="number" min="1" value={editing.capacity} onChange={(e) => setEditing({ ...editing, capacity: e.target.value })} /></Field>
            <Field label="Fee per month"><input type="number" min="0" value={editing.feePerMonth} onChange={(e) => setEditing({ ...editing, feePerMonth: e.target.value })} /></Field>
            <Field label="Status">
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option>Available</option><option>Full</option><option>Maintenance</option>
              </select>
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save room'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && <ConfirmDialog message={`Delete room ${deleting.roomNo}?`} onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />}
    </>
  );
}

import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

export default function StudentHostel() {
  const allocations = useFetch('/api/hostel/allocations');
  const complaints = useFetch('/api/hostel/complaints');
  const [form, setForm] = useState({ type: 'Other', description: '' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (allocations.loading || complaints.loading) return <Loading />;
  if (allocations.error) return <ErrorBox message={allocations.error} onRetry={allocations.reload} />;
  if (complaints.error) return <ErrorBox message={complaints.error} onRetry={complaints.reload} />;

  const active = (allocations.data || []).find((a) => a.status === 'Active');

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/api/hostel/complaints', form);
      setForm({ type: 'Other', description: '' });
      setMessage('Complaint submitted');
      complaints.reload();
    } catch (err) { setError(apiMessage(err, 'Could not submit complaint')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Hostel" subtitle="Your room and complaints" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <Card>
        <div className="card-title"><h2>My room</h2></div>
        {active ? (
          <div className="hero-meta">
            <span><small>Room</small><strong>{active.roomNo}</strong></span>
            <span><small>Hostel</small><strong>{active.hostelName}</strong></span>
            <span><small>Bed</small><strong>{active.bedNo || '—'}</strong></span>
            <span><small>Status</small><strong><Badge tone="success">Active</Badge></strong></span>
          </div>
        ) : <p className="muted">No hostel room allotted. Contact the warden/admin.</p>}
      </Card>

      <Card className="form-card" style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Raise a complaint</h2></div>
        {/* Complaints are for residents; the room is taken from the allotment. */}
        {!active ? <p className="muted">You can raise a hostel complaint once a room is allotted to you.</p> : (
        <form onSubmit={submit} className="form-grid">
          <Field label="Room"><input value={active.roomNo} readOnly /></Field>
          <Field label="Type">
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {['Electrical', 'Plumbing', 'Cleanliness', 'Other'].map((t) => <option key={t}>{t}</option>)}
            </select>
          </Field>
          <Field label="Description"><textarea rows="3" required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit complaint'}</button></div>
        </form>
        )}
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>My complaints</h2></div>
        <DataTable
          columns={[
            { key: 'type', label: 'Type' },
            { key: 'description', label: 'Description' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Open' ? 'warning' : 'success'}>{r.status}</Badge> },
            { key: 'createdAt', label: 'Date', render: (r) => new Date(r.createdAt).toLocaleDateString() }
          ]}
          rows={complaints.data}
          empty="No complaints submitted"
        />
      </Card>
    </>
  );
}

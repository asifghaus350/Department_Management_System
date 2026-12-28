import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';

const EMPTY = { busNo: '', routeName: '', driverName: '', capacity: 40, timing: '', stoppages: '', fee: 0, status: 'Active' };

export default function AdminTransport() {
  const [tab, setTab] = useState('buses');
  const buses = useFetch('/api/transport/buses');
  const passes = useFetch('/api/transport/passes');
  const stats = useFetch('/api/transport/stats');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (buses.loading || passes.loading || stats.loading) return <Loading />;
  if (buses.error) return <ErrorBox message={buses.error} onRetry={buses.reload} />;

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = {
        ...editing,
        capacity: Number(editing.capacity),
        fee: Math.max(0, Number(editing.fee) || 0),
        stoppages: String(editing.stoppages || '').split(',').map((s) => s.trim()).filter(Boolean)
      };
      if (editing._id) await api.put(`/api/transport/buses/${editing._id}`, payload);
      else await api.post('/api/transport/buses', payload);
      setEditing(null);
      setMessage('Bus saved');
      buses.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save bus')); }
    finally { setBusy(false); }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/transport/buses/${deleting._id}`);
      setDeleting(null);
      buses.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not delete bus')); }
  };

  const updatePass = async (row, status) => {
    try {
      await api.put(`/api/transport/passes/${row._id}`, { status });
      setMessage(`Pass ${status.toLowerCase()}`);
      passes.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not update pass')); }
  };

  return (
    <>
      <PageHeader title="Transport" subtitle="Buses, routes and passes" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <div className="stat-grid four">
        <StatCard label="Buses" value={stats.data?.buses} tone="primary" />
        <StatCard label="Active passes" value={stats.data?.active} tone="teal" />
        <StatCard label="Awaiting approval" value={stats.data?.pending} tone="amber" />
        <StatCard label="Total passes" value={stats.data?.total} tone="violet" />
      </div>

      <div className="tabs">
        <button className={tab === 'buses' ? 'active' : ''} onClick={() => setTab('buses')}>Buses</button>
        <button className={tab === 'passes' ? 'active' : ''} onClick={() => setTab('passes')}>Passes</button>
      </div>

      {tab === 'buses' && (
        <Card>
          <div className="card-title"><h2>Buses</h2><button className="btn small primary" onClick={() => setEditing({ ...EMPTY })}>+ Add bus</button></div>
          <DataTable
            columns={[
              { key: 'busNo', label: 'Bus' },
              { key: 'routeName', label: 'Route' },
              { key: 'driverName', label: 'Driver', render: (r) => r.driverName || '—' },
              { key: 'capacity', label: 'Capacity' },
              { key: 'fee', label: 'Pass fee', render: (r) => (r.fee ? `₹${r.fee}` : '—') },
              { key: 'timing', label: 'Timing', render: (r) => r.timing || '—' },
              { key: 'stoppages', label: 'Stoppages', render: (r) => r.stoppages?.join(', ') || '—' },
              { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Active' ? 'success' : 'neutral'}>{r.status}</Badge> },
              { key: 'actions', label: 'Actions', render: (r) => (
                <div className="row-actions">
                  <button className="btn small ghost" onClick={() => setEditing({ ...r, stoppages: (r.stoppages || []).join(', ') })}>Edit</button>
                  <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
                </div>
              ) }
            ]}
            rows={buses.data}
            empty="No buses yet"
          />
        </Card>
      )}

      {tab === 'passes' && (
        <Card>
          <div className="card-title"><h2>Transport passes</h2><span>{passes.data?.length || 0} total</span></div>
          <DataTable
            columns={[
              { key: 'memberName', label: 'Member' },
              { key: 'memberRole', label: 'Role' },
              { key: 'busNo', label: 'Bus' },
              { key: 'routeName', label: 'Route' },
              { key: 'endDate', label: 'Valid till', render: (r) => new Date(r.endDate).toLocaleDateString() },
              { key: 'fee', label: 'Fee', render: (r) => r.fee ? `₹${r.fee}` : '—' },
              { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Active' ? 'success' : r.status === 'Rejected' ? 'danger' : 'warning'}>{r.status}</Badge> },
              { key: 'actions', label: 'Actions', render: (r) => (
                <div className="row-actions">
                  {r.status === 'Pending' && <button className="btn small primary" onClick={() => updatePass(r, 'Active')}>Approve</button>}
                  {r.status === 'Pending' && <button className="btn small danger-ghost" onClick={() => updatePass(r, 'Rejected')}>Reject</button>}
                  {r.status === 'Active' && <button className="btn small ghost" onClick={() => updatePass(r, 'Expired')}>Expire</button>}
                </div>
              ) }
            ]}
            rows={passes.data}
            empty="No passes yet"
          />
        </Card>
      )}

      {editing && (
        <Modal title={editing._id ? 'Edit bus' : 'Add bus'} onClose={() => setEditing(null)}>
          <form onSubmit={save} className="form-grid">
            <Field label="Bus number"><input required value={editing.busNo} disabled={!!editing._id} onChange={(e) => setEditing({ ...editing, busNo: e.target.value })} /></Field>
            <Field label="Route name"><input required value={editing.routeName} onChange={(e) => setEditing({ ...editing, routeName: e.target.value })} /></Field>
            <Field label="Driver"><input value={editing.driverName || ''} onChange={(e) => setEditing({ ...editing, driverName: e.target.value })} /></Field>
            <Field label="Capacity"><input type="number" min="1" value={editing.capacity} onChange={(e) => setEditing({ ...editing, capacity: e.target.value })} /></Field>
            <Field label="Timing"><input value={editing.timing || ''} onChange={(e) => setEditing({ ...editing, timing: e.target.value })} placeholder="08:00 AM" /></Field>
            <Field label="Pass fee (₹)"><input type="number" min="0" value={editing.fee ?? 0} onChange={(e) => setEditing({ ...editing, fee: e.target.value })} /></Field>
            <Field label="Stoppages" hint="Comma separated"><input value={editing.stoppages || ''} onChange={(e) => setEditing({ ...editing, stoppages: e.target.value })} /></Field>
            <Field label="Status">
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option>Active</option><option>Inactive</option>
              </select>
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save bus'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && <ConfirmDialog message={`Delete bus ${deleting.busNo}?`} onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />}
    </>
  );
}

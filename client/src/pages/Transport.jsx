import { useState } from 'react';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../components/UI';

export default function Transport() {
  const buses = useFetch('/api/transport/buses');
  const passes = useFetch('/api/transport/passes');
  const [form, setForm] = useState({ busNo: '', endDate: '', fee: 0 });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (buses.loading || passes.loading) return <Loading />;
  if (buses.error) return <ErrorBox message={buses.error} />;

  const apply = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/api/transport/passes', { ...form, fee: Number(form.fee) || 0 });
      setForm({ busNo: '', endDate: '', fee: 0 });
      setMessage('Pass request submitted');
      passes.reload();
    } catch (err) { setError(apiMessage(err, 'Could not apply for pass')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Transport" subtitle="Bus routes and your pass" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <Card className="form-card">
        <div className="card-title"><h2>Apply for a bus pass</h2></div>
        <form onSubmit={apply} className="form-grid">
          <Field label="Bus">
            <select required value={form.busNo} onChange={(e) => setForm({ ...form, busNo: e.target.value })}>
              <option value="">Select bus</option>
              {(buses.data || []).filter((b) => b.status === 'Active').map((b) => <option key={b._id} value={b.busNo}>{b.busNo} — {b.routeName}</option>)}
            </select>
          </Field>
          <Field label="Valid until"><input type="date" required value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
          <Field label="Fee"><input type="number" min="0" value={form.fee} onChange={(e) => setForm({ ...form, fee: e.target.value })} /></Field>
          <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Apply'}</button></div>
        </form>
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Bus routes</h2></div>
        <DataTable
          columns={[
            { key: 'busNo', label: 'Bus' },
            { key: 'routeName', label: 'Route' },
            { key: 'timing', label: 'Timing', render: (r) => r.timing || '—' },
            { key: 'driverName', label: 'Driver', render: (r) => r.driverName || '—' },
            { key: 'stoppages', label: 'Stoppages', render: (r) => r.stoppages?.join(', ') || '—' }
          ]}
          rows={buses.data}
          empty="No buses available"
        />
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>My passes</h2></div>
        <DataTable
          columns={[
            { key: 'busNo', label: 'Bus' },
            { key: 'routeName', label: 'Route' },
            { key: 'endDate', label: 'Valid till', render: (r) => new Date(r.endDate).toLocaleDateString() },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Active' ? 'success' : 'warning'}>{r.status}</Badge> }
          ]}
          rows={passes.data}
          empty="No passes yet"
        />
      </Card>
    </>
  );
}

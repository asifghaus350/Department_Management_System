import { useState } from 'react';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../components/UI';

export default function Transport() {
  const buses = useFetch('/api/transport/buses');
  const passes = useFetch('/api/transport/passes');
  const [form, setForm] = useState({ busNo: '', endDate: '' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (buses.loading || passes.loading) return <Loading />;
  if (buses.error) return <ErrorBox message={buses.error} onRetry={buses.reload} />;
  // Without this a failed pass list would look like "no passes yet".
  if (passes.error) return <ErrorBox message={passes.error} onRetry={passes.reload} />;

  const apply = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/api/transport/passes', form);
      setForm({ busNo: '', endDate: '' });
      setMessage('Pass request submitted. The transport office will approve it.');
      passes.reload();
    } catch (err) { setError(apiMessage(err, 'Could not apply for pass')); }
    finally { setBusy(false); }
  };

  const activeBuses = (buses.data || []).filter((b) => b.status === 'Active');
  const selectedBus = activeBuses.find((b) => b.busNo === form.busNo);
  const fee = (value) => (Number(value) > 0 ? `₹${Number(value)}` : 'No fee');
  const TONE = { Active: 'success', Pending: 'warning', Rejected: 'danger', Expired: 'neutral' };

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
              {activeBuses.map((b) => <option key={b._id} value={b.busNo}>{b.busNo} — {b.routeName} ({fee(b.fee)})</option>)}
            </select>
          </Field>
          <Field label="Valid until"><input type="date" required value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
          <Field label="Pass fee" hint="Set by the transport office"><input readOnly value={selectedBus ? fee(selectedBus.fee) : '—'} /></Field>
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
            { key: 'stoppages', label: 'Stoppages', render: (r) => r.stoppages?.join(', ') || '—' },
            { key: 'fee', label: 'Pass fee', render: (r) => fee(r.fee) }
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
            { key: 'fee', label: 'Fee', render: (r) => fee(r.fee) },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={TONE[r.status] || 'neutral'}>{r.status === 'Pending' ? 'Awaiting approval' : r.status}</Badge> },
            { key: 'remark', label: 'Office remark', render: (r) => r.remark || '—' }
          ]}
          rows={passes.data}
          empty="No passes yet"
        />
      </Card>
    </>
  );
}

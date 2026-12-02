import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

const EMPTY = { type: 'Lab hours', title: '', details: '', requestedHours: 0, budget: 0 };

export default function HodResourceRequests() {
  const { data, loading, error, reload } = useFetch('/api/dean/requests/mine');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/dean/requests', { ...form, requestedHours: Number(form.requestedHours), budget: Number(form.budget) });
      setOpen(false);
      setForm({ ...EMPTY });
      setMessage('Request submitted to Dean');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not submit request')); }
    finally { setBusy(false); }
  };

  const statusText = (r) => r.status === 'Forwarded' && r.forwardedTo
    ? `Dean recommended – ${r.forwardedTo} decision pending`
    : r.status;

  return (
    <>
      <PageHeader
        title="Resource requests"
        subtitle="Lab hours, resources, events and budget proposals"
        action={<button className="btn primary" onClick={() => setOpen(true)}>+ New request</button>}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card>
        <DataTable
          columns={[
            { key: 'title', label: 'Request' },
            { key: 'type', label: 'Type' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : 'warning'}>{statusText(r)}</Badge> },
            { key: 'pendingWith', label: 'Pending with', render: (r) => r.pendingWith || '—' },
            { key: 'deanComment', label: 'Dean comment', render: (r) => r.deanComment || '—' },
            { key: 'history', label: 'History', render: (r) => (
              <div className="hod-history">
                {(r.history || []).map((h, i) => <p key={i}>{h.action} by {h.actor} · {h.comment || '—'} · {new Date(h.at).toLocaleString()}</p>)}
              </div>
            ) }
          ]}
          rows={data}
          empty="No resource requests"
        />
      </Card>

      {open && (
        <Modal title="New resource request" onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="form-grid">
            <Field label="Type">
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {['Lab hours', 'Resource', 'Event', 'Budget', 'Other'].map((t) => <option key={t}>{t}</option>)}
              </select>
            </Field>
            <Field label="Title"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
            <Field label="Hours"><input type="number" min="0" value={form.requestedHours} onChange={(e) => setForm({ ...form, requestedHours: e.target.value })} /></Field>
            <Field label="Budget"><input type="number" min="0" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} /></Field>
            <Field label="Details"><textarea rows="3" value={form.details} onChange={(e) => setForm({ ...form, details: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

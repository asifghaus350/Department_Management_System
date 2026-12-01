import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

export default function HodNotices() {
  const { data, loading, error, reload } = useFetch('/api/hod/notices');
  const semesters = useFetch('/api/semesters');
  const [form, setForm] = useState({ title: '', content: '', scope: 'department', batch: '', section: '', date: '', expiresAt: '' });
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading || semesters.loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const publish = async (event) => {
    event.preventDefault();
    setBusy(true);
    setFormError('');
    try {
      await api.post('/api/hod/notices', form);
      setForm({ title: '', content: '', scope: 'department', batch: '', section: '', date: '', expiresAt: '' });
      setMessage('Notice published');
      reload();
    } catch (err) { setFormError(apiMessage(err, 'Could not publish notice')); }
    finally { setBusy(false); }
  };

  const scopeLabel = (n) => {
    if (n.audienceScope === 'batch') return `Batch ${n.batch || ''}`;
    if (n.audienceScope === 'section') return `Section ${n.section || ''}`;
    if (n.audienceScope === 'department') return 'Department';
    return 'Everyone';
  };

  return (
    <>
      <PageHeader title="Notices & requests" subtitle="Send notices to the department, a batch or one section" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={formError} onClose={() => setFormError('')} />
      <Card className="form-card">
        <form onSubmit={publish} className="form-grid">
          <Field label="Title"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label="Audience">
            <select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
              <option value="department">Whole department</option>
              <option value="batch">One batch</option>
              <option value="section">One section</option>
            </select>
          </Field>
          {form.scope === 'batch' && (
            <Field label="Batch">
              <select required value={form.batch} onChange={(e) => setForm({ ...form, batch: e.target.value })}>
                <option value="">Select batch</option>
                {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
              </select>
            </Field>
          )}
          {form.scope === 'section' && (
            <>
              <Field label="Batch">
                <select value={form.batch} onChange={(e) => setForm({ ...form, batch: e.target.value })}>
                  <option value="">Select batch</option>
                  {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
                </select>
              </Field>
              <Field label="Section"><input required value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} placeholder="A" /></Field>
            </>
          )}
          <Field label="Publish date"><input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
          <Field label="Expiry date"><input type="date" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} /></Field>
          <Field label="Message"><textarea rows="4" required value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></Field>
          <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Publishing…' : 'Publish notice'}</button></div>
        </form>
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Published notices</h2></div>
        <DataTable
          columns={[
            { key: 'title', label: 'Title' },
            { key: 'content', label: 'Message' },
            { key: 'audience', label: 'Audience', render: (r) => <Badge tone="primary">{scopeLabel(r)}</Badge> },
            { key: 'date', label: 'Date', render: (r) => new Date(r.date).toLocaleDateString() }
          ]}
          rows={data}
          empty="No notices yet"
        />
      </Card>
    </>
  );
}

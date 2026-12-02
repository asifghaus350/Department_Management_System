import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

export default function DeanNotices() {
  const { data, loading, error, reload } = useFetch('/api/dean/notices');
  const departments = useFetch('/api/dean/departments');
  const [form, setForm] = useState({ title: '', content: '', audience: 'school', departments: [], publishDate: '', expiresAt: '' });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading || departments.loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const publish = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/dean/notices', form);
      setForm({ title: '', content: '', audience: 'school', departments: [], publishDate: '', expiresAt: '' });
      setMessage('Notice published');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not publish notice')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="School notices" subtitle="Publish to the school, departments, HODs, faculty or students" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card className="form-card">
        <form onSubmit={publish} className="form-grid">
          <Field label="Title"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label="Audience">
            <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
              <option value="school">Whole school</option>
              <option value="departments">Selected departments</option>
              <option value="hods">HODs only</option>
              <option value="faculty">Faculty</option>
              <option value="students">Students</option>
            </select>
          </Field>
          {form.audience === 'departments' && (
            <Field label="Departments" hint="Ctrl+click for multiple">
              <select multiple value={form.departments} onChange={(e) => setForm({ ...form, departments: [...e.target.selectedOptions].map((o) => o.value) })}>
                {(departments.data || []).map((d) => <option key={d.courseId} value={d.courseId}>{d.name}</option>)}
              </select>
            </Field>
          )}
          <Field label="Publish date"><input type="date" value={form.publishDate} onChange={(e) => setForm({ ...form, publishDate: e.target.value })} /></Field>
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
            { key: 'audience', label: 'Audience', render: (r) => <Badge tone="primary">{r.audience}</Badge> },
            { key: 'publishDate', label: 'Published', render: (r) => new Date(r.publishDate).toLocaleDateString() },
            { key: 'expiresAt', label: 'Expiry', render: (r) => r.expiresAt ? new Date(r.expiresAt).toLocaleDateString() : '—' }
          ]}
          rows={data}
          empty="No notices yet"
        />
      </Card>
    </>
  );
}

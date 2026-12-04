import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, PageHeader
} from '../../components/UI';
import { fileUrl } from '../../utils/format';

const EMPTY = { title: '', subjectId: '', description: '', kind: 'Notes', linkUrl: '', section: '', published: true };

export default function FacultyMaterials() {
  const materials = useFetch('/api/materials');
  const subjects = useFetch('/api/subjects');
  const [form, setForm] = useState(EMPTY);
  const [file, setFile] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (materials.loading || subjects.loading) return <Loading />;
  if (materials.error) return <ErrorBox message={materials.error} onRetry={materials.reload} />;

  const isLink = form.kind === 'Link';

  const upload = async (event) => {
    event.preventDefault();
    if (!file && !form.linkUrl) return setErrorMessage('Attach a file or give a link');
    setBusy(true);
    setErrorMessage('');
    try {
      const body = new FormData();
      Object.entries(form).forEach(([k, v]) => body.append(k, String(v)));
      if (file) body.append('file', file);
      await api.post('/api/materials', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      setForm(EMPTY);
      setFile(null);
      event.target.reset();
      setMessage(form.published ? 'Published to enrolled students' : 'Saved as unpublished');
      materials.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not save material'));
    } finally {
      setBusy(false);
    }
  };

  const togglePublish = async (row) => {
    try {
      await api.put(`/api/materials/${row._id}/publish`, { published: row.published === false });
      materials.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not update material'));
    }
  };

  const remove = async () => {
    try {
      await api.delete(`/api/materials/${deleting._id}`);
      setDeleting(null);
      materials.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not remove material'));
    }
  };

  const columns = [
    { key: 'title', label: 'Title', render: (r) => <span>{r.title}<br /><small className="muted">{r.kind || 'Notes'}{r.section ? ` · Sec ${r.section}` : ''}</small></span> },
    { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId || 'General' },
    { key: 'source', label: 'File / link', render: (r) => [r.fileName, r.linkUrl && 'Link'].filter(Boolean).join(' + ') || '—' },
    { key: 'published', label: 'Visible', render: (r) => <Badge tone={r.published === false ? 'neutral' : 'success'}>{r.published === false ? 'Hidden' : 'Published'}</Badge> },
    { key: 'createdAt', label: 'Added', render: (r) => new Date(r.createdAt).toLocaleDateString() },
    { key: 'actions', label: 'Actions', render: (r) => (
      <div className="row-actions">
        {r.fileUrl && <a className="btn small ghost" href={fileUrl(r.fileUrl)} target="_blank" rel="noreferrer">Open</a>}
        {r.linkUrl && <a className="btn small ghost" href={r.linkUrl} target="_blank" rel="noreferrer noopener">Link</a>}
        <button className="btn small ghost" onClick={() => togglePublish(r)}>{r.published === false ? 'Publish' : 'Unpublish'}</button>
        <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
      </div>
    ) }
  ];

  return (
    <>
      <PageHeader title="Notes & study material" subtitle="Published material appears only for students enrolled in the subject" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card className="form-card">
        <form onSubmit={upload} className="form-grid two">
          <Field label="Title"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label="Subject">
            <select required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
              <option value="">Select subject</option>
              {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name} ({s.subjectId})</option>)}
            </select>
          </Field>
          <Field label="Type">
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              {['Notes', 'Syllabus', 'Link', 'Reference', 'File'].map((k) => <option key={k}>{k}</option>)}
            </select>
          </Field>
          <Field label="Section" hint="Leave empty for every section">
            <input value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} />
          </Field>
          <Field label={isLink ? 'Link (required)' : 'Link (optional)'}>
            <input type="url" placeholder="https://…" required={isLink} value={form.linkUrl} onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} />
          </Field>
          {!isLink && (
            <Field label="File" hint="PDF, DOC, image or ZIP (max 15 MB)">
              <input type="file" accept=".pdf,.doc,.docx,.txt,.png,.jpg,.jpeg,.zip" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            </Field>
          )}
          <Field label="Description"><textarea rows="2" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <Field label="Visibility">
            <select value={form.published ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, published: e.target.value === 'yes' })}>
              <option value="yes">Publish now</option>
              <option value="no">Save hidden</option>
            </select>
          </Field>
          <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Add material'}</button></div>
        </form>
      </Card>
      <Card>
        <div className="card-title"><h2>Your material</h2><span>{materials.data?.length || 0} item(s)</span></div>
        <DataTable columns={columns} rows={materials.data} empty="No material added yet" />
      </Card>
      {deleting && <ConfirmDialog message={`Delete "${deleting.title}"?`} onConfirm={remove} onCancel={() => setDeleting(null)} />}
    </>
  );
}

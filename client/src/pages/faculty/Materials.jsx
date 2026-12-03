import { fileUrl } from '../../utils/format';
import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, PageHeader
} from '../../components/UI';

export default function FacultyMaterials() {
  const materials = useFetch('/api/materials');
  const subjects = useFetch('/api/subjects');
  const [form, setForm] = useState({ title: '', subjectId: '', description: '' });
  const [file, setFile] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (materials.loading || subjects.loading) return <Loading />;
  if (materials.error) return <ErrorBox message={materials.error} onRetry={materials.reload} />;

  const upload = async (event) => {
    event.preventDefault();
    if (!file) return setErrorMessage('Please choose a file');
    setBusy(true);
    setErrorMessage('');
    try {
      const body = new FormData();
      body.append('title', form.title);
      body.append('subjectId', form.subjectId);
      body.append('description', form.description);
      body.append('file', file);
      await api.post('/api/materials', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      setForm({ title: '', subjectId: '', description: '' });
      setFile(null);
      event.target.reset();
      setMessage('Study material uploaded');
      materials.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not upload material'));
    } finally {
      setBusy(false);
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
    { key: 'title', label: 'Title' },
    { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId || '—' },
    { key: 'fileName', label: 'File' },
    { key: 'fileSize', label: 'Size', render: (r) => `${Math.round((r.fileSize || 0) / 1024)} KB` },
    { key: 'createdAt', label: 'Uploaded', render: (r) => new Date(r.createdAt).toLocaleDateString() },
    { key: 'actions', label: 'Actions', render: (r) => (
      <div className="row-actions">
        <a className="btn small ghost" href={fileUrl(r.fileUrl)} target="_blank" rel="noreferrer">Open</a>
        <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
      </div>
    ) }
  ];

  return (
    <>
      <PageHeader title="Notes & study material" subtitle="Share notes, PDFs and reference files with students" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card className="form-card">
        <form onSubmit={upload} className="form-grid">
          <Field label="Title"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label="Subject">
            <select value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
              <option value="">General</option>
              {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Description"><textarea rows="2" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <Field label="File" hint="PDF, DOC, image or ZIP (max 15 MB)">
            <input type="file" required accept=".pdf,.doc,.docx,.txt,.png,.jpg,.jpeg,.zip" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </Field>
          <div className="form-actions"><button className="btn primary" disabled={busy}>{busy ? 'Uploading…' : 'Upload material'}</button></div>
        </form>
      </Card>
      <Card>
        <div className="card-title"><h2>Uploaded material</h2><span>{materials.data?.length || 0} files</span></div>
        <DataTable columns={columns} rows={materials.data} empty="No material uploaded yet" />
      </Card>
      {deleting && <ConfirmDialog message={`Delete "${deleting.title}"?`} onConfirm={remove} onCancel={() => setDeleting(null)} />}
    </>
  );
}

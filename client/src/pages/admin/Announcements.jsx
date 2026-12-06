import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';
import { fmtDate, toInputDate } from '../../utils/format';

const EMPTY = {
  title: '', content: '', audienceScope: 'all', schoolId: '', courseId: '',
  departmentId: '', batch: '', section: '', subjectId: '', sender: '',
  publishDate: '', expiresAt: '', published: true
};

export default function Announcements() {
  const notices = useFetch('/api/announcements/all');
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const subjects = useFetch('/api/subjects');
  const [draft, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const createFromLink = searchParams.get('new') === '1';
  const editing = draft ?? (createFromLink ? { ...EMPTY } : null);

  if (notices.loading || courses.loading || semesters.loading || subjects.loading) return <Loading />;
  if (notices.error) return <ErrorBox message={notices.error} onRetry={notices.reload} />;

  const closeEditor = () => {
    setEditing(null);
    if (createFromLink) {
      const params = new URLSearchParams(searchParams);
      params.delete('new');
      setSearchParams(params, { replace: true });
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = { ...editing };
      ['publishDate', 'expiresAt'].forEach((k) => { if (!payload[k]) delete payload[k]; });
      if (editing._id) await api.put(`/api/announcements/${editing._id}`, payload);
      else await api.post('/api/announcements', payload);
      closeEditor();
      notices.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not save announcement'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/announcements/${deleting._id}`);
      setDeleting(null);
      notices.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not delete announcement'));
    }
  };

  const columns = [
    { key: 'title', label: 'Title', render: (row) => <><strong>{row.title || 'Notice'}</strong><div className="muted-sm">{row.audienceScope}</div></> },
    { key: 'sender', label: 'Sender', render: (row) => row.sender || '—' },
    { key: 'date', label: 'Published', render: (row) => fmtDate(row.publishDate || row.date) },
    { key: 'expiresAt', label: 'Expires', render: (row) => row.expiresAt ? fmtDate(row.expiresAt) : '—' },
    { key: 'published', label: 'Status', render: (row) => <span className={`badge ${row.published === false ? 'neutral' : 'success'}`}>{row.published === false ? 'Draft' : 'Published'}</span> },
    {
      key: 'actions', label: 'Actions', render: (row) => (
        <div className="row-actions">
          <button className="btn small ghost" onClick={() => setEditing({
            ...row, publishDate: toInputDate(row.publishDate || row.date), expiresAt: toInputDate(row.expiresAt)
          })}>Edit</button>
          <button className="btn small danger-ghost" onClick={() => setDeleting(row)}>Delete</button>
        </div>
      )
    }
  ];

  return (
    <>
      <PageHeader
        title="Announcements & Notices"
        subtitle="Publish targeted notices for students"
        action={<button className="btn primary" onClick={() => setEditing({ ...EMPTY })}>+ Add notice</button>}
      />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <DataTable columns={columns} rows={notices.data} empty="No notices yet" />
      {editing && (
        <Modal title={editing._id ? 'Edit notice' : 'Add notice'} onClose={closeEditor} width={680}>
          <form onSubmit={save} className="form-grid">
            <Field label="Title"><input value={editing.title || ''} onChange={(e) => setEditing({ ...editing, title: e.target.value })} /></Field>
            <Field label="Sender / published by"><input value={editing.sender || ''} onChange={(e) => setEditing({ ...editing, sender: e.target.value })} placeholder="Exam Cell / Accounts Office…" /></Field>
            <Field label="Audience">
              <select value={editing.audienceScope || 'all'} onChange={(e) => setEditing({ ...editing, audienceScope: e.target.value })}>
                <option value="all">Everyone</option><option value="school">School</option>
                <option value="department">Department</option><option value="programme">Programme</option>
                <option value="batch">Batch / semester</option><option value="section">Section</option>
                <option value="subject">Subject</option>
              </select>
            </Field>
            <Field label="School ID"><input value={editing.schoolId || ''} onChange={(e) => setEditing({ ...editing, schoolId: e.target.value })} /></Field>
            <Field label="Department / programme">
              <select value={editing.courseId || ''} onChange={(e) => setEditing({ ...editing, courseId: e.target.value, programmeId: e.target.value, departmentId: e.target.value })}>
                <option value="">All</option>
                {(courses.data || []).map((c) => <option key={c._id} value={c.courseId}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Batch / semester">
              <select value={editing.batch || ''} onChange={(e) => setEditing({ ...editing, batch: e.target.value })}>
                <option value="">All</option>
                {(semesters.data || []).filter((s) => !editing.courseId || s.courseId === editing.courseId).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Section"><input value={editing.section || ''} onChange={(e) => setEditing({ ...editing, section: e.target.value })} placeholder="A" /></Field>
            <Field label="Subject">
              <select value={editing.subjectId || ''} onChange={(e) => setEditing({ ...editing, subjectId: e.target.value })}>
                <option value="">All</option>
                {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Publish date"><input type="date" value={editing.publishDate || ''} onChange={(e) => setEditing({ ...editing, publishDate: e.target.value })} /></Field>
            <Field label="Expiry date"><input type="date" value={editing.expiresAt || ''} onChange={(e) => setEditing({ ...editing, expiresAt: e.target.value })} /></Field>
            <div className="field full">
              <span>Content</span>
              <textarea rows="4" required value={editing.content || ''} onChange={(e) => setEditing({ ...editing, content: e.target.value })} />
            </div>
            <label className="field" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="checkbox" checked={editing.published !== false} onChange={(e) => setEditing({ ...editing, published: e.target.checked })} />
              <span>Published (visible to students)</span>
            </label>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={closeEditor}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save notice'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog message="Delete this notice?" onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}

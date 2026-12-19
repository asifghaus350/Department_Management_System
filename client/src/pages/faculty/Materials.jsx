import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, PageHeader
} from '../../components/UI';
import { fileUrl } from '../../utils/format';

const ALL_ASSIGNED = '__ALL_ASSIGNED__';
const EMPTY = {
  title: '', subjectId: '', description: '', kind: 'Notes', linkUrl: '',
  section: '', labGroup: '', batch: '', audience: 'assigned', rollnos: [], published: true
};

export default function FacultyMaterials() {
  const materials = useFetch('/api/materials', {
    events: ['material.created', 'material.published', 'material.unpublished',
      'material.updated', 'material.deleted'],
    refetchOnFocus: true
  });
  const scope = useFetch('/api/faculty/assignment-scope', {
    events: ['allocation.approved', 'allocation.revoked', 'sharedRequest.approved']
  });
  const [params] = useSearchParams();
  const [form, setForm] = useState(() => {
    const subjectId = params.get('subject');
    return subjectId ? {
      ...EMPTY, subjectId,
      section: params.get('section') || '', labGroup: params.get('labGroup') || '',
      batch: params.get('batch') || ''
    } : EMPTY;
  });
  const [file, setFile] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  const allocations = scope.data || [];
  const subjects = useMemo(() => {
    const byId = new Map();
    allocations.forEach((a) => {
      if (!byId.has(a.subjectId)) byId.set(a.subjectId, {
        subjectId: a.subjectId, subjectName: a.subjectName, semesterId: a.semesterId, courseId: a.courseId
      });
    });
    return [...byId.values()];
  }, [allocations]);

  const selectedSubject = subjects.find((s) => s.subjectId === form.subjectId);
  const subjectAllocations = allocations.filter((a) => a.subjectId === form.subjectId);
  const sections = [...new Set(subjectAllocations.map((a) => a.section).filter(Boolean))];
  const labGroups = [...new Set(subjectAllocations.map((a) => a.labGroup).filter(Boolean))];
  const batches = [...new Set(subjectAllocations.map((a) => a.batch).filter(Boolean))];

  useEffect(() => {
    if (!allocations.length) return;
    setForm((prev) => {
      if (prev.subjectId && allocations.some((a) => a.subjectId === prev.subjectId)) return prev;
      const first = allocations[0];
      const firstSections = [...new Set(allocations.filter((a) => a.subjectId === first.subjectId).map((a) => a.section).filter(Boolean))];
      return {
        ...prev,
        subjectId: first.subjectId,
        section: firstSections.length === 1 ? firstSections[0] : (firstSections.length > 1 ? ALL_ASSIGNED : ''),
        labGroup: '', batch: '', rollnos: []
      };
    });
  }, [allocations]);

  // Clear a section that is invalid for the newly selected subject.
  useEffect(() => {
    if (!form.subjectId) return;
    const allowedSections = sections.length ? [...sections, ALL_ASSIGNED] : [''];
    if (form.section && !allowedSections.includes(form.section)) {
      setForm((prev) => ({ ...prev, section: sections.length === 1 ? sections[0] : (sections.length > 1 ? ALL_ASSIGNED : '') }));
    }
    if (form.labGroup && labGroups.length && !labGroups.includes(form.labGroup)) {
      setForm((prev) => ({ ...prev, labGroup: '' }));
    }
  }, [form.subjectId, sections.join(','), labGroups.join(',')]);

  if (materials.loading || scope.loading) return <Loading />;
  if (materials.error || scope.error) return <ErrorBox message={materials.error || scope.error} onRetry={() => { materials.reload(); scope.reload(); }} />;

  const isLink = form.kind === 'Link';

  const buildPreviewBody = () => ({
    subjectId: form.subjectId,
    section: form.section,
    labGroup: form.labGroup,
    batch: form.batch,
    rollnos: form.audience === 'students' ? form.rollnos : null
  });

  const loadPreview = async () => {
    setPreviewing(true); setErrorMessage('');
    try {
      const { data } = await api.post('/api/faculty/material-preview', buildPreviewBody());
      setPreview(data);
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not compute eligible students')); }
    finally { setPreviewing(false); }
  };

  const upload = async (event) => {
    event.preventDefault();
    if (!file && !form.linkUrl) return setErrorMessage('Attach a file or give a link');
    if (form.subjectId && !form.section && !form.labGroup) return setErrorMessage('Please select an assigned section.');
    setBusy(true); setErrorMessage('');
    try {
      const body = new FormData();
      Object.entries(form).forEach(([k, v]) => {
        if (k === 'rollnos') body.append(k, JSON.stringify(v));
        else body.append(k, String(v));
      });
      if (file) body.append('file', file);
      await api.post('/api/materials', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      setForm({ ...EMPTY, subjectId: form.subjectId, section: form.section });
      setFile(null); setPreview(null);
      event.target.reset();
      setMessage(form.published ? 'Published to eligible students only' : 'Saved as draft');
      materials.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not save material'));
    } finally { setBusy(false); }
  };

  const togglePublish = async (row) => {
    try {
      await api.put(`/api/materials/${row._id}/publish`, {
        published: row.published === false, section: row.section, labGroup: row.labGroup || ''
      });
      setMessage(row.published === false ? 'Published after authority revalidation' : 'Unpublished — students no longer see it');
      materials.reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not update material')); }
  };

  const remove = async () => {
    try {
      await api.delete(`/api/materials/${deleting._id}`);
      setDeleting(null);
      materials.reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not remove material')); }
  };

  const columns = [
    { key: 'title', label: 'Title', render: (r) => <span>{r.title}<br /><small className="muted">{r.kind}{r.section ? ` · Sec ${r.section === ALL_ASSIGNED ? 'all assigned' : r.section}` : ''}</small></span> },
    { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId || 'General' },
    { key: 'audience', label: 'Audience', render: (r) => `${r.audience?.sections?.join(', ') || 'all assigned'}${r.audience?.labGroups?.length ? ` · lab ${r.audience.labGroups.join(', ')}` : ''}` },
    { key: 'source', label: 'File / link', render: (r) => [r.fileName, r.linkUrl && 'Link'].filter(Boolean).join(' + ') || '—' },
    { key: 'published', label: 'Status', render: (r) => <Badge tone={r.published === false ? 'neutral' : 'success'}>{r.published === false ? 'Draft / hidden' : 'Published'}</Badge> },
    { key: 'actions', label: 'Actions', render: (r) => (
      <div className="row-actions">
        {r.fileUrl && <a className="btn small ghost" href={fileUrl(r.fileUrl)} target="_blank" rel="noreferrer">Open</a>}
        {r.linkUrl && <a className="btn small ghost" href={r.linkUrl} target="_blank" rel="noreferrer noopener">Link</a>}
        <button className="btn small ghost" onClick={() => togglePublish(r)}>{r.published === false ? 'Publish' : 'Unpublish'}</button>
        <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
      </div>
    ) }
  ];

  const eligible = (preview?.students || []).filter((s) =>
    !search || `${s.name} ${s.rollno}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <PageHeader title="Notes & study material" subtitle="Audience is resolved from your approved teaching allocations" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <Card className="form-card">
        <form onSubmit={upload} className="form-grid two">
          <Field label="Academic year"><input readOnly value={subjectAllocations[0]?.batch || 'From allocation'} /></Field>
          <Field label="Department / programme"><input readOnly value={selectedSubject ? `${selectedSubject.courseId} · B.Tech` : '—'} /></Field>
          <Field label="Batch">
            <select value={form.batch} onChange={(e) => setForm({ ...form, batch: e.target.value })}>
              <option value="">Any assigned batch</option>
              {batches.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </Field>
          <Field label="Semester"><input readOnly value={selectedSubject?.semesterId || '—'} /></Field>
          <Field label="Subject">
            <select required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value, section: '', labGroup: '', rollnos: [] })}>
              <option value="">Select assigned subject</option>
              {subjects.map((s) => <option key={s.subjectId} value={s.subjectId}>{s.subjectName} ({s.subjectId})</option>)}
            </select>
          </Field>
          <Field label="Section" hint="Select the sections authorized for this subject.">
            <select value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })}>
              <option value="">Select assigned section</option>
              {sections.map((s) => <option key={s} value={s}>{s}</option>)}
              {sections.length > 1 && <option value={ALL_ASSIGNED}>All Assigned Sections</option>}
            </select>
          </Field>
          <Field label="Lab group" hint="For practical material, choose an assigned lab group.">
            <select value={form.labGroup} onChange={(e) => setForm({ ...form, labGroup: e.target.value })}>
              <option value="">Not lab-specific</option>
              {labGroups.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="Material title"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label="Type">
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              {['Notes', 'Syllabus', 'Link', 'Reference', 'File'].map((k) => <option key={k}>{k}</option>)}
            </select>
          </Field>
          <Field label={isLink ? 'Reference URL (required)' : 'Reference URL (optional)'}>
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
              <option value="no">Save as draft</option>
            </select>
          </Field>
          <Field label="Audience">
            <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value, rollnos: [] })}>
              <option value="assigned">Entire assigned section(s)</option>
              <option value="students">Selected students</option>
            </select>
          </Field>
          <div className="form-actions">
            <button type="button" className="btn ghost" disabled={!form.subjectId || previewing} onClick={loadPreview}>View eligible students</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Add material'}</button>
          </div>
        </form>
      </Card>

      {preview && (
        <Card>
          <div className="card-title"><h2>Recipient preview</h2><span>{preview.eligibleCount} eligible student(s) · source {preview.scopeSource}</span></div>
          <p className="muted-sm">{form.title || 'Untitled material'} · {preview.subjectName || 'General'} · {preview.semesterId || '—'} · sections: {preview.sections.join(', ') || 'all assigned'} {preview.labGroups.length ? `· lab ${preview.labGroups.join(', ')}` : ''}</p>
          {form.audience === 'students' && (
            <>
              <input placeholder="Search by name or roll number" value={search} onChange={(e) => setSearch(e.target.value)} />
              <div className="row-actions" style={{ flexWrap: 'wrap', margin: '10px 0' }}>
                {eligible.map((s) => (
                  <label key={s.rollno} className="muted-sm">
                    <input
                      type="checkbox"
                      checked={form.rollnos.includes(s.rollno)}
                      onChange={(e) => setForm((prev) => ({
                        ...prev,
                        rollnos: e.target.checked ? [...prev.rollnos, s.rollno] : prev.rollnos.filter((r) => r !== s.rollno)
                      }))}
                    /> {s.name} ({s.rollno})
                  </label>
                ))}
              </div>
            </>
          )}
          {form.audience === 'students' && !form.rollnos.length && (
            <p className="muted-sm">Select at least one authorized student.</p>
          )}
        </Card>
      )}

      <Card>
        <div className="card-title"><h2>Your material</h2><span>{materials.data?.length || 0} item(s)</span></div>
        <DataTable columns={columns} rows={materials.data} empty="No material added yet" />
      </Card>
      {deleting && <ConfirmDialog message={`Delete "${deleting.title}"?`} onConfirm={remove} onCancel={() => setDeleting(null)} />}
    </>
  );
}

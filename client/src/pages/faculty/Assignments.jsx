import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';
import { fileUrl, fmtDate } from '../../utils/format';

const TYPES = ['.pdf', '.doc', '.docx', '.txt', '.png', '.jpg', '.jpeg', '.zip', '.ppt', '.pptx', '.xls', '.xlsx'];
const EMPTY = {
  subjectId: '', section: '', assignmentName: '', description: '', dueDate: '',
  acceptedTypes: ['.pdf', '.doc', '.docx', '.zip'], maxSizeMb: 10,
  allowLate: false, lateUntil: '', allowResubmission: true, maxMarks: 10
};
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

function Submissions({ master, onClose, onChanged }) {
  const { data, loading, error, reload } = useFetch(`/api/assignments/master/${master._id}/submissions`);
  const [grading, setGrading] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const saveGrade = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api.put(`/api/assignments/${grading._id}/grade`, { marks: grading.marks, feedback: grading.feedback });
      setGrading(null);
      reload();
      onChanged();
    } catch (e) {
      setErr(apiMessage(e, 'Could not save grade'));
    } finally {
      setBusy(false);
    }
  };

  const togglePublish = async () => {
    setErr('');
    try {
      await api.put(`/api/assignments/master/${master._id}/publish`, { published: !data.assignment.marksPublished });
      reload();
      onChanged();
    } catch (e) {
      setErr(apiMessage(e, 'Could not update'));
    }
  };

  return (
    <Modal title={`Submissions · ${master.assignmentName}`} onClose={onClose} width={980}>
      <Alert type="error" message={err} onClose={() => setErr('')} />
      {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <>
          <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <span className="muted">
              {data.rows.filter((r) => r.submissionStatus === 'Submitted').length} of {data.rows.length} submitted
              {data.assignment.maxMarks ? ` · out of ${data.assignment.maxMarks} marks` : ''}
            </span>
            <button className="btn small primary" onClick={togglePublish}>
              {data.assignment.marksPublished ? 'Hide marks & feedback from students' : 'Publish marks & feedback'}
            </button>
          </div>
          <DataTable
            rows={data.rows}
            empty="No students on this assignment"
            columns={[
              { key: 'name', label: 'Student', render: (r) => <span>{r.name}<br /><small className="muted">{r.rollno}{r.section ? ` · ${r.section}` : ''}</small></span> },
              {
                key: 'status', label: 'Status', render: (r) => (
                  <span>
                    <Badge tone={r.submissionStatus === 'Submitted' ? (r.late ? 'warning' : 'success') : 'neutral'}>
                      {r.submissionStatus === 'Submitted' ? (r.late ? 'Late' : 'Submitted') : r.submissionStatus}
                    </Badge>
                    {r.submittedAt && <small className="muted" style={{ display: 'block' }}>{when(r.submittedAt)}{r.attempts > 1 ? ` · attempt ${r.attempts}` : ''}</small>}
                  </span>
                )
              },
              {
                key: 'work', label: 'Work', render: (r) => (
                  <span>
                    {r.submissionFile && <a href={fileUrl(r.submissionFile)} target="_blank" rel="noreferrer">📎 {r.submissionName || 'file'}</a>}
                    {r.answer && <small className="muted" style={{ display: 'block' }} title={r.answer}>{r.answer.slice(0, 80)}{r.answer.length > 80 ? '…' : ''}</small>}
                  </span>
                )
              },
              { key: 'marks', label: 'Marks', render: (r) => (r.marks ?? '—') },
              { key: 'feedback', label: 'Feedback', render: (r) => r.feedback || '—' },
              {
                key: 'actions', label: '', render: (r) => r.submissionStatus === 'Submitted' && (
                  <button className="btn small ghost" onClick={() => setGrading({ _id: r._id, name: r.name, marks: r.marks ?? '', feedback: r.feedback || '' })}>Grade</button>
                )
              }
            ]}
          />
        </>
      )}
      {grading && (
        <form className="form-grid two" onSubmit={saveGrade} style={{ marginTop: 16 }}>
          <Field label={`Marks for ${grading.name}${master.maxMarks ? ` (max ${master.maxMarks})` : ''}`}>
            <input type="number" min="0" max={master.maxMarks || undefined} step="0.5" value={grading.marks}
              onChange={(e) => setGrading({ ...grading, marks: e.target.value })} />
          </Field>
          <Field label="Feedback">
            <textarea rows="2" value={grading.feedback} onChange={(e) => setGrading({ ...grading, feedback: e.target.value })} />
          </Field>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setGrading(null)}>Cancel</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save grade'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export default function FacultyAssignments() {
  const master = useFetch('/api/assignments/master');
  const subjects = useFetch('/api/subjects');
  const [creating, setCreating] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (master.loading && !master.data) return <Loading />;
  if (master.error) return <ErrorBox message={master.error} onRetry={master.reload} />;

  const set = (patch) => setCreating({ ...creating, ...patch });

  const create = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      const payload = { ...creating };
      if (!payload.dueDate) delete payload.dueDate;
      if (!payload.allowLate) payload.lateUntil = '';
      const { data } = await api.post('/api/assignments', payload);
      setMessage(`Assignment created for ${data.studentsAssigned} students`);
      setCreating(null);
      master.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not create assignment'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/assignments/${deleting._id}`);
      setDeleting(null);
      master.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not delete assignment'));
    }
  };

  const columns = [
    { key: 'assignmentName', label: 'Assignment', render: (r) => <span>{r.assignmentName}<br /><small className="muted">{r.subjectId}{r.section ? ` · Sec ${r.section}` : ''}</small></span> },
    { key: 'dueDate', label: 'Due', render: (r) => (r.dueDate ? fmtDate(r.dueDate) : '—') },
    {
      key: 'policy', label: 'Policy', render: (r) => (
        <small>{(r.acceptedTypes || []).join(' ')} · {r.maxSizeMb || 10} MB · {r.allowLate ? `late until ${r.lateUntil ? fmtDate(r.lateUntil) : 'open'}` : 'no late'} · {r.allowResubmission === false ? 'single' : 'resubmit ok'}</small>
      )
    },
    { key: 'counts', label: 'Submitted', render: (r) => `${r.counts?.submitted || 0}/${r.counts?.total || 0}${r.counts?.late ? ` (${r.counts.late} late)` : ''}` },
    { key: 'marks', label: 'Marks', render: (r) => <Badge tone={r.marksPublished ? 'success' : 'neutral'}>{r.marksPublished ? 'Published' : `${r.counts?.graded || 0} graded`}</Badge> },
    {
      key: 'actions', label: 'Actions', render: (row) => (
        <div className="row-actions">
          <button className="btn small primary" onClick={() => setViewing(row)}>Submissions</button>
          <button className="btn small danger-ghost" onClick={() => setDeleting(row)}>Delete</button>
        </div>
      )
    }
  ];

  return (
    <>
      <PageHeader
        title="Assignments"
        subtitle="Create assignments, review submissions and publish marks"
        action={<button className="btn primary" onClick={() => setCreating({ ...EMPTY })}>+ New assignment</button>}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card>
        <div className="card-title"><h2>Your assignments</h2><span>{master.data?.length || 0} total</span></div>
        <DataTable columns={columns} rows={master.data} empty="No assignments created yet" />
      </Card>

      {creating && (
        <Modal title="New assignment" onClose={() => setCreating(null)} width={640}>
          <form onSubmit={create} className="form-grid two">
            <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
            <Field label="Subject">
              <select required value={creating.subjectId} onChange={(e) => set({ subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Section" hint="Empty = all sections"><input value={creating.section} onChange={(e) => set({ section: e.target.value })} /></Field>
            <Field label="Title"><input required value={creating.assignmentName} onChange={(e) => set({ assignmentName: e.target.value })} /></Field>
            <Field label="Due date"><input type="date" value={creating.dueDate} onChange={(e) => set({ dueDate: e.target.value })} /></Field>
            <div className="field full">
              <span>Instructions</span>
              <textarea rows="4" value={creating.description} onChange={(e) => set({ description: e.target.value })} />
            </div>
            <div className="field full">
              <span>Accepted file types</span>
              <div className="row-actions" style={{ flexWrap: 'wrap' }}>
                {TYPES.map((t) => (
                  <label key={t} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                    <input type="checkbox" checked={creating.acceptedTypes.includes(t)}
                      onChange={(e) => set({ acceptedTypes: e.target.checked ? [...creating.acceptedTypes, t] : creating.acceptedTypes.filter((x) => x !== t) })} />
                    {t}
                  </label>
                ))}
              </div>
            </div>
            <Field label="Max file size (MB)"><input type="number" min="1" max="25" value={creating.maxSizeMb} onChange={(e) => set({ maxSizeMb: e.target.value })} /></Field>
            <Field label="Maximum marks" hint="0 = not graded"><input type="number" min="0" value={creating.maxMarks} onChange={(e) => set({ maxMarks: e.target.value })} /></Field>
            <Field label="Late submissions">
              <select value={creating.allowLate ? 'yes' : 'no'} onChange={(e) => set({ allowLate: e.target.value === 'yes' })}>
                <option value="no">Not accepted after the due date</option>
                <option value="yes">Accepted and marked late</option>
              </select>
            </Field>
            {creating.allowLate && (
              <Field label="Accept late work until"><input type="date" min={creating.dueDate || undefined} value={creating.lateUntil} onChange={(e) => set({ lateUntil: e.target.value })} /></Field>
            )}
            <Field label="Resubmission">
              <select value={creating.allowResubmission ? 'yes' : 'no'} onChange={(e) => set({ allowResubmission: e.target.value === 'yes' })}>
                <option value="yes">Allowed until the deadline</option>
                <option value="no">One submission only</option>
              </select>
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setCreating(null)}>Cancel</button>
              <button className="btn primary" disabled={busy || !creating.acceptedTypes.length}>{busy ? 'Creating…' : 'Create assignment'}</button>
            </div>
          </form>
        </Modal>
      )}
      {viewing && <Submissions master={viewing} onClose={() => setViewing(null)} onChanged={master.reload} />}
      {deleting && (
        <ConfirmDialog message={`Delete "${deleting.assignmentName}" and all student copies?`} onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}

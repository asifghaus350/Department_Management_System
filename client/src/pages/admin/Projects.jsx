import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate, fileUrl } from '../../utils/format';

const EMPTY = {
  projectId: '', title: '', description: '', semesterId: '', courseId: '',
  team: '', guideId: '', milestones: '', status: 'Active'
};

export default function AdminProjects() {
  const projects = useFetch('/api/admin/projects');
  const [editing, setEditing] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (projects.loading) return <Loading />;
  if (projects.error) return <ErrorBox message={projects.error} onRetry={projects.reload} />;

  const save = async (event) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const body = {
        ...editing,
        team: String(editing.team || '').split(',').map((s) => s.trim()).filter(Boolean),
        milestones: String(editing.milestones || '').split('\n').map((s) => s.trim()).filter(Boolean).map((title) => ({ title, dueDate: null, description: '' }))
      };
      await api[editing._id ? 'put' : 'post'](editing._id ? `/api/admin/projects/${editing._id}` : '/api/admin/projects', body);
      setMessage('Project saved');
      setEditing(null);
      projects.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save project')); }
    finally { setBusy(false); }
  };

  const saveFeedback = async () => {
    try {
      await api.put(`/api/admin/projects/submissions/${reviewing._id}/review`, { feedback, status: 'Reviewed' });
      setMessage('Feedback sent to the team');
      setReviewing(null); setFeedback('');
      projects.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save feedback')); }
  };

  return (
    <>
      <PageHeader title="Projects" subtitle="Assign projects, set milestones and give feedback"
        action={<button className="btn primary" onClick={() => setEditing({ ...EMPTY })}>+ New project</button>} />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <Card>
        <div className="card-title"><h2>Projects</h2><span>{projects.data?.length || 0}</span></div>
        <DataTable
          rows={projects.data}
          empty="No projects assigned yet"
          columns={[
            { key: 'title', label: 'Project', render: (r) => <><strong>{r.title}</strong><div className="muted-sm">{r.projectId}</div></> },
            { key: 'team', label: 'Team', render: (r) => r.team.join(', ') || '—' },
            { key: 'guide', label: 'Guide', render: (r) => r.guideName || r.guideId || '—' },
            { key: 'milestones', label: 'Milestones', render: (r) => r.milestones.length },
            { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Completed' ? 'success' : 'primary'}`}>{r.status}</span> },
            { key: 'actions', label: 'Actions', render: (r) => <div className="row-actions">
              <button className="btn small ghost" onClick={() => setEditing({
                ...r,
                team: r.team.join(', '),
                milestones: r.milestones.map((m) => m.title).join('\n')
              })}>Edit</button>
            </div> }
          ]}
        />
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Submissions & feedback</h2></div>
        {projects.data?.length ? (
          <div className="notice-list">
            {projects.data.flatMap((p) => (p.submissions || []).map((s) => (
              <div key={s._id} className="notice-card">
                <div className="notice-top">
                  <div><strong>{p.title} · {s.milestoneTitle}</strong><div className="muted-sm">{s.submittedBy} · {fmtDate(s.createdAt)}</div></div>
                  <span className={`badge ${s.status === 'Reviewed' ? 'success' : 'warning'}`}>{s.status}</span>
                </div>
                {s.note && <p className="notice-content">{s.note}</p>}
                {s.feedback && <div className="pt-hint info">Feedback: {s.feedback}</div>}
                <div className="row-actions" style={{ marginTop: 8 }}>
                  {s.file && <a className="btn small ghost" href={fileUrl(s.file)} target="_blank" rel="noreferrer">View file</a>}
                  <button className="btn small primary" onClick={() => { setReviewing(s); setFeedback(s.feedback || ''); }}>Give feedback</button>
                </div>
              </div>
            )))}
          </div>
        ) : <p className="muted">No submissions yet.</p>}
      </Card>

      {editing && (
        <Modal title={editing._id ? 'Edit project' : 'New project'} onClose={() => setEditing(null)} width={680}>
          <form onSubmit={save} className="form-grid">
            <Field label="Project ID"><input required value={editing.projectId} disabled={!!editing._id} onChange={(e) => setEditing({ ...editing, projectId: e.target.value })} /></Field>
            <Field label="Title"><input required value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} /></Field>
            <Field label="Semester"><input value={editing.semesterId} onChange={(e) => setEditing({ ...editing, semesterId: e.target.value })} /></Field>
            <Field label="Course"><input value={editing.courseId} onChange={(e) => setEditing({ ...editing, courseId: e.target.value })} /></Field>
            <Field label="Team" hint="Roll numbers, comma separated"><input value={editing.team} onChange={(e) => setEditing({ ...editing, team: e.target.value })} /></Field>
            <Field label="Guide ID"><input value={editing.guideId} onChange={(e) => setEditing({ ...editing, guideId: e.target.value })} /></Field>
            <div className="field full"><span>Description</span><textarea rows="3" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></div>
            <div className="field full"><span>Milestones (one per line)</span><textarea rows="4" value={editing.milestones} onChange={(e) => setEditing({ ...editing, milestones: e.target.value })} /></div>
            <Field label="Status">
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option value="Active">Active</option><option value="Completed">Completed</option>
              </select>
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save project'}</button>
            </div>
          </form>
        </Modal>
      )}

      {reviewing && (
        <Modal title={`Feedback · ${reviewing.milestoneTitle}`} onClose={() => setReviewing(null)}>
          <div className="field"><span>Feedback for the team</span><textarea rows="4" value={feedback} onChange={(e) => setFeedback(e.target.value)} /></div>
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
            <button className="btn primary" onClick={saveFeedback}>Send feedback</button>
          </div>
        </Modal>
      )}
    </>
  );
}

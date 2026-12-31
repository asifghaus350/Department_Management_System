import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, Empty, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate, fileUrl } from '../../utils/format';
import '../../styles/portal.css';

export default function StudentProjects() {
  const { data, loading, error, reload } = useFetch('/api/student/projects');
  const [submitting, setSubmitting] = useState(null);
  const [form, setForm] = useState({ milestoneTitle: '', note: '', file: null });
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const projects = data || [];

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true); setMessage(''); setFormError('');
    try {
      const body = new FormData();
      body.append('milestoneTitle', form.milestoneTitle);
      body.append('note', form.note);
      if (form.file) body.append('file', form.file);
      await api.post(`/api/student/projects/${encodeURIComponent(submitting.projectId)}/submissions`, body, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setMessage('Submission sent to your guide');
      setSubmitting(null);
      setForm({ milestoneTitle: '', note: '', file: null });
      reload();
    } catch (err) {
      // Shown inside the open form, as an error (C4).
      setFormError(apiMessage(err, 'Could not submit work'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Projects" subtitle="Your team, guide, milestones and feedback" />
      <Alert type="success" message={message} onClose={() => setMessage('')} />

      {projects.length === 0 ? (
        <Card><Empty message="No projects are assigned to you yet" /></Card>
      ) : (
        <div className="notice-list">
          {projects.map((p) => (
            <Card key={p.projectId} className="notice-card">
              <div className="notice-top">
                <div>
                  <strong>{p.title}</strong>
                  <div className="muted-sm">{p.projectId} · {p.semesterId}</div>
                </div>
                <Badge tone={p.status === 'Completed' ? 'success' : 'primary'}>{p.status}</Badge>
              </div>
              {p.description && <p className="notice-content">{p.description}</p>}
              <div className="notice-meta">
                <span>Guide <strong>{p.guideName || p.guideId || 'Not assigned'}</strong></span>
                <span>Team <strong>{p.team.join(', ')}</strong></span>
              </div>

              <div className="pt-section-title" style={{ marginTop: 16 }}><h2>Milestones</h2><span>{p.milestones.length}</span></div>
              <div className="milestone-list">
                {p.milestones.length === 0 && <p className="muted-sm">No milestones defined.</p>}
                {p.milestones.map((m, i) => {
                  const subs = (p.submissions || []).filter((s) => s.milestoneTitle === m.title);
                  const latest = subs[0];
                  return (
                    <div key={i} className="milestone-row">
                      <div className="milestone-info">
                        <strong>{m.title}</strong>
                        {m.dueDate && <small>Due {fmtDate(m.dueDate)}</small>}
                        {m.description && <small>{m.description}</small>}
                      </div>
                      <div className="milestone-status">
                        {latest
                          ? <Badge tone={latest.status === 'Reviewed' ? 'success' : 'warning'}>{latest.status}</Badge>
                          : <Badge tone="neutral">Not submitted</Badge>}
                        {latest?.late && <Badge tone="danger">Late</Badge>}
                        {/* A reviewed milestone and a completed project are closed (the server refuses them). */}
                        {p.status !== 'Completed' && !subs.some((s) => s.status === 'Reviewed') && (
                          <button
                            className="btn small primary"
                            onClick={() => { setSubmitting(p); setFormError(''); setForm({ milestoneTitle: m.title, note: '', file: null }); }}
                          >{latest ? 'Resubmit' : 'Submit'}</button>
                        )}
                      </div>
                      {latest && (
                        <div className="milestone-sub">
                          <small>Submitted {fmtDate(latest.createdAt)} by {latest.submittedBy}</small>
                          {latest.note && <span>{latest.note}</span>}
                          {latest.file && <a href={fileUrl(latest.file)} target="_blank" rel="noreferrer">📎 {latest.fileName || 'View file'}</a>}
                          {latest.feedback && <div className="pt-hint info">Guide feedback: {latest.feedback}</div>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>
          ))}
        </div>
      )}

      {submitting && (
        <Modal title={`Submit · ${submitting.title}`} onClose={() => setSubmitting(null)}>
          <form onSubmit={submit}>
            <Alert type="error" message={formError} onClose={() => setFormError('')} />
            <Field label="Milestone">
              <select value={form.milestoneTitle} onChange={(e) => setForm({ ...form, milestoneTitle: e.target.value })}>
                {submitting.milestones.map((m, i) => <option key={i} value={m.title}>{m.title}</option>)}
              </select>
            </Field>
            <Field label="Note"><textarea rows="3" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Describe your submission…" /></Field>
            <Field label="File (optional)"><input type="file" onChange={(e) => setForm({ ...form, file: e.target.files?.[0] || null })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setSubmitting(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Submit work'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

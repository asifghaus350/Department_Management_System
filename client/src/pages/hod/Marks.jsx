import { useState } from 'react';
import api, { apiMessage, downloadFile } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';

export default function HodMarks() {
  const { data, loading, error, reload } = useFetch('/api/hod/marks');
  const semesters = useFetch('/api/semesters');
  const [reviewing, setReviewing] = useState(null);
  const [form, setForm] = useState({ action: 'Verified', comment: '' });
  const [publishSem, setPublishSem] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading || semesters.loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const review = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/hod/marks/verify', {
        subjectId: reviewing.subjectId,
        semesterId: reviewing.semesterId,
        ...form
      });
      setReviewing(null);
      setMessage(`Marksheet ${form.action.toLowerCase()}`);
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not review marksheet')); }
    finally { setBusy(false); }
  };

  const publish = async (value) => {
    if (!publishSem) return setErrorMessage('Select a semester first');
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/hod/results/publish', { semesterId: publishSem, publish: value });
      setMessage(`Internal results ${value ? 'published' : 'unpublished'}`);
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not publish internal results')); }
    finally { setBusy(false); }
  };

  const columns = [
    { key: 'subjectName', label: 'Subject' },
    { key: 'semesterId', label: 'Semester' },
    { key: 'section', label: 'Sec', render: (r) => r.section || '—' },
    { key: 'status', label: 'Marksheet', render: (r) => <Badge tone={r.status === 'Submitted' ? 'success' : r.status === 'Draft' ? 'warning' : 'neutral'}>{r.status}</Badge> },
    { key: 'entered', label: 'Entered', render: (r) => `${r.entered} students` },
    { key: 'blank', label: 'Blank', render: (r) => <Badge tone="neutral">{r.blank}</Badge> },
    { key: 'zero', label: 'Zero', render: (r) => <Badge tone="warning">{r.zero}</Badge> },
    { key: 'absent', label: 'Absent', render: (r) => <Badge tone="danger">{r.absent}</Badge> },
    { key: 'average', label: 'Avg %', render: (r) => `${r.average}%` },
    { key: 'lastReview', label: 'Last review', render: (r) => r.lastReview ? <Badge tone={r.lastReview.action === 'Verified' ? 'success' : 'warning'}>{r.lastReview.action}</Badge> : '—' },
    { key: 'internalPublished', label: 'Internal result', render: (r) => r.internalPublished ? <Badge tone="success">Published</Badge> : '—' },
    { key: 'actions', label: 'Actions', render: (r) => (
      <button className="btn small ghost" disabled={r.status !== 'Submitted'} onClick={() => { setReviewing(r); setForm({ action: 'Verified', comment: '' }); }}>Verify</button>
    ) }
  ];

  return (
    <>
      <PageHeader title="Internal exams & marks" subtitle="Verify marksheets, return with comments, publish internal results" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <div className="stat-grid three">
        <StatCard label="Submitted" value={data?.stats?.submitted} tone="primary" />
        <StatCard label="Missing marks" value={data?.stats?.missing} tone="rose" />
        <StatCard label="Returned" value={data?.stats?.returned} tone="amber" />
      </div>

      <Card className="form-card" style={{ marginBottom: 16 }}>
        <div className="card-title"><h2>Publish internal results</h2><span>University final result stays with college authority</span></div>
        <div className="form-grid two">
          <Field label="Semester">
            <select value={publishSem} onChange={(e) => setPublishSem(e.target.value)}>
              <option value="">Select semester</option>
              {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-actions">
          <button className="btn ghost" disabled={busy || !publishSem} onClick={() => publish(false)}>Unpublish</button>
          <button className="btn primary" disabled={busy || !publishSem} onClick={() => publish(true)}>Publish internal</button>
        </div>
      </Card>

      <div className="panel-toolbar">
        <span>Export follows your department permissions and selected filters</span>
        <div className="row-actions">
          <button type="button" className="btn small ghost" onClick={() => downloadFile('/api/hod/reports/export?type=marks', 'hod-marks.csv').catch((e) => setErrorMessage(apiMessage(e, 'Export failed')))}>Export marks</button>
          <button type="button" className="btn small ghost" onClick={() => downloadFile('/api/hod/reports/export?type=results', 'hod-results.csv').catch((e) => setErrorMessage(apiMessage(e, 'Export failed')))}>Export published results</button>
        </div>
      </div>
      <Card>
        <div className="card-title"><h2>Subject-wise marks</h2></div>
        <DataTable columns={columns} rows={data?.rows} empty="No subjects yet" />
      </Card>

      {reviewing && (
        <Modal title={`Verify · ${reviewing.subjectName}`} onClose={() => setReviewing(null)}>
          <form onSubmit={review} className="form-grid">
            <Field label="Decision">
              <select value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
                <option value="Verified">Verify marksheet</option>
                <option value="Returned">Return to faculty with comment</option>
              </select>
            </Field>
            <Field label="Comment"><textarea rows="3" value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save decision'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate, toInputDate } from '../../utils/format';

const EMPTY = {
  driveId: '', company: '', role: '', package: '', location: '', description: '',
  minPercentage: 0, courseIds: '', semesters: '', applicationDeadline: '', driveDate: '', status: 'Draft'
};

export default function AdminPlacements() {
  const [tab, setTab] = useState('drives');
  const drives = useFetch('/api/admin/placements');
  const applications = useFetch('/api/admin/placements/applications');
  const [editing, setEditing] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (drives.loading || applications.loading) return <Loading />;
  if (drives.error) return <ErrorBox message={drives.error} onRetry={drives.reload} />;

  const save = async (event) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const body = {
        ...editing,
        eligibility: {
          courseIds: String(editing.courseIds || '').split(',').map((s) => s.trim()).filter(Boolean),
          semesters: String(editing.semesters || '').split(',').map((s) => s.trim()).filter(Boolean),
          minPercentage: Number(editing.minPercentage) || 0
        }
      };
      delete body.courseIds; delete body.semesters; delete body.minPercentage;
      await api[editing._id ? 'put' : 'post'](editing._id ? `/api/admin/placements/${editing._id}` : '/api/admin/placements', body);
      setMessage('Placement drive saved');
      setEditing(null);
      drives.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save drive')); }
    finally { setBusy(false); }
  };

  const setStatus = async (app, status) => {
    try {
      await api.put(`/api/admin/placements/applications/${app._id}/status`, { status });
      setMessage(`Application marked ${status.toLowerCase()}`);
      applications.reload();
    } catch (err) { setError(apiMessage(err, 'Could not update application')); }
  };

  return (
    <>
      <PageHeader title="Placements" subtitle="Manage drives, eligibility and applications"
        action={<button className="btn primary" onClick={() => setEditing({ ...EMPTY })}>+ New drive</button>} />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <div className="tabs exam-tabs">
        <button className={tab === 'drives' ? 'active' : ''} onClick={() => setTab('drives')}>Drives</button>
        <button className={tab === 'applications' ? 'active' : ''} onClick={() => setTab('applications')}>Applications</button>
      </div>

      {tab === 'drives' && (
        <Card>
          <div className="card-title"><h2>Placement drives</h2><span>{drives.data?.length || 0}</span></div>
          <DataTable
            rows={drives.data}
            empty="No placement drives yet"
            columns={[
              { key: 'company', label: 'Company', render: (r) => <><strong>{r.company}</strong><div className="muted-sm">{r.role}</div></> },
              { key: 'package', label: 'Package', render: (r) => r.package || '—' },
              { key: 'deadline', label: 'Deadline', render: (r) => fmtDate(r.applicationDeadline) },
              { key: 'eligibility', label: 'Min %', render: (r) => r.eligibility?.minPercentage || 0 },
              { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Published' ? 'success' : 'neutral'}`}>{r.status}</span> },
              { key: 'actions', label: 'Actions', render: (r) => <div className="row-actions">
                <button className="btn small ghost" onClick={() => setEditing({
                  ...r,
                  courseIds: (r.eligibility?.courseIds || []).join(', '),
                  semesters: (r.eligibility?.semesters || []).join(', '),
                  minPercentage: r.eligibility?.minPercentage || 0,
                  applicationDeadline: toInputDate(r.applicationDeadline),
                  driveDate: toInputDate(r.driveDate)
                })}>Edit</button>
              </div> }
            ]}
          />
        </Card>
      )}

      {tab === 'applications' && (
        <Card>
          <div className="card-title"><h2>Applications</h2><span>{applications.data?.length || 0}</span></div>
          <DataTable
            rows={applications.data}
            empty="No applications yet"
            columns={[
              { key: 'rollno', label: 'Roll no' },
              { key: 'studentName', label: 'Student' },
              { key: 'driveId', label: 'Drive' },
              { key: 'status', label: 'Status', render: (r) => <span className="badge primary">{r.status}</span> },
              { key: 'appliedAt', label: 'Applied', render: (r) => fmtDate(r.appliedAt) },
              { key: 'actions', label: 'Decision', render: (r) => (
                <select value="" onChange={(e) => e.target.value && setStatus(r, e.target.value)}>
                  <option value="">Change…</option>
                  <option value="Shortlisted">Shortlist</option>
                  <option value="Interview">Interview</option>
                  <option value="Selected">Select</option>
                  <option value="Rejected">Reject</option>
                </select>
              ) }
            ]}
          />
        </Card>
      )}

      {editing && (
        <Modal title={editing._id ? 'Edit drive' : 'New drive'} onClose={() => setEditing(null)} width={680}>
          <form onSubmit={save} className="form-grid">
            <Field label="Drive ID"><input required value={editing.driveId} disabled={!!editing._id} onChange={(e) => setEditing({ ...editing, driveId: e.target.value })} /></Field>
            <Field label="Company"><input required value={editing.company} onChange={(e) => setEditing({ ...editing, company: e.target.value })} /></Field>
            <Field label="Role"><input required value={editing.role} onChange={(e) => setEditing({ ...editing, role: e.target.value })} /></Field>
            <Field label="Package"><input value={editing.package} onChange={(e) => setEditing({ ...editing, package: e.target.value })} placeholder="e.g. 8 LPA" /></Field>
            <Field label="Location"><input value={editing.location} onChange={(e) => setEditing({ ...editing, location: e.target.value })} /></Field>
            <Field label="Application deadline"><input type="date" required value={editing.applicationDeadline} onChange={(e) => setEditing({ ...editing, applicationDeadline: e.target.value })} /></Field>
            <Field label="Drive date"><input type="date" value={editing.driveDate} onChange={(e) => setEditing({ ...editing, driveDate: e.target.value })} /></Field>
            <Field label="Min percentage"><input type="number" min="0" max="100" value={editing.minPercentage} onChange={(e) => setEditing({ ...editing, minPercentage: e.target.value })} /></Field>
            <Field label="Eligible courses" hint="Comma separated"><input value={editing.courseIds} onChange={(e) => setEditing({ ...editing, courseIds: e.target.value })} placeholder="CS, IT" /></Field>
            <Field label="Eligible semesters" hint="Comma separated"><input value={editing.semesters} onChange={(e) => setEditing({ ...editing, semesters: e.target.value })} placeholder="BT1, BT2" /></Field>
            <div className="field full"><span>Description</span><textarea rows="3" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></div>
            <Field label="Status">
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option value="Draft">Draft</option><option value="Published">Published</option><option value="Closed">Closed</option>
              </select>
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save drive'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

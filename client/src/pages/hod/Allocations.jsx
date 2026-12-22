import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';
import { useAuthority } from '../../context/AuthorityContext.jsx';

const EMPTY = { facultyId: '', semesterId: '', section: '', subjectId: '', batch: '', labGroup: '', startDate: '' };

export default function HodAllocations() {
  const { hasPermission } = useAuthority();
  const canCreate = hasPermission('allocation.create');
  const canApprove = hasPermission('allocation.approve');
  const canTransfer = hasPermission('allocation.transfer');
  const canRevoke = hasPermission('allocation.revoke');
  const allocations = useFetch('/api/hod/allocations', {
    events: ['allocation.created', 'allocation.approved', 'allocation.revoked', 'allocation.updated',
      'sharedRequest.approved', 'sharedRequest.rejected']
  });
  const faculty = useFetch('/api/hod/allocation-options');
  const subjects = useFetch('/api/subjects');
  const semesters = useFetch('/api/semesters');
  const [editing, setEditing] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [form, setForm] = useState({ status: 'Approved', remark: '', startDate: '', endDate: '' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (allocations.loading || faculty.loading || subjects.loading || semesters.loading) return <Loading />;
  if (allocations.error) return <ErrorBox message={allocations.error} onRetry={allocations.reload} />;

  const create = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/api/hod/allocations', editing);
      setEditing(null);
      setMessage('Teaching allocation created');
      allocations.reload();
    } catch (err) { setError(apiMessage(err, 'Could not create allocation')); }
    finally { setBusy(false); }
  };

  const review = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.put(`/api/hod/allocations/${reviewing._id}/review`, form);
      setReviewing(null);
      setMessage('Allocation reviewed');
      allocations.reload();
    } catch (err) { setError(apiMessage(err, 'Could not review allocation')); }
    finally { setBusy(false); }
  };

  const columns = [
    { key: 'facultyName', label: 'Faculty' },
    { key: 'subjectName', label: 'Subject' },
    { key: 'semesterId', label: 'Semester' },
    { key: 'batch', label: 'Batch', render: (r) => r.batch || '—' },
    { key: 'section', label: 'Section', render: (r) => r.section || '—' },
    { key: 'labGroup', label: 'Lab group', render: (r) => r.labGroup || '—' },
    { key: 'startDate', label: 'Start date', render: (r) => r.startDate ? new Date(r.startDate).toLocaleDateString() : '—' },
    { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : r.status === 'Rejected' ? 'warning' : 'primary'}>{r.status}</Badge> },
    { key: 'actions', label: 'Actions', render: (r) => r.status === 'Proposed' && canApprove ? (
      <button className="btn small primary" onClick={() => { setReviewing(r); setForm({ status: 'Approved', remark: '', startDate: '' }); }}>Review</button>
    ) : r.status === 'Approved' && canTransfer ? (
      <button className="btn small ghost" onClick={() => { setReviewing(r); setForm({ status: 'Replaced', remark: 'Teacher changed', startDate: '' }); }}>Change teacher</button>
    ) : r.status === 'Approved' && canRevoke ? (
      <button className="btn small ghost" onClick={() => { setReviewing(r); setForm({ status: 'Revoked', remark: 'Allocation revoked', startDate: '' }); }}>Revoke</button>
    ) : '—' }
  ];

  return (
    <>
      <PageHeader
        title="Teaching allocation"
        subtitle="Who teaches which batch, section and subject"
        action={canCreate && <button className="btn primary" onClick={() => { setError(''); setEditing({ ...EMPTY }); }}>+ Allocate subject</button>}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <Card>
        <div className="card-title"><h2>Allocations</h2><span>{allocations.data?.length || 0} records</span></div>
        <DataTable columns={columns} rows={allocations.data} empty="No teaching allocations yet" />
      </Card>

      {editing && (
        <Modal title="Allocate subject to faculty" onClose={() => setEditing(null)} width={620}>
          <form onSubmit={create} className="form-grid">
            <Field label="Faculty">
              <select required value={editing.facultyId} onChange={(e) => setEditing({ ...editing, facultyId: e.target.value })}>
                <option value="">Select faculty</option>
                {(faculty.data?.faculty || []).map((f) => <option key={f.facultyId} value={f.facultyId}>{f.name} ({f.facultyId}) — {f.classes} class(es)</option>)}
              </select>
            </Field>
            <Field label="Subject">
              <select required value={editing.subjectId} onChange={(e) => setEditing({ ...editing, subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {(subjects.data || []).filter((s) => !editing.semesterId || s.semesterId === editing.semesterId).map((s) => {
                  const taken = (allocations.data || []).find(
                    (a) => a.status === 'Approved' && a.facultyId === editing.facultyId
                      && a.semesterId === editing.semesterId && a.section === editing.section
                      && a.labGroup === editing.labGroup && a.subjectId === s.subjectId
                  );
                  return <option key={s._id} value={s.subjectId} disabled={!!taken}>{s.name} ({s.subjectId}){taken ? ' — already assigned' : ''}</option>;
                })}
              </select>
            </Field>
            <Field label="Semester">
              <select required value={editing.semesterId} onChange={(e) => setEditing({ ...editing, semesterId: e.target.value })}>
                <option value="">Select semester</option>
                {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Batch"><input value={editing.batch} onChange={(e) => setEditing({ ...editing, batch: e.target.value })} placeholder="2025-29" /></Field>
            <Field label="Section"><input value={editing.section} onChange={(e) => setEditing({ ...editing, section: e.target.value })} placeholder="A" /></Field>
            <Field label="Lab group"><input value={editing.labGroup} onChange={(e) => setEditing({ ...editing, labGroup: e.target.value })} placeholder="G1" /></Field>
            <Field label="Start date"><input type="date" value={editing.startDate} onChange={(e) => setEditing({ ...editing, startDate: e.target.value })} /></Field>
            <Field label="End date"><input type="date" value={editing.endDate || ''} onChange={(e) => setEditing({ ...editing, endDate: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Create allocation'}</button>
            </div>
          </form>
        </Modal>
      )}

      {reviewing && (
        <Modal title={`Review · ${reviewing.facultyName} → ${reviewing.subjectName}`} onClose={() => setReviewing(null)}>
          <form onSubmit={review} className="form-grid">
            <Field label="Decision">
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {canApprove && <option value="Approved">Approve</option>}
                {canRevoke && <option value="Rejected">Reject</option>}
                {canTransfer && <option value="Replaced">Replace / end assignment</option>}
                {hasPermission('allocation.modify') && <option value="Returned">Return to department office</option>}
              </select>
            </Field>
            <Field label="Start date"><input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
            <Field label="End date (for replacement)"><input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
            <Field label="Remark"><textarea rows="3" value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} /></Field>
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

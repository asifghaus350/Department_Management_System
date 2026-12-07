import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

const GROUPS = [
  { key: 'sectionPending', label: 'Section not assigned' },
  { key: 'staffInvitations', label: 'Staff invitations' },
  { key: 'importRejections', label: 'Import rejected rows' },
  { key: 'profileCorrections', label: 'Profile corrections' },
  { key: 'actingExpiring', label: 'Acting roles expiring' }
];

export default function ActionableTasks({ initialKind }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('kind') || initialKind;
  const kind = GROUPS.some((g) => g.key === requested) ? requested : 'sectionPending';
  const { data, loading, error, reload } = useFetch(`/api/admin/actionable?kind=${kind}`);
  const [form, setForm] = useState({ section: 'A', labGroup: '', resolution: 'Corrected and re-checked by College Admin' });
  const [create, setCreate] = useState({
    identifier: '', name: '', role: kind === 'actingExpiring' ? 'hod' : 'faculty',
    departmentId: '', expiresAt: '', until: '', reason: ''
  });
  const [selected, setSelected] = useState([]);
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCreate((prev) => ({ ...prev, role: kind === 'actingExpiring' ? 'hod' : 'faculty' }));
  }, [kind]);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const raw = data.raw || [];
  const act = async (method, url, body, ok) => {
    setBusy(true); setIssue(''); setMessage('');
    try {
      await api.request({ method, url, data: body });
      setMessage(ok);
      setSelected([]);
      reload();
    } catch (err) { setIssue(apiMessage(err, 'Action failed')); }
    finally { setBusy(false); }
  };

  const columns = [
    { key: 'title', label: 'Item' },
    { key: 'detail', label: 'Details' },
    { key: 'status', label: 'Status' },
    { key: 'decisionAuthority', label: 'Decision authority' },
    { key: 'decisionBy', label: 'Decision by' },
    { key: 'enteredBy', label: 'Entered by' },
    {
      key: 'actions', label: 'Authorised action', render: (row) => {
        if (kind === 'sectionPending') {
          const student = raw.find((r) => r.rollno === row.reference);
          return (
            <div className="row-actions">
              <select value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} aria-label="Section">
                <option value="A">A</option><option value="B">B</option><option value="C">C</option>
              </select>
              <input value={form.labGroup} onChange={(e) => setForm({ ...form, labGroup: e.target.value })} placeholder="Lab (A1/A2)" aria-label="Lab group" />
              <button className="btn small primary" disabled={busy}
                onClick={() => act('put', `/api/admin/enrolments/${student?.rollno || row.reference}/section`,
                  { section: form.section, labGroup: form.labGroup, authority: 'College Admin', note: 'Section assigned from action list' },
                  `Section assigned to ${student?.rollno || row.reference}`)}>Assign section</button>
            </div>
          );
        }
        if (kind === 'staffInvitations') {
          return (
            <div className="row-actions">
              <button className="btn small primary" disabled={busy}
                onClick={() => act('put', `/api/admin/invitations/${row._id}/decision`, { decision: 'Approved', authority: 'College Admin' }, 'Invitation authorised')}>Authorise</button>
              <button className="btn small ghost" disabled={busy}
                onClick={() => act('put', `/api/admin/invitations/${row._id}/decision`, { decision: 'Revoked', note: 'Revoked from action list' }, 'Invitation revoked')}>Revoke</button>
            </div>
          );
        }
        if (kind === 'profileCorrections') {
          return (
            <div className="row-actions">
              <button className="btn small primary" disabled={busy}
                onClick={() => act('put', `/api/profile-requests/${row._id}/review`,
                  { status: 'approved', authority: 'College Admin', reviewNote: 'Verified from college admin action list' }, 'Correction approved')}>Approve</button>
              <button className="btn small ghost" disabled={busy}
                onClick={() => act('put', `/api/profile-requests/${row._id}/review`,
                  { status: 'rejected', authority: 'College Admin', reviewNote: 'Not supported by the submitted evidence' }, 'Correction rejected')}>Reject</button>
              <Link className="btn small ghost" to="/admin/profile-requests">Full details</Link>
            </div>
          );
        }
        if (kind === 'actingExpiring') {
          return (
            <button className="btn small ghost" disabled={busy}
              onClick={() => act('put', `/api/admin/acting-assignments/${row._id}/decision`, { decision: 'Revoked', note: 'Revoked from action list' }, 'Acting assignment revoked')}>Revoke</button>
          );
        }
        return <span className="muted-sm">—</span>;
      }
    }
  ];

  return (
    <>
      <PageHeader title="Actionable tasks" subtitle={`${data.collegeId || 'MAIN'} · every action records decision authority and system entry`} />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

      <div className="action-tabs">
        {GROUPS.map((group) => (
          <button key={group.key} className={`pt-chip ${kind === group.key ? 'active' : ''}`}
            onClick={() => { setParams({ kind: group.key }); setMessage(''); setIssue(''); }}>
            {group.label} <strong>{data.counts?.[group.key] ?? 0}</strong>
          </button>
        ))}
      </div>

      {(kind === 'staffInvitations' || kind === 'actingExpiring') && (
        <div className="action-tools create-tools">
          <Field label="Account ID"><input value={create.identifier} onChange={(e) => setCreate({ ...create, identifier: e.target.value })} placeholder="FT1 / HD1 / EC1" /></Field>
          <Field label="Name"><input value={create.name} onChange={(e) => setCreate({ ...create, name: e.target.value })} placeholder="Person name" /></Field>
          <Field label="Role">
            <select value={create.role} onChange={(e) => setCreate({ ...create, role: e.target.value })}>
              {(kind === 'actingExpiring' ? ['hod', 'dean', 'examCell'] : ['faculty', 'hod', 'dean', 'examCell', 'admin'])
                .map((role) => <option key={role}>{role}</option>)}
            </select>
          </Field>
          <Field label="Department"><input value={create.departmentId} onChange={(e) => setCreate({ ...create, departmentId: e.target.value })} placeholder="CSE" /></Field>
          <Field label={kind === 'actingExpiring' ? 'Valid until' : 'Expires on'}>
            <input type="date" value={kind === 'actingExpiring' ? create.until : create.expiresAt}
              onChange={(e) => setCreate({ ...create, [kind === 'actingExpiring' ? 'until' : 'expiresAt']: e.target.value })} />
          </Field>
          <Field label="Reason / note"><input value={create.reason} onChange={(e) => setCreate({ ...create, reason: e.target.value })} placeholder="Why this authority is needed" /></Field>
          <button className="btn primary" disabled={busy || !create.identifier || !(kind === 'actingExpiring' ? create.until : true)} onClick={() => {
            const url = kind === 'actingExpiring' ? '/api/admin/acting-assignments' : '/api/admin/invitations';
            const body = kind === 'actingExpiring'
              ? { ...create, authority: 'College Admin' }
              : { ...create, authority: 'College Admin', note: create.reason, expiresAt: create.expiresAt ? new Date(create.expiresAt).toISOString() : null };
            act('post', url, body, kind === 'actingExpiring' ? 'Acting assignment created' : 'Invitation created');
          }}>Create {kind === 'actingExpiring' ? 'assignment' : 'invitation'}</button>
        </div>
      )}

      {kind === 'importRejections' && (
        <div className="action-tools">
          <Field label="Resolution note">
            <input value={form.resolution} onChange={(e) => setForm({ ...form, resolution: e.target.value })} />
          </Field>
          <button className="btn primary" disabled={busy || !selected.length} onClick={async () => {
            setBusy(true); setIssue(''); setMessage('');
            try {
              const rows = raw.flatMap((b) => b.rejectedRows.map((r) => ({ id: String(r._id), batchId: b._id })));
              const byBatch = {};
              rows.filter((r) => selected.includes(r.id)).forEach((r) => { (byBatch[r.batchId] ||= []).push(r.id); });
              for (const [batchId, rowIds] of Object.entries(byBatch)) {
                await api.put(`/api/admin/imports/${batchId}/resolve`, { rowIds, resolution: form.resolution, authority: 'College Admin' });
              }
              setMessage(`${selected.length} rejected row(s) resolved`);
              setSelected([]);
              reload();
            } catch (err) { setIssue(apiMessage(err, 'Could not resolve rows')); }
            finally { setBusy(false); }
          }}>
            Resolve selected rows
          </button>
        </div>
      )}

      <DataTable
        columns={[
          ...(kind === 'importRejections' ? [{
            key: 'pick', label: '', render: (row) => (
              <input type="checkbox" checked={selected.includes(String(row._id))}
                onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, String(row._id)] : prev.filter((id) => id !== String(row._id)))} />
            )
          }] : []),
          ...columns
        ]}
        rows={kind === 'importRejections'
          ? raw.flatMap((batch) => batch.rejectedRows.map((r) => ({
            ...r,
            title: `${batch.fileName || batch.reference} · row ${r.row}`,
            detail: r.reason,
            status: batch.status,
            decisionAuthority: 'College Admin',
            decisionBy: batch.uploadedBy,
            enteredBy: batch.uploadedBy
          })))
          : data.rows || []}
        empty={`No ${GROUPS.find((g) => g.key === kind)?.label.toLowerCase()} right now`}
      />
    </>
  );
}

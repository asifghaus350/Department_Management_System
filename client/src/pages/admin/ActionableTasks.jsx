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
  { key: 'actingPending', label: 'Acting roles awaiting approval' },
  { key: 'actingExpiring', label: 'Acting roles expiring' }
];

// Sections configured in college setup for the student's course, falling back
// to all configured sections when none name a department. Archived sections are
// only offered if nothing active is configured.
function sectionOptions(sections, student) {
  const rows = Array.isArray(sections) ? sections : [];
  const forCourse = rows.filter((s) => !s.departmentId || s.departmentId === student?.courseId);
  const preferred = forCourse.length ? forCourse : rows;
  const active = preferred.filter((s) => s.status !== 'Archived');
  const codes = (active.length ? active : preferred)
    .map((s) => String(s.code || '').trim()).filter(Boolean);
  return [...new Set(codes)];
}

const isActingKind = (kind) => kind === 'actingPending' || kind === 'actingExpiring';

export default function ActionableTasks({ initialKind }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('kind') || initialKind;
  const kind = GROUPS.some((g) => g.key === requested) ? requested : 'sectionPending';
  const { data, loading, error, reload } = useFetch(`/api/admin/actionable?kind=${kind}`);
  const configured = useFetch('/api/admin/setup/sections', { enabled: kind === 'sectionPending' });
  const [form, setForm] = useState({ resolution: 'Corrected and re-checked by College Admin' });
  const [sectionByRollno, setSectionByRollno] = useState({});
  const [labByRollno, setLabByRollno] = useState({});
  const [create, setCreate] = useState({
    identifier: '', name: '', role: isActingKind(kind) ? 'hod' : 'faculty',
    departmentId: '', schoolId: '', expiresAt: '', until: '', reason: ''
  });
  const [selected, setSelected] = useState([]);
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCreate((prev) => ({ ...prev, role: isActingKind(kind) ? 'hod' : 'faculty' }));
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
          const rollno = student?.rollno || row.reference;
          const options = sectionOptions(configured.data, student);
          const section = sectionByRollno[rollno] ?? options[0] ?? '';
          const labGroup = labByRollno[rollno] ?? '';
          const setSection = (value) => setSectionByRollno((prev) => ({ ...prev, [rollno]: value }));
          const setLab = (value) => setLabByRollno((prev) => ({ ...prev, [rollno]: value }));
          const validSection = Boolean(section.trim()) && (!options.length || options.includes(section));
          return (
            <div className="row-actions">
              {options.length ? (
                <select value={section} onChange={(e) => setSection(e.target.value)} aria-label="Section">
                  {!options.includes(section) && <option value={section}>{section}</option>}
                  {options.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              ) : (
                <input value={section} onChange={(e) => setSection(e.target.value)} placeholder="Section" aria-label="Section" />
              )}
              <input value={labGroup} onChange={(e) => setLab(e.target.value)} placeholder="Lab group (optional)" aria-label="Lab group" />
              <button className="btn small primary" disabled={busy || !validSection}
                onClick={() => act('put', `/api/admin/enrolments/${rollno}/placement`,
                  { section: section.trim(), labGroup: labGroup.trim(), authority: 'College Admin', note: 'Section assigned from action list' },
                  `Section assigned to ${rollno}`)}>Assign section</button>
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
        if (kind === 'actingPending') {
          return (
            <div className="row-actions">
              {row.status === 'Pending Approval' && (
                <button className="btn small primary" disabled={busy}
                  onClick={() => act('put', `/api/admin/acting-assignments/${row._id}/decision`, { decision: 'Approved', authority: 'College Admin' }, 'Acting assignment approved; the appointee must now accept it')}>Approve</button>
              )}
              <button className="btn small ghost" disabled={busy}
                onClick={() => act('put', `/api/admin/acting-assignments/${row._id}/decision`, { decision: 'Revoked', note: 'Revoked from action list' }, 'Acting assignment revoked')}>Revoke</button>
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
      {kind === 'sectionPending' && <Alert type="error" message={configured.error} />}

      <div className="action-tabs">
        {GROUPS.map((group) => (
          <button key={group.key} className={`pt-chip ${kind === group.key ? 'active' : ''}`}
            onClick={() => { setParams({ kind: group.key }); setMessage(''); setIssue(''); }}>
            {group.label} <strong>{data.counts?.[group.key] ?? 0}</strong>
          </button>
        ))}
      </div>

      {(kind === 'staffInvitations' || isActingKind(kind)) && (
        <div className="action-tools create-tools">
          <Field label="Account ID"><input value={create.identifier} onChange={(e) => setCreate({ ...create, identifier: e.target.value })} placeholder="FT1 / HD1 / EC1" /></Field>
          <Field label="Name"><input value={create.name} onChange={(e) => setCreate({ ...create, name: e.target.value })} placeholder="Person name" /></Field>
          <Field label="Role">
            <select value={create.role} onChange={(e) => setCreate({ ...create, role: e.target.value })}>
              {(isActingKind(kind) ? ['hod', 'dean', 'examCell'] : ['faculty', 'hod', 'dean', 'examCell', 'admin'])
                .map((role) => <option key={role}>{role}</option>)}
            </select>
          </Field>
          {create.role === 'dean' && isActingKind(kind)
            ? <Field label="School"><input value={create.schoolId} onChange={(e) => setCreate({ ...create, schoolId: e.target.value })} placeholder="ENG" /></Field>
            : <Field label="Department"><input value={create.departmentId} onChange={(e) => setCreate({ ...create, departmentId: e.target.value })} placeholder="CSE" /></Field>}
          <Field label={isActingKind(kind) ? 'Valid until' : 'Expires on'}>
            <input type="date" value={isActingKind(kind) ? create.until : create.expiresAt}
              onChange={(e) => setCreate({ ...create, [isActingKind(kind) ? 'until' : 'expiresAt']: e.target.value })} />
          </Field>
          <Field label="Reason / note"><input value={create.reason} onChange={(e) => setCreate({ ...create, reason: e.target.value })} placeholder="Why this authority is needed" /></Field>
          <button className="btn primary" disabled={busy || !create.identifier || !(isActingKind(kind) ? create.until : true)} onClick={() => {
            const url = isActingKind(kind) ? '/api/admin/acting-assignments' : '/api/admin/invitations';
            const body = isActingKind(kind)
              ? { ...create, authority: 'College Admin' }
              : { ...create, authority: 'College Admin', note: create.reason, expiresAt: create.expiresAt ? new Date(create.expiresAt).toISOString() : null };
            act('post', url, body, isActingKind(kind) ? 'Acting assignment created; approve it under "Acting roles awaiting approval"' : 'Invitation created');
          }}>Create {isActingKind(kind) ? 'assignment' : 'invitation'}</button>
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

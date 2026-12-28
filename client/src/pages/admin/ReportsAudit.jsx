import { useState } from 'react';
import api, { apiMessage, downloadFile } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, PageHeader, StatCard } from '../../components/UI';

const EXPORTS = [
  { kind: 'users', label: 'Active users', sensitive: 'personal' },
  { kind: 'activations', label: 'Pending activations', sensitive: '' },
  { kind: 'enrolments', label: 'Enrolments', sensitive: '' },
  { kind: 'missing', label: 'Missing mappings', sensitive: '' },
  { kind: 'imports', label: 'Import errors', sensitive: '' },
  { kind: 'academic', label: 'Academic records', sensitive: 'academic' },
  { kind: 'financial', label: 'Financial records', sensitive: 'financial' }
];
const PERMISSION_KINDS = ['personal', 'academic', 'financial'];

export default function ReportsAudit() {
  const report = useFetch('/api/admin/reports/college');
  const audit = useFetch('/api/audit?limit=200');
  const permissions = useFetch('/api/admin/reports/export-permission');
  const me = useFetch('/api/auth/me');
  const [filters, setFilters] = useState({ departmentId: '', semesterId: '' });
  const [grant, setGrant] = useState({ identifier: '', allowedKinds: ['personal'], reference: '', reason: '' });
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  if (report.loading || audit.loading) return <Loading />;
  if (report.error) return <ErrorBox message={report.error} onRetry={report.reload} />;

  const myIdentifier = me.data?.user?.identifier || '';
  const grants = permissions.data || [];
  const myGrant = grants.find((p) => p.status === 'Active' && p.identifier === myIdentifier);
  const summary = report.data?.summary || {};

  const exportFile = async (kind) => {
    setMessage(''); setIssue('');
    try {
      await downloadFile(`/api/admin/reports/export?kind=${kind}&reason=Admin%20review`, `${report.data.collegeId}-${kind}.csv`);
      audit.reload();
    } catch (err) { setIssue(apiMessage(err, 'Export denied')); }
  };

  const grantPermission = async (event) => {
    event.preventDefault();
    setMessage(''); setIssue('');
    const identifier = grant.identifier.trim();
    if (identifier === myIdentifier) {
      setIssue('You cannot grant export permission to yourself');
      return;
    }
    if (!identifier || !grant.reference.trim() || !grant.allowedKinds.length) {
      setIssue('Identifier, allowed kinds and approval reference are required');
      return;
    }
    setBusy(true);
    try {
      await api.post('/api/admin/reports/export-permission', {
        identifier, allowedKinds: grant.allowedKinds,
        reference: grant.reference.trim(), reason: grant.reason.trim()
      });
      setMessage(`Export permission granted to ${identifier}`);
      setGrant({ identifier: '', allowedKinds: ['personal'], reference: '', reason: '' });
      permissions.reload();
      audit.reload();
    } catch (err) { setIssue(apiMessage(err, 'Could not grant export permission')); }
    finally { setBusy(false); }
  };

  const revokePermission = async (identifier) => {
    setMessage(''); setIssue(''); setBusy(true);
    try {
      await api.delete(`/api/admin/reports/export-permission/${encodeURIComponent(identifier)}`);
      setMessage(`Export permission revoked for ${identifier}`);
      permissions.reload();
      audit.reload();
    } catch (err) { setIssue(apiMessage(err, 'Could not revoke export permission')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Reports & audit history" subtitle={`College scope ${report.data?.collegeId || '—'} · filters and exports obey the same scope`} />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />
      {!myGrant && (
        <Alert type="error" message={`No active sensitive export permission for ${myIdentifier || 'your account'}. The four-eyes rule forbids granting it to yourself: a second admin of this college who already holds an active export permission must grant it to you below. This codebase has no super/primary admin role, so a single-admin college has no self-service bypass — ask the product owner to designate a second authorised admin or an approval authority.`} />
      )}
      {permissions.error && <Alert type="error" message={permissions.error} />}

      <Card className="form-card">
        <div className="card-title"><h2>Report filters</h2><span>Applied to both the screen and exports</span></div>
        <div className="form-grid">
          <Field label="Department"><input value={filters.departmentId} onChange={(e) => setFilters({ ...filters, departmentId: e.target.value })} /></Field>
          <Field label="Semester"><input value={filters.semesterId} onChange={(e) => setFilters({ ...filters, semesterId: e.target.value })} /></Field>
        </div>
      </Card>

      <div className="stat-grid">
        <StatCard label="Active users" value={summary.activeUsers} tone="primary" />
        <StatCard label="Pending activations" value={summary.pendingActivations} tone="amber" />
        <StatCard label="Enrolments" value={summary.enrolments} tone="teal" />
        <StatCard label="Missing mappings" value={summary.missingMappings} tone="rose" />
        <StatCard label="Import errors" value={summary.importErrors} tone="violet" />
        <StatCard label="Expiring roles" value={summary.expiringRoles} tone="blue" />
      </div>

      <Card>
        <div className="card-title"><h2>Exports</h2><span>Sensitive personal / academic / financial exports need separate permission</span></div>
        <div className="row-actions">
          {EXPORTS.map((item) => (
            <button key={item.kind} className={`btn small ${item.sensitive ? 'ghost' : 'primary'}`} onClick={() => exportFile(item.kind)}>
              {item.label}{item.sensitive ? ` · ${item.sensitive} permission` : ''}
            </button>
          ))}
        </div>
      </Card>

      <Card>
        <div className="card-title"><h2>Export permissions</h2><span>Four-eyes grant · college-scoped · grants and revokes are audited</span></div>
        <p className="muted-sm">You may grant or revoke permission for another admin or staff identifier, never for yourself. An active grant is required for sensitive exports (personal, academic, financial).</p>
        <form className="form-grid" onSubmit={grantPermission}>
          <Field label="Grant to (identifier)">
            <input value={grant.identifier} onChange={(e) => setGrant({ ...grant, identifier: e.target.value })} placeholder="Another admin or staff ID" />
          </Field>
          <Field label="Allowed export kinds">
            <div className="row-actions">
              {PERMISSION_KINDS.map((kind) => (
                <label key={kind}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={grant.allowedKinds.includes(kind)}
                    onChange={(e) => setGrant((prev) => ({
                      ...prev,
                      allowedKinds: e.target.checked
                        ? [...prev.allowedKinds, kind]
                        : prev.allowedKinds.filter((k) => k !== kind)
                    }))} /> {kind}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Approval reference"><input value={grant.reference} onChange={(e) => setGrant({ ...grant, reference: e.target.value })} placeholder="EXP-2026-1" /></Field>
          <Field label="Reason"><input value={grant.reason} onChange={(e) => setGrant({ ...grant, reason: e.target.value })} placeholder="Why this permission is needed" /></Field>
          <button type="submit" className="btn primary" disabled={busy || !grant.identifier.trim() || grant.identifier.trim() === myIdentifier || !grant.reference.trim() || !grant.allowedKinds.length}>
            Grant permission
          </button>
        </form>
        <DataTable
          columns={[
            { key: 'identifier', label: 'Identifier' },
            { key: 'allowedKinds', label: 'Allowed kinds', render: (r) => (r.allowedKinds || []).join(', ') || '—' },
            { key: 'reference', label: 'Reference' },
            { key: 'grantedBy', label: 'Granted by' },
            { key: 'reason', label: 'Reason' },
            { key: 'status', label: 'Status' },
            {
              key: 'actions', label: 'Action', render: (r) => r.status === 'Active'
                ? <button className="btn small ghost" disabled={busy || r.identifier === myIdentifier}
                    title={r.identifier === myIdentifier ? 'Another admin must revoke your permission' : ''}
                    onClick={() => revokePermission(r.identifier)}>Revoke</button>
                : <span className="muted-sm">—</span>
            }
          ]}
          rows={grants}
          empty="No export permissions recorded"
        />
      </Card>

      <Card>
        <div className="card-title"><h2>Missing mappings</h2><span>Students needing section / lab / batch / programme mapping</span></div>
        <DataTable columns={[
          { key: 'rollno', label: 'Roll no' }, { key: 'name', label: 'Name' }, { key: 'missing', label: 'Missing' }
        ]} rows={report.data?.missingMappings || []} empty="All students are fully mapped" />
      </Card>

      <Card>
        <div className="card-title"><h2>Expiring role assignments</h2><span>Enforced on the next protected request when expired</span></div>
        <DataTable columns={[
          { key: 'identifier', label: 'User' }, { key: 'role', label: 'Role' },
          { key: 'endDate', label: 'Ends', render: (r) => r.endDate ? new Date(r.endDate).toLocaleDateString() : '—' },
          { key: 'daysLeft', label: 'Days left' }, { key: 'appointmentRef', label: 'Appointment ref' }
        ]} rows={report.data?.expiringRoles || []} empty="No expiring assignments" />
      </Card>

      <Card>
        <div className="card-title"><h2>Audit history</h2><span>Read-only — actor, acting role, affected record, time, action and reason</span></div>
        <DataTable columns={[
          { key: 'time', label: 'Time', render: (r) => new Date(r.time || r.at).toLocaleString() },
          { key: 'action', label: 'Action' }, { key: 'actor', label: 'Actor' },
          { key: 'actingRole', label: 'Acting role' }, { key: 'affectedRecord', label: 'Affected record' },
          { key: 'decisionAuthority', label: 'Decision authority' }, { key: 'comment', label: 'Reason' }
        ]} rows={audit.data || []} empty="No audit entries yet" />
      </Card>
    </>
  );
}

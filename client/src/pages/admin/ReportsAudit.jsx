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

export default function ReportsAudit() {
  const report = useFetch('/api/admin/reports/college');
  const audit = useFetch('/api/audit?limit=200');
  const [filters, setFilters] = useState({ departmentId: '', semesterId: '' });
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');

  if (report.loading || audit.loading) return <Loading />;
  if (report.error) return <ErrorBox message={report.error} onRetry={report.reload} />;

  const summary = report.data?.summary || {};
  const exportFile = async (kind) => {
    setMessage(''); setIssue('');
    try {
      await downloadFile(`/api/admin/reports/export?kind=${kind}&reason=Admin%20review`, `${report.data.collegeId}-${kind}.csv`);
      audit.reload();
    } catch (err) { setIssue(apiMessage(err, 'Export denied')); }
  };

  return (
    <>
      <PageHeader title="Reports & audit history" subtitle={`College scope ${report.data?.collegeId || '—'} · filters and exports obey the same scope`} />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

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

import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { Card, DataTable, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';

const REPORTS = [
  ['workload', 'Faculty workload'],
  ['pending', 'Pending approvals'],
  ['attendance', 'Attendance summary'],
  ['resources', 'Shared resource usage'],
  ['results', 'Result progress']
];

export default function DeanReports() {
  const [departmentId, setDepartmentId] = useState('');
  const departments = useFetch('/api/dean/departments');
  const permissions = useFetch('/api/dean/permissions');
  const audit = useFetch('/api/dean/audit');

  if (departments.loading || permissions.loading) return <Loading />;
  if (departments.error) return <ErrorBox message={departments.error} />;

  const canExport = permissions.data?.export !== false;
  const query = new URLSearchParams(departmentId ? { departmentId } : {}).toString();

  return (
    <>
      <PageHeader title="School reports" subtitle="Same filters apply on screen and export" />
      <div className="stat-grid four">
        <StatCard label="View" value={permissions.data?.view === false ? 'Denied' : 'Allowed'} tone="primary" />
        <StatCard label="Approve" value={permissions.data?.approve === false ? 'Denied' : 'Allowed'} tone="violet" />
        <StatCard label="Publish" value={permissions.data?.publish ? 'Allowed' : 'Denied'} tone="amber" />
        <StatCard label="Export" value={canExport ? 'Allowed' : 'Denied'} tone="teal" />
      </div>

      <Card className="form-card" style={{ marginBottom: 16 }}>
        <label className="field"><span>Department filter</span>
          <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All departments</option>
            {(departments.data || []).map((d) => <option key={d.courseId} value={d.courseId}>{d.name}</option>)}
          </select>
        </label>
      </Card>

      <div className="assignment-list">
        {REPORTS.map(([key, label]) => (
          <Card key={key} className="assignment-card">
            <div className="assignment-top">
              <div><h3>{label}</h3></div>
              {canExport ? <a className="btn small primary" href={`/api/dean/reports/export?type=${key}&${query}`}>Export CSV</a> : <span className="badge warning">Export not permitted</span>}
            </div>
          </Card>
        ))}
      </div>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>Audit history</h2><span>Actor, role, date, comment and status change</span></div>
        <DataTable
          columns={[
            { key: 'at', label: 'Date', render: (r) => new Date(r.at).toLocaleString() },
            { key: 'actor', label: 'Actor' },
            { key: 'role', label: 'Role' },
            { key: 'action', label: 'Action' },
            { key: 'entityType', label: 'Entity' },
            { key: 'fromStatus', label: 'From', render: (r) => r.fromStatus || '—' },
            { key: 'toStatus', label: 'To', render: (r) => r.toStatus || '—' },
            { key: 'comment', label: 'Comment', render: (r) => r.comment || '—' }
          ]}
          rows={audit.data}
          empty="No audit events"
        />
      </Card>
    </>
  );
}

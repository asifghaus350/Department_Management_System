import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Badge, Card, DataTable, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';
import AcademicAlerts from '../../components/AcademicAlerts';

export default function DeanDashboard() {
  const { data, loading, error, reload } = useFetch('/api/dean/dashboard', {
    events: ['sharedRequest.created', 'sharedRequest.recommended', 'sharedRequest.approved',
      'sharedRequest.rejected', 'allocation.approved', 'result.published', 'marks.updated',
      'student.updated', 'faculty.updated', 'department.updated', 'notice.published', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { school = {}, term = '', queue = [], departments = [], stats = {}, drilldown = {} } = data;

  return (
    <>
      <PageHeader title="Dean dashboard" subtitle={`${school.name || school.schoolId} · ${term}`} />
      <div className="stat-grid">
        <Link className="stat-link" to={drilldown.shared || '/dean/shared-requests'}><StatCard label="Departments" value={stats.departments} tone="primary" /></Link>
        <Link className="stat-link" to="/dean/departments"><StatCard label="Students" value={stats.students} tone="violet" /></Link>
        <Link className="stat-link" to="/dean/reports"><StatCard label="Faculty" value={stats.faculty} tone="teal" /></Link>
        <Link className="stat-link" to={drilldown.results || '/dean/results'}><StatCard label="Pending my decision" value={stats.pendingDecisions} tone="rose" /></Link>
        <Link className="stat-link" to="/dean/academics"><StatCard label="Pending registers" value={stats.pendingRegisters} tone="amber" /></Link>
        <Link className="stat-link" to="/dean/reports"><StatCard label="Unassigned subjects" value={stats.unassigned} tone="blue" /></Link>
      </div>
      <div className="pt-section-title"><h2>Attendance follow-up</h2><span>School-wide, from the academic reports</span></div>
      <AcademicAlerts basePath="/dean" />

      <Card>
        <div className="card-title"><h2>Mere decision ka intezar</h2><span>{queue.length} requests</span></div>
        <DataTable
          columns={[
            { key: 'type', label: 'Type', render: (r) => <Badge tone="primary">{r.type}</Badge> },
            { key: 'department', label: 'Department' },
            { key: 'hod', label: 'HOD' },
            { key: 'reason', label: 'Reason' },
            { key: 'submittedAt', label: 'Submitted', render: (r) => new Date(r.submittedAt).toLocaleDateString() },
            { key: 'expected', label: 'Expected decision' },
            { key: 'actions', label: '', render: (r) => <Link className="btn small primary" to={r.path}>Open</Link> }
          ]}
          rows={queue}
          empty="Nothing is waiting for your decision"
        />
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title">
          <h2>Department-wise summary</h2>
          <span>School avg workload {stats.schoolWorkload} · result progress {stats.schoolResultProgress}%</span>
        </div>
        <DataTable
          columns={[
            { key: 'name', label: 'Department' },
            { key: 'hod', label: 'HOD' },
            { key: 'activeBatches', label: 'Batches' },
            { key: 'unassigned', label: 'Unassigned' },
            { key: 'workload', label: 'Avg workload', render: (r) => r.workload },
            { key: 'pendingRegisters', label: 'Pending registers' },
            { key: 'resultProgress', label: 'Result progress', render: (r) => `${r.resultProgress}%` }
          ]}
          rows={departments}
          empty="No departments mapped to this school"
        />
      </Card>
    </>
  );
}

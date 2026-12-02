import useFetch from '../../api/useFetch';
import { Badge, Card, DataTable, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';

export default function DeanAcademics() {
  const { data, loading, error, reload } = useFetch('/api/dean/academics');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const totalStudents = (data || []).reduce((n, r) => n + r.students, 0);
  const totalSubmitted = (data || []).reduce((n, r) => n + r.marksSubmitted, 0);

  return (
    <>
      <PageHeader title="Academics overview" subtitle="Attendance, exams and result publication by department" />
      <div className="stat-grid four">
        <StatCard label="Students (weighted base)" value={totalStudents} tone="primary" />
        <StatCard label="Marks submitted" value={totalSubmitted} tone="teal" />
        <StatCard label="Departments" value={data?.length || 0} tone="violet" />
        <StatCard label="Pending registers" value={(data || []).reduce((n, r) => n + r.pendingRegisters, 0)} tone="rose" />
      </div>
      <Card>
        <div className="card-title"><h2>Department progress</h2><span>Classes conducted and registers submitted are tracked separately by HOD</span></div>
        <DataTable
          columns={[
            { key: 'name', label: 'Department' },
            { key: 'subjects', label: 'Subjects' },
            { key: 'classesConducted', label: 'Classes conducted' },
            { key: 'registersSubmitted', label: 'Registers submitted' },
            { key: 'pendingRegisters', label: 'Pending registers' },
            { key: 'attendanceShortage', label: 'Shortage (<75%)' },
            { key: 'marksSubmitted', label: 'Marks submitted' },
            { key: 'resultStatus', label: 'Result status', render: (r) => <Badge tone={r.resultStatus === 'Approved' || r.resultStatus === 'Published' ? 'success' : 'primary'}>{r.resultStatus}</Badge> }
          ]}
          rows={data}
          empty="No academic data"
        />
      </Card>
    </>
  );
}

import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { Badge, Card, DataTable, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';

export default function HodResults() {
  const semesters = useFetch('/api/semesters');
  const [semesterId, setSemesterId] = useState('');
  const results = useFetch(`/api/results/department${semesterId ? `?semesterId=${semesterId}` : ''}`);

  if (semesters.loading) return <Loading />;
  if (results.loading) return <Loading />;
  if (results.error) return <ErrorBox message={results.error} onRetry={results.reload} />;

  const { summary = {}, subjectRows = [], topStudents = [], atRiskStudents = [] } = results.data || {};

  return (
    <>
      <PageHeader
        title="Department results"
        subtitle="Performance across subjects and students"
        action={
          <select style={{ width: 220 }} value={semesterId} onChange={(e) => setSemesterId(e.target.value)}>
            <option value="">All semesters</option>
            {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
          </select>
        }
      />
      <div className="stat-grid">
        <StatCard label="Students" value={summary.students} tone="primary" />
        <StatCard label="Subjects" value={summary.subjects} tone="violet" />
        <StatCard label="Pass percentage" value={`${summary.passPercent ?? 0}%`} tone="teal" />
        <StatCard label="Average marks" value={`${summary.average ?? 0}%`} tone="amber" />
        <StatCard label="Appeared" value={summary.appeared} tone="blue" />
        <StatCard label="At risk" value={summary.atRisk} tone="rose" />
      </div>

      <Card>
        <div className="card-title"><h2>Subject-wise performance</h2><span>{subjectRows.length} subjects</span></div>
        <DataTable
          columns={[
            { key: 'name', label: 'Subject' },
            { key: 'semesterId', label: 'Semester' },
            { key: 'facultyName', label: 'Faculty' },
            { key: 'appeared', label: 'Appeared' },
            { key: 'passed', label: 'Passed' },
            { key: 'passPercent', label: 'Pass %', render: (r) => `${r.passPercent}%` },
            { key: 'average', label: 'Avg %', render: (r) => `${r.average}%` },
            { key: 'status', label: 'Marks', render: (r) => <Badge tone={r.status === 'Submitted' ? 'success' : 'warning'}>{r.status}</Badge> }
          ]}
          rows={subjectRows}
          empty="No subject results yet"
        />
      </Card>

      <div className="grid-2">
        <Card>
          <div className="card-title"><h2>Top students</h2></div>
          <DataTable
            columns={[
              { key: 'name', label: 'Student' },
              { key: 'rollno', label: 'Roll no' },
              { key: 'percentage', label: 'Average %', render: (r) => `${r.percentage}%` },
              { key: 'sgpa', label: 'SGPA', render: (r) => r.sgpa ?? '—' }
            ]}
            rows={topStudents}
            empty="No results yet"
          />
        </Card>
        <Card>
          <div className="card-title"><h2>At-risk students</h2><span>Need attention</span></div>
          <DataTable
            columns={[
              { key: 'name', label: 'Student' },
              { key: 'rollno', label: 'Roll no' },
              { key: 'failed', label: 'Failures', render: (r) => <Badge tone="warning">{r.failed}</Badge> },
              { key: 'percentage', label: 'Average %', render: (r) => `${r.percentage}%` }
            ]}
            rows={atRiskStudents}
            empty="No at-risk students"
          />
        </Card>
      </div>
    </>
  );
}

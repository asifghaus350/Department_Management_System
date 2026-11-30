import { useState } from 'react';
import api from '../api/http';
import useFetch from '../api/useFetch';
import { Card, DataTable, ErrorBox, Field, Loading, PageHeader, StatCard } from '../components/UI';
import '../styles/portal.css';

function toCSV(rows) {
  const head = ['Date', 'Roll no', 'Student', 'Subject', 'Semester', 'Faculty', 'Status'];
  const body = rows.map((r) => [r.date, r.rollno, r.studentName, r.subjectName, r.semesterId, r.facultyId, r.status]);
  return [head, ...body].map((line) => line.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
}

function AttendanceRecords() {
  const subjects = useFetch('/api/subjects');
  const [filters, setFilters] = useState({ subjectId: '', from: '', to: '' });
  const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v))).toString();
  const { data, loading, error, reload } = useFetch(`/api/reports/attendance${query ? `?${query}` : ''}`);

  if (subjects.loading) return <Loading />;

  const rows = data?.rows || [];
  const summary = data?.summary || { total: 0, present: 0, absent: 0 };

  const exportCSV = () => {
    const blob = new Blob([toCSV(rows)], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'attendance-report.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="pt-toolbar">
        <span className="muted-sm">Filter and export attendance records</span>
        <span className="spacer" />
        <button className="btn primary" onClick={exportCSV} disabled={!rows.length}>Export CSV</button>
      </div>
      <Card className="form-card">
        <form onSubmit={(e) => { e.preventDefault(); reload(); }}>
          <div className="form-grid two">
            <Field label="Subject">
              <select value={filters.subjectId} onChange={(e) => setFilters({ ...filters, subjectId: e.target.value })}>
                <option value="">All subjects</option>
                {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="From date"><input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></Field>
            <Field label="To date"><input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></Field>
          </div>
          <div className="form-actions"><button className="btn primary">Apply filters</button></div>
        </form>
      </Card>

      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <>
          <div className="stat-grid three">
            <StatCard label="Total records" value={summary.total} tone="primary" />
            <StatCard label="Present" value={summary.present} tone="teal" />
            <StatCard label="Absent" value={summary.absent} tone="rose" />
          </div>
          <Card>
            <DataTable
              columns={[
                { key: 'date', label: 'Date' },
                { key: 'studentName', label: 'Student' },
                { key: 'rollno', label: 'Roll no' },
                { key: 'subjectName', label: 'Subject' },
                { key: 'semesterId', label: 'Semester' },
                { key: 'facultyId', label: 'Faculty' },
                { key: 'status', label: 'Status' }
              ]}
              rows={rows}
              empty="No records match these filters"
            />
          </Card>
        </>
      )}
    </>
  );
}

export default function Reports() {
  const [tab, setTab] = useState('shortage');
  return (
    <>
      <PageHeader title="Attendance reports" subtitle="Shortage list and full attendance records" />
      <div className="tabs">
        <button className={tab === 'shortage' ? 'active' : ''} onClick={() => setTab('shortage')}>Shortage list</button>
        <button className={tab === 'records' ? 'active' : ''} onClick={() => setTab('records')}>All records</button>
      </div>
      {tab === 'shortage' ? <Shortage /> : <AttendanceRecords />}
    </>
  );
}

function Shortage() {
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const [filters, setFilters] = useState({ courseId: '', semesterId: '', threshold: '' });
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const { data, loading, error, reload } = useFetch(`/api/reports/shortage${query ? `?${query}` : ''}`);

  const sems = (semesters.data || []).filter((s) => !filters.courseId || s.courseId === filters.courseId);
  const rows = data?.rows || [];

  const exportCSV = () => {
    const head = ['Roll no', 'Student', 'Course', 'Semester', 'Subject', 'Present', 'Total', 'Percent', 'Classes needed'];
    const body = rows.map((r) => [r.rollno, r.studentName, r.courseId, r.semesterId, r.subjectName, r.present, r.total, r.percentage, r.needed]);
    const csv = [head, ...body].map((l) => l.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    link.download = 'attendance-shortage.csv';
    link.click();
  };

  return (
    <>
      <Card style={{ marginBottom: 16 }}>
        <div className="pt-toolbar" style={{ marginBottom: 0 }}>
          {(courses.data || []).length > 1 && (
            <Field label="Course">
              <select value={filters.courseId} onChange={(e) => setFilters({ ...filters, courseId: e.target.value, semesterId: '' })}>
                <option value="">All courses</option>
                {(courses.data || []).map((c) => <option key={c._id} value={c.courseId}>{c.courseId} — {c.name}</option>)}
              </select>
            </Field>
          )}
          <Field label="Semester">
            <select value={filters.semesterId} onChange={(e) => setFilters({ ...filters, semesterId: e.target.value })}>
              <option value="">All semesters</option>
              {sems.map((s) => <option key={s._id} value={s.semesterId}>{s.name} ({s.semesterId})</option>)}
            </select>
          </Field>
          <Field label="Below %">
            <input type="number" min="1" max="100" placeholder={String(data?.threshold || 75)} value={filters.threshold} onChange={(e) => setFilters({ ...filters, threshold: e.target.value })} />
          </Field>
          <span className="spacer" />
          <button className="btn ghost" onClick={exportCSV} disabled={!rows.length}>Export CSV</button>
        </div>
      </Card>
      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <>
          <div className="stat-grid three">
            <StatCard label="Students checked" value={data.studentsChecked} tone="primary" />
            <StatCard label="Students short" value={data.studentsShort} hint={`Below ${data.threshold}% in at least one subject`} tone="rose" />
            <StatCard label="Subject shortages" value={rows.length} tone="amber" />
          </div>
          <Card>
            <DataTable
              rows={rows}
              empty="No shortages. Everyone is above the limit."
              columns={[
                { key: 'rollno', label: 'Roll no', render: (r) => <span className="pt-code">{r.rollno}</span> },
                { key: 'studentName', label: 'Student', render: (r) => <><strong>{r.studentName}</strong><div className="muted-sm">{r.courseId} · {r.semesterId}</div></> },
                { key: 'subjectName', label: 'Subject' },
                { key: 'attended', label: 'Attended', render: (r) => `${r.present}/${r.total}` },
                { key: 'percentage', label: '%', render: (r) => <strong className="text-danger">{r.percentage}%</strong> },
                { key: 'needed', label: 'Needs', render: (r) => `${r.needed} more class${r.needed === 1 ? '' : 'es'}` }
              ]}
            />
          </Card>
        </>
      )}
    </>
  );
}

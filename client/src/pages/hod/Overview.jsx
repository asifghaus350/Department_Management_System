import useFetch from '../../api/useFetch';
import { Badge, Card, DataTable, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';

export default function HodOverview() {
  const { data, loading, error, reload } = useFetch('/api/hod/overview');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { department = '', stats = {}, teachingMap = {}, classesPerFaculty = {}, vacantSubjects = [], pendingRegisters = [], missingMarks = [], approvals = [] } = data;

  const typeTone = (type) => {
    if (type === 'Teaching allocation') return 'primary';
    if (type === 'Timetable') return 'violet';
    if (type === 'Attendance correction') return 'warning';
    return 'neutral';
  };

  return (
    <>
      <PageHeader title="Department overview" subtitle={`${department} · ${data.date}`} />

      <div className="stat-grid">
        <StatCard label="Faculty" value={stats.faculty} tone="primary" />
        <StatCard label="Students" value={stats.students} tone="violet" />
        <StatCard label="Subjects" value={stats.subjects} tone="teal" />
        <StatCard label="Labs" value={stats.labs} tone="amber" />
        <StatCard label="Pending registers" value={stats.pendingRegisters} tone="rose" />
        <StatCard label="Needs approval" value={stats.approvals} tone="blue" />
      </div>

      <div className="pt-banner warn">
        <strong>Three questions this answers</strong>
        <span>1. Who teaches whom? &nbsp; 2. Which classes are pending? &nbsp; 3. What needs your approval?</span>
      </div>

      <Card>
        <div className="card-title"><h2>1 · Who teaches whom</h2><span>Semester → Section → Subject</span></div>
        {Object.keys(teachingMap).length ? Object.entries(teachingMap).map(([sem, sections]) => (
          <div key={sem} className="hod-group">
            <h3>{sem}</h3>
            {Object.entries(sections).map(([section, allocations]) => (
              <div key={section} className="hod-section">
                <strong>Section {section}</strong>
                <div className="chip-row">
                  {allocations.map((a) => (
                    <span key={a._id} className="chip">
                      {a.subjectName} · {a.facultyName}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )) : <p className="muted">No approved teaching allocations yet.</p>}
        <div className="hod-split">
          <div>
            <h3>Classes per faculty</h3>
            {Object.entries(classesPerFaculty).map(([id, count]) => <p key={id}><strong>{id}</strong> — {count} class(es)</p>)}
          </div>
          <div>
            <h3>Subjects without a teacher</h3>
            {vacantSubjects.length
              ? vacantSubjects.map((s) => <p key={s._id}><strong>{s.name}</strong> <span className="muted">({s.subjectId})</span></p>)
              : <p className="muted">All subjects have a teacher.</p>}
          </div>
        </div>
      </Card>

      <div className="grid-2">
        <Card>
          <div className="card-title"><h2>2 · Pending class work</h2><span>{pendingRegisters.length} registers</span></div>
          <DataTable
            columns={[
              { key: 'subjectName', label: 'Subject' },
              { key: 'facultyName', label: ' Faculty' },
              { key: 'semesterId', label: 'Sem' },
              { key: 'section', label: 'Sec', render: (r) => r.section || '—' },
              { key: 'marked', label: 'Marked', render: (r) => `${r.marked}/${r.students}` },
              { key: 'status', label: 'Register', render: (r) => <Badge tone="warning">{r.status}</Badge> }
            ]}
            rows={pendingRegisters}
            empty="All attendance registers are submitted"
          />
        </Card>
        <Card>
          <div className="card-title"><h2>Missing marks</h2><span>{missingMarks.length} subjects</span></div>
          <DataTable
            columns={[
              { key: 'name', label: 'Subject' },
              { key: 'subjectId', label: 'Code' },
              { key: 'semesterId', label: 'Semester' }
            ]}
            rows={missingMarks}
            empty="All subjects have submitted marks"
          />
        </Card>
      </div>

      <Card>
        <div className="card-title"><h2>3 · Needs your approval</h2><span>{approvals.length} items</span></div>
        <DataTable
          columns={[
            { key: 'type', label: 'Type', render: (r) => <Badge tone={typeTone(r.type)}>{r.type}</Badge> },
            { key: 'label', label: 'Item' },
            { key: 'detail', label: 'Detail', render: (r) => r.detail || '—' }
          ]}
          rows={approvals}
          empty="Nothing is waiting for your approval"
        />
      </Card>
    </>
  );
}

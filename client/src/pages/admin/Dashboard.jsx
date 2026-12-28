import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Card, DataTable, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';

const ACTION_LINKS = [
  { key: 'sectionPending', label: 'Section not assigned', hint: 'Click to assign a section', tone: 'rose' },
  { key: 'staffInvitations', label: 'Staff invitations', hint: 'Pending acceptance', tone: 'violet' },
  { key: 'importRejections', label: 'Import rejected rows', hint: 'Files needing review', tone: 'amber' },
  { key: 'profileCorrections', label: 'Profile corrections', hint: 'Awaiting your decision', tone: 'primary' },
  { key: 'actingPending', label: 'Acting roles awaiting approval', hint: 'Approve, then appointee accepts', tone: 'violet' },
  { key: 'actingExpiring', label: 'Acting roles expiring', hint: 'Within 30 days', tone: 'teal' }
];

export default function AdminDashboard() {
  const { data, loading, error, reload } = useFetch('/api/dashboard/admin', {
    events: ['student.updated', 'faculty.updated', 'department.updated', 'permission.updated',
      'payment.confirmed', 'fee.updated', 'result.published', 'notice.published', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const tasks = useFetch('/api/admin/actionable', {
    events: ['student.updated', 'faculty.updated', 'permission.updated', 'notification.created']
  });

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { stats = {}, recentStudents = [], recentFaculty = [], announcements = [], college = {} } = data || {};
  const cards = [
    { label: 'Students', value: stats.students, hint: 'Enrolled', tone: 'primary' },
    { label: 'Faculty', value: stats.faculty, hint: 'Teaching staff', tone: 'violet' },
    { label: 'Courses', value: stats.courses, hint: 'Available programs', tone: 'teal' },
    { label: 'Subjects', value: stats.subjects, hint: 'Across semesters', tone: 'amber' },
    { label: 'Timetable slots', value: stats.slots, hint: 'Scheduled classes', tone: 'rose' },
    { label: 'Assignments', value: stats.assignments, hint: 'Student tasks', tone: 'blue' }
  ];

  return (
    <>
      <PageHeader
        title="College Admin dashboard"
        subtitle={`${college.name || 'College'} · ${college.admin || 'Administrator'} · scope ${college.id || 'MAIN'}`}
        action={(
          <div className="dashboard-actions">
            <Link className="btn primary" to="/admin/students?new=1">Add student</Link>
            <Link className="btn ghost" to="/admin/timetable">Manage timetable</Link>
            <Link className="btn ghost" to="/admin/announcements?new=1">Post announcement</Link>
          </div>
        )}
      />
      <Card>
        <div className="card-title"><h2>Actionable tasks</h2><span>Decision authority: College Admin · entries are attributed to the logged-in user</span></div>
        <div className="stat-grid">
          {ACTION_LINKS.map((item) => (
            <Link key={item.key} to={`/admin/actionable?kind=${item.key}`} style={{ textDecoration: 'none', display: 'block' }}>
              <StatCard label={item.label} value={tasks.data?.counts?.[item.key] ?? 0} hint={item.hint} tone={item.tone} />
            </Link>
          ))}
        </div>
        {tasks.error && <p className="muted-sm">Actionable counts could not be loaded.</p>}
      </Card>

      <div className="stat-grid" style={{ marginTop: 16 }}>
        {cards.map((card) => <StatCard key={card.label} {...card} />)}
      </div>
      <div className="grid-2">
        <Card>
          <div className="card-title"><h2>Recent students</h2><span>Latest additions</span></div>
          <DataTable
            columns={[
              { key: 'rollno', label: 'Roll no' },
              { key: 'name', label: 'Name' },
              { key: 'semesterId', label: 'Semester' }
            ]}
            rows={recentStudents}
            empty="No students yet"
          />
        </Card>
        <Card>
          <div className="card-title"><h2>Recent faculty</h2><span>Latest additions</span></div>
          <DataTable
            columns={[
              { key: 'facultyId', label: 'ID' },
              { key: 'name', label: 'Name' },
              { key: 'qualification', label: 'Qualification' }
            ]}
            rows={recentFaculty}
            empty="No faculty yet"
          />
        </Card>
      </div>
      <Card>
        <div className="card-title"><h2>Announcements</h2><span>Latest updates</span></div>
        {announcements.length ? (
          <div className="announcement-list">
            {announcements.map((item) => (
              <div key={item._id} className="announcement-item">
                <strong>{item.title || 'Notice'}</strong>
                <p>{item.content}</p>
                <small>{new Date(item.date).toLocaleDateString()}</small>
              </div>
            ))}
          </div>
        ) : <p className="muted">No announcements yet.</p>}
      </Card>
    </>
  );
}

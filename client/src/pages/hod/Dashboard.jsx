import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Badge, Card, Empty, ErrorBox, Loading } from '../../components/UI';
import { useAuthority } from '../../context/AuthorityContext.jsx';
import AcademicAlerts from '../../components/AcademicAlerts';
import { fmtDate, fileUrl } from '../../utils/format';
import '../../styles/portal.css';
import '../../styles/student-dashboard.css';

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function relativeDay(value) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const target = new Date(value);
  target.setHours(0, 0, 0, 0);
  const days = Math.round((target - start) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1) return `In ${days} days`;
  return fmtDate(value);
}

function timeAgo(value) {
  const mins = Math.round((Date.now() - new Date(value)) / 6e4);
  if (Number.isNaN(mins)) return '';
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return fmtDate(value, { day: 'numeric', month: 'short' });
}

function QuickCard({ to, label, value, hint, tone }) {
  return (
    <Link to={to} className={`sd-quick ${tone}`}>
      <span className="sd-quick-label">{label}</span>
      <strong className="sd-quick-value">{value ?? 0}</strong>
      {hint && <small className="sd-quick-hint">{hint}</small>}
    </Link>
  );
}

export default function HodDashboard() {
  const { actingBanner } = useAuthority();
  const { data, loading, error, reload } = useFetch('/api/dashboard/hod', {
    events: ['allocation.created', 'allocation.approved', 'allocation.revoked',
      'sharedRequest.created', 'sharedRequest.recommended', 'sharedRequest.approved', 'sharedRequest.rejected',
      'attendance.updated', 'attendance.corrected', 'marks.updated', 'notice.published',
      'student.updated', 'faculty.updated', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const {
    hod = {}, departmentName = '', stats = {}, pending = {}, bySemester = [],
    recentStudents = [], recentFaculty = [], leaves = [], events = [], notifications = []
  } = data;

  const actions = [
    { key: 'leaves', label: 'Leave / OD requests', hint: 'Students and faculty waiting for approval', to: '/hod/leave' },
    { key: 'marks', label: 'Mark sheets to review', hint: 'Submitted by faculty, not yet verified', to: '/hod/marks' },
    { key: 'corrections', label: 'Attendance corrections', hint: 'Faculty asked to change a record', to: '/hod/attendance' },
    { key: 'shared', label: 'Shared faculty requests', hint: 'Other departments asking for your faculty', to: '/hod/shared-requests' },
    { key: 'certificates', label: 'Certificate requests', hint: 'Bonafide, TC and others', to: '/hod/certificates' }
  ].map((a) => ({ ...a, count: pending[a.key] || 0 }));
  const totalPending = actions.reduce((sum, a) => sum + a.count, 0);
  const maxStrength = Math.max(1, ...bySemester.map((s) => s.students));
  const unread = notifications.filter((n) => !n.read).length;

  return (
    <div className="sd">
      {/* Welcome banner */}
      <section className="sd-hero">
        <div className="sd-hero-avatar" aria-hidden="true">
          {hod.photo ? <img src={fileUrl(hod.photo)} alt="" /> : (hod.name || 'H').charAt(0)}
        </div>
        <div className="sd-hero-body">
          <small>{greeting()}</small>
          <h1>{hod.name || 'Head of Department'}</h1>
          <p>{actingBanner ? `Acting Head of Department · ${departmentName}` : `Head of Department · ${departmentName}`}</p>
          <div className="sd-hero-meta">
            <span><small>HOD ID</small><strong>{hod.hodId || '—'}</strong></span>
            <span><small>Email</small><strong>{hod.email || '—'}</strong></span>
            <span><small>Phone</small><strong>{hod.phone || '—'}</strong></span>
          </div>
        </div>
        <div className="sd-hero-side">
          <span className="sd-hero-date">
            {fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long' })}
          </span>
          <Link to="/hod/overview" className="sd-hero-btn">Department overview</Link>
        </div>
      </section>

      {/* Step 04.7 attendance follow-up, scoped to the department */}
      <AcademicAlerts basePath="/hod" />

      {/* Key numbers */}
      <div className="sd-quick-grid">
        <QuickCard to="/hod/people" label="Students" value={stats.students} hint={`Across ${bySemester.length} semester${bySemester.length === 1 ? '' : 's'}`} tone="primary" />
        <QuickCard to="/hod/people" label="Faculty" value={stats.faculty} hint="Teaching staff" tone="teal" />
        <QuickCard to="/hod/timetable" label="Subjects" value={stats.subjects} hint={`${stats.slots ?? 0} timetable slots`} tone="amber" />
        <QuickCard
          to="/hod/leave"
          label="Waiting for you"
          value={totalPending}
          hint={totalPending ? 'Items need your action' : 'All caught up'}
          tone={totalPending ? 'rose' : 'neutral'}
        />
      </div>

      {/* Action items + events */}
      <div className="sd-row">
        <Card className="sd-card">
          <div className="card-title">
            <div><h2>Needs your action</h2><span>Pending approvals and reviews</span></div>
            {totalPending > 0 && <Badge tone="danger">{totalPending} pending</Badge>}
          </div>
          <ul className="sd-list">
            {actions.map((a) => (
              <li key={a.key}>
                <Link to={a.to} className={`hd-action ${a.count ? 'is-due' : ''}`}>
                  <span className="hd-action-count">{a.count}</span>
                  <span className="hd-action-text">
                    <strong>{a.label}</strong>
                    <small>{a.hint}</small>
                  </span>
                  <span className="hd-action-go" aria-hidden="true">›</span>
                </Link>
              </li>
            ))}
          </ul>
          {leaves.length > 0 && (
            <div className="hd-leaves">
              <h3>Latest leave requests</h3>
              {leaves.slice(0, 3).map((l) => (
                <div key={l._id} className="hd-leave">
                  <span className="avatar">{(l.applicantName || '?').charAt(0)}</span>
                  <div>
                    <strong>{l.applicantName}</strong>
                    <small>
                      {l.type} · {fmtDate(l.fromDate, { day: 'numeric', month: 'short' })}
                      {l.toDate && ` – ${fmtDate(l.toDate, { day: 'numeric', month: 'short' })}`} · {l.reason}
                    </small>
                  </div>
                  <Badge tone="neutral">{l.role}</Badge>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="sd-card">
          <div className="card-title">
            <h2>Upcoming events</h2>
            <Link to="/hod/events" className="btn small ghost">Calendar</Link>
          </div>
          {events.length ? (
            <div className="hd-events">
              {events.map((e) => (
                <div key={e._id} className="sd-event">
                  <div className="sd-event-date">
                    <strong>{new Date(e.date).getDate()}</strong>
                    <small>{fmtDate(e.date, { month: 'short' })}</small>
                  </div>
                  <div>
                    <strong>{e.title}</strong>
                    <small>{[e.time || 'All day', e.location].filter(Boolean).join(' · ')}</small>
                    <Badge tone="neutral">{relativeDay(e.date)}</Badge>
                  </div>
                </div>
              ))}
            </div>
          ) : <Empty message="No upcoming events" />}
        </Card>
      </div>

      {/* Semester strength + notifications */}
      <div className="sd-row even">
        <Card className="sd-card">
          <div className="card-title">
            <div><h2>Semester-wise strength</h2><span>Students and subjects per semester</span></div>
          </div>
          {bySemester.length ? (
            <ul className="sd-bars">
              {bySemester.map((s) => (
                <li key={s.semesterId}>
                  <div className="sd-bar-top">
                    <strong>{s.name} <span className="muted-sm">({s.semesterId})</span></strong>
                    <span className="sd-bar-pct">{s.students}</span>
                  </div>
                  <div className="sd-bar-track hd-track">
                    <div className="sd-bar-fill" style={{ width: `${(s.students / maxStrength) * 100}%` }} />
                  </div>
                  <small>{s.subjects} subject{s.subjects === 1 ? '' : 's'}</small>
                </li>
              ))}
            </ul>
          ) : <Empty message="No semesters in this department yet" />}
        </Card>

        <Card className="sd-card">
          <div className="card-title">
            <div><h2>Notifications</h2><span>{unread ? `${unread} unread` : 'All read'}</span></div>
            <Link to="/hod/notifications" className="btn small ghost">View all</Link>
          </div>
          {notifications.length ? (
            <ul className="sd-list">
              {notifications.map((n) => (
                <li key={n._id} className={`sd-notice hd-notice ${n.read ? '' : 'unread'}`}>
                  <div className="sd-notice-top">
                    <strong>{n.title}</strong>
                    <time>{timeAgo(n.createdAt)}</time>
                  </div>
                  {n.message && <p>{n.message}</p>}
                </li>
              ))}
            </ul>
          ) : <Empty message="No notifications" />}
        </Card>
      </div>

      {/* Recent people */}
      <div className="sd-row even">
        <Card className="sd-card">
          <div className="card-title">
            <h2>Recently added students</h2>
            <Link to="/hod/people" className="btn small ghost">View all</Link>
          </div>
          {recentStudents.length ? (
            <ul className="sd-list">
              {recentStudents.map((s) => (
                <li key={s.rollno} className="sd-person">
                  <span className="avatar">{(s.name || 'S').charAt(0)}</span>
                  <div>
                    <strong>{s.name}</strong>
                    <small>{s.rollno}</small>
                  </div>
                  <Badge tone="primary">{s.semesterId}</Badge>
                </li>
              ))}
            </ul>
          ) : <Empty message="No students" />}
        </Card>

        <Card className="sd-card">
          <div className="card-title">
            <h2>Recently added faculty</h2>
            <Link to="/hod/people" className="btn small ghost">View all</Link>
          </div>
          {recentFaculty.length ? (
            <ul className="sd-list">
              {recentFaculty.map((f) => (
                <li key={f.facultyId} className="sd-person">
                  <span className="avatar">{(f.name || 'F').charAt(0)}</span>
                  <div>
                    <strong>{f.name}</strong>
                    <small>{f.facultyId}</small>
                  </div>
                  {f.qualification && <Badge tone="neutral">{f.qualification}</Badge>}
                </li>
              ))}
            </ul>
          ) : <Empty message="No faculty" />}
        </Card>
      </div>
    </div>
  );
}

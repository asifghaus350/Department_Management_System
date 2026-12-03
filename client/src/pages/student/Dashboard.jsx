import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import TimetableGrid from '../../components/TimetableGrid';
import { Badge, Card, Empty, ErrorBox, Loading } from '../../components/UI';
import { fmtDate, rupees, fileUrl } from '../../utils/format';
import '../../styles/portal.css';
import '../../styles/student-dashboard.css';

const DAY_MS = 864e5;

function daysUntil(value) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const target = new Date(value);
  target.setHours(0, 0, 0, 0);
  return Math.round((target - start) / DAY_MS);
}

function relativeDay(value) {
  const days = daysUntil(value);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1) return `In ${days} days`;
  return fmtDate(value);
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

const capitalise = (text = '') => text.charAt(0) + text.slice(1).toLowerCase();

function QuickCard({ to, label, value, hint, tone, children }) {
  return (
    <Link to={to} className={`sd-quick ${tone}`}>
      <span className="sd-quick-label">{label}</span>
      <strong className="sd-quick-value">{value}</strong>
      {children}
      {hint && <small className="sd-quick-hint">{hint}</small>}
    </Link>
  );
}

function AttendanceBars({ subjects, threshold }) {
  const rows = subjects.filter((s) => s.total > 0);
  if (!rows.length) return <Empty message="No attendance recorded yet" />;
  return (
    <ul className="sd-bars">
      {rows.map((s) => {
        const tone = s.short ? 'bad' : s.percentage < threshold + 5 ? 'warn' : 'ok';
        return (
          <li key={s.subjectId}>
            <div className="sd-bar-top">
              <strong title={s.subjectName}>{s.subjectName || s.subjectId}</strong>
              <span className={`sd-bar-pct ${tone}`}>{s.percentage}%</span>
            </div>
            <div className="sd-bar-track" style={{ '--min': `${threshold}%` }}>
              <div className={`sd-bar-fill ${tone}`} style={{ width: `${s.percentage}%` }} />
            </div>
            <small>
              {s.present}/{s.total} classes
              {s.short
                ? ` · attend next ${s.needed} class${s.needed === 1 ? '' : 'es'} to reach ${threshold}%`
                : s.canMiss > 0 ? ` · can miss ${s.canMiss}` : ''}
            </small>
          </li>
        );
      })}
    </ul>
  );
}

export default function StudentDashboard() {
  const { data, loading, error, reload } = useFetch('/api/dashboard/student');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const {
    student = {}, attendance = [], attendanceThreshold = 75, announcements = [], todayFaculty = [],
    timetable = [], events = [], exams = [], quickStats = {}, today
  } = data;

  const hasAttendance = attendance.some((s) => s.total > 0);
  const shortCount = attendance.filter((s) => s.short).length;
  const [nextExam] = exams;
  const pending = quickStats.pendingAssignments ?? 0;
  const fee = quickStats.fee;
  const todayClasses = timetable.filter((slot) => slot.day === today).length;
  const firstName = (student.name || 'Student').split(' ')[0];
  const avg = quickStats.attendance ?? 0;
  const attTone = !hasAttendance ? 'neutral' : avg < attendanceThreshold ? 'rose' : 'teal';

  return (
    <div className="sd">
      {/* Welcome banner */}
      <section className="sd-hero">
        <div className="sd-hero-avatar" aria-hidden="true">
          {student.photo ? <img src={fileUrl(student.photo)} alt="" /> : (student.name || 'S').charAt(0)}
        </div>
        <div className="sd-hero-body">
          <small>{greeting()}</small>
          <h1>{firstName}</h1>
          <p>{[student.courseName, student.semesterName].filter(Boolean).join(' · ')}</p>
          <div className="sd-hero-meta">
            <span><small>Roll no</small><strong>{student.rollno || '—'}</strong></span>
            <span><small>Enrollment</small><strong>{student.enroll || '—'}</strong></span>
            <span><small>Today</small><strong>{todayClasses ? `${todayClasses} class${todayClasses === 1 ? '' : 'es'}` : 'No classes'}</strong></span>
          </div>
        </div>
        <div className="sd-hero-side">
          <span className="sd-hero-date">
            {fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long' })}
          </span>
          <Link to="/student/profile" className="sd-hero-btn">View profile</Link>
        </div>
      </section>

      {/* Quick status */}
      <div className="sd-quick-grid">
        <QuickCard
          to="/student/attendance"
          label="Attendance"
          tone={attTone}
          value={hasAttendance ? `${avg}%` : '—'}
          hint={!hasAttendance
            ? 'No classes marked yet'
            : shortCount
              ? `${shortCount} subject${shortCount === 1 ? '' : 's'} below ${attendanceThreshold}%`
              : `All subjects above ${attendanceThreshold}%`}
        >
          {hasAttendance && (
            <div className="sd-mini-track" style={{ '--min': `${attendanceThreshold}%` }}>
              <div className="sd-mini-fill" style={{ width: `${avg}%` }} />
            </div>
          )}
        </QuickCard>
        <QuickCard
          to="/student/exams"
          label="Next exam"
          tone={nextExam && daysUntil(nextExam.date) <= 3 ? 'amber' : 'primary'}
          value={nextExam ? relativeDay(nextExam.date) : 'None'}
          hint={nextExam
            ? `${nextExam.subjectName || nextExam.subjectId} · ${[fmtDate(nextExam.date, { day: 'numeric', month: 'short' }), nextExam.time].filter(Boolean).join(', ')}`
            : 'No exams scheduled'}
        />
        <QuickCard
          to="/student/assignments"
          label="Assignments"
          tone={pending ? 'amber' : 'teal'}
          value={pending ? `${pending} pending` : 'All done'}
          hint={`${quickStats.assignments ?? 0} total`}
        />
        <QuickCard
          to="/student/fees"
          label="Fees"
          tone={!fee?.configured ? 'neutral' : fee.balance ? (fee.status === 'Overdue' ? 'rose' : 'amber') : 'teal'}
          value={!fee?.configured ? '—' : fee.balance ? rupees(fee.balance) : 'Paid'}
          hint={!fee?.configured
            ? 'Fee not published yet'
            : fee.balance
              ? `${fee.status === 'Overdue' ? 'Overdue since' : 'Due by'} ${fmtDate(fee.dueDate)}`
              : 'No dues'}
        />
      </div>

      {/* Schedule + faculty */}
      <div className="sd-row">
        <TimetableGrid slots={timetable} title="Class schedule" todayDay={today} />
        <Card className="sd-card">
          <div className="card-title"><h2>Today's faculty</h2><span>{today ? capitalise(today) : ''}</span></div>
          {todayFaculty.length ? (
            <ul className="sd-list">
              {todayFaculty.map((f) => (
                <li key={f.facultyId} className="sd-person">
                  <span className="avatar">{(f.name || 'F').charAt(0)}</span>
                  <div>
                    <strong>{f.name}</strong>
                    <small>{(f.subjects || []).join(', ')}</small>
                  </div>
                </li>
              ))}
            </ul>
          ) : <Empty message="No classes today" />}
        </Card>
      </div>

      {/* Attendance + announcements */}
      <div className="sd-row even">
        <Card className="sd-card">
          <div className="card-title">
            <div>
              <h2>Attendance by subject</h2>
              <span>Minimum {attendanceThreshold}% per subject</span>
            </div>
            <Link to="/student/attendance" className="btn small ghost">Details</Link>
          </div>
          <AttendanceBars subjects={attendance} threshold={attendanceThreshold} />
        </Card>

        <Card className="sd-card">
          <div className="card-title"><h2>Announcements</h2><span>Latest notices</span></div>
          {announcements.length ? (
            <ul className="sd-list">
              {announcements.map((n) => (
                <li key={n._id} className="sd-notice">
                  <div className="sd-notice-top">
                    <strong>{n.title || 'Notice'}</strong>
                    <time>{fmtDate(n.date, { day: 'numeric', month: 'short' })}</time>
                  </div>
                  {n.content && <p>{n.content}</p>}
                </li>
              ))}
            </ul>
          ) : <Empty message="No announcements" />}
        </Card>
      </div>

      {/* Events */}
      <Card className="sd-card">
        <div className="card-title">
          <h2>Upcoming events</h2>
          <Link to="/student/events" className="btn small ghost">Calendar</Link>
        </div>
        {events.length ? (
          <div className="sd-events">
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
  );
}

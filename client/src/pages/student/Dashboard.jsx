import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import TimetableGrid from '../../components/TimetableGrid';
import { Badge, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';
import { fmtDate, rupees } from '../../utils/format';

export default function StudentDashboard() {
  const { data, loading, error, reload } = useFetch('/api/dashboard/student');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const {
    student = {}, attendance = [], attendanceThreshold, announcements = [], todayFaculty = [],
    timetable = [], events = [], exams = [], quickStats = {}, today
  } = data;

  const hasAttendance = attendance.some((subject) => subject.total > 0);
  const shortSubjects = attendance.filter((subject) => subject.short);
  const [nextExam] = exams;
  const pendingAssignments = quickStats.pendingAssignments ?? 0;
  const fee = quickStats.fee;
  const feeLabel = fee?.configured ? (fee.balance ? `${rupees(fee.balance)} due` : 'All paid') : 'Fees not published';
  const todayLabel = fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <>
      <PageHeader
        title={`Welcome, ${student.name || 'Student'}`}
        subtitle={[student.courseName, student.semesterName].filter(Boolean).join(' · ')}
        action={<span className="date-chip">{todayLabel}</span>}
      />

      <div className="grid-2 student-priorities">
        <Card className="student-deadlines">
          <div className="card-title"><h2>Upcoming tasks</h2></div>
          <Link to="/student/exams" className="dashboard-task">
            <span>
              <small>Next exam</small>
              <strong>{nextExam ? nextExam.subjectName || nextExam.subjectId : 'No upcoming exams'}</strong>
              {nextExam && (
                <small>
                  {[fmtDate(nextExam.date), nextExam.time, nextExam.room && `Room ${nextExam.room}`].filter(Boolean).join(' · ')}
                </small>
              )}
            </span>
            <span className="task-arrow" aria-hidden="true">›</span>
          </Link>
          <Link to="/student/assignments" className="dashboard-task">
            <span>
              <small>Pending assignments</small>
              <strong>{pendingAssignments ? `${pendingAssignments} of ${quickStats.assignments ?? pendingAssignments} pending` : 'None pending'}</strong>
            </span>
            <span className="task-arrow" aria-hidden="true">›</span>
          </Link>
          <Link to="/student/fees" className="dashboard-task">
            <span>
              <small>Fees</small>
              <strong>{feeLabel}</strong>
              {fee?.balance > 0 && fee.dueDate && (
                <small>{fee.status === 'Overdue' ? 'Overdue since' : 'Due by'} {fmtDate(fee.dueDate)}</small>
              )}
            </span>
            <span className="task-arrow" aria-hidden="true">›</span>
          </Link>
        </Card>
        <TimetableGrid slots={timetable} title="Class schedule" todayDay={today} />
      </div>

      <div className="grid-2">
        <div className="stack">
          <Card>
            <div className="card-title">
              <h2>Attendance</h2>
              <Link to="/student/attendance" className="btn small ghost">View details</Link>
            </div>
            {hasAttendance ? (
              <div className="attendance-summary">
                <p><strong>{quickStats.attendance}%</strong> average across subjects</p>
                {attendanceThreshold != null && <small>Minimum {attendanceThreshold}% per subject</small>}
                {shortSubjects.length > 0 && (
                  <p className="attendance-short">
                    <Badge tone="warning">{shortSubjects.length} below minimum</Badge>
                    <small>{shortSubjects.map((subject) => subject.subjectName || subject.subjectId).join(', ')}</small>
                  </p>
                )}
              </div>
            ) : <p className="muted">No attendance recorded yet</p>}
          </Card>

          <Card>
            <div className="card-title"><h2>Upcoming events</h2><span>Academic calendar</span></div>
            {events.length ? events.map((item) => (
              <div key={item._id} className="faculty-row">
                <div className="event-mini-date">
                  <strong>{new Date(item.date).getDate()}</strong>
                  <small>{new Date(item.date).toLocaleDateString('en-US', { month: 'short' })}</small>
                </div>
                <div>
                  <strong>{item.title}</strong>
                  <small>{item.time || 'All day'} · {item.location || '—'}</small>
                </div>
              </div>
            )) : <Empty message="No upcoming events" />}
          </Card>

        </div>

        <div className="stack">
          <Card>
            <div className="card-title"><h2>Announcements</h2><span>Latest notices</span></div>
            {announcements.length ? announcements.map((notice) => (
              <div key={notice._id} className="announcement-item">
                <div className="announcement-top">
                  <span className="announcement-icon">✦</span>
                  <strong>{notice.title || 'Notice'}</strong>
                </div>
                <p>{notice.content}</p>
                <small>{new Date(notice.date).toLocaleDateString()}</small>
              </div>
            )) : <Empty message="No announcements" />}
          </Card>

          <Card>
            <div className="card-title"><h2>Today's faculty</h2><span>{today?.toLowerCase()}</span></div>
            {todayFaculty.length ? todayFaculty.map((faculty) => (
              <div key={faculty.facultyId} className="faculty-row">
                <span className="avatar">{(faculty.name || 'F').charAt(0)}</span>
                <div>
                  <strong>{faculty.name}</strong>
                  <div className="chip-row">
                    {(faculty.subjects || []).map((s) => <span key={s} className="chip">{s}</span>)}
                  </div>
                </div>
              </div>
            )) : <Empty message="No classes today" />}
          </Card>
        </div>
      </div>

      <Card className="hero-card">
        <div className="hero-avatar" aria-hidden="true">{(student.name || 'S').charAt(0)}</div>
        <div className="hero-main">
          <h2>Your profile</h2>
          <div className="hero-meta">
            <span><small>Roll number</small><strong>{student.rollno || '—'}</strong></span>
            <span><small>Enrollment</small><strong>{student.enroll || '—'}</strong></span>
            <span><small>Email</small><strong>{student.email || '—'}</strong></span>
          </div>
        </div>
        <Link to="/student/profile" className="btn ghost hero-action">Edit profile</Link>
      </Card>
    </>
  );
}

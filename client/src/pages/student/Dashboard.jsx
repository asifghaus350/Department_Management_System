import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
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

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const STATUS_TONE = { Cancelled: 'danger', Changed: 'warning', Rescheduled: 'warning', Moved: 'primary' };

// "Could not load" is shown per card, so one failure never blanks the dashboard.
function LoadFailed({ onRetry }) {
  return (
    <div className="sd-failed">
      <span>Could not load this data.</span>
      <button type="button" className="btn small ghost" onClick={onRetry}>Retry</button>
    </div>
  );
}

function ActionCard({ to, label, value, hint, tone = 'primary', failed }) {
  if (failed) {
    return (
      <div className="sd-quick neutral">
        <span className="sd-quick-label">{label}</span>
        <strong className="sd-quick-value">—</strong>
        <small className="sd-quick-hint">Could not load</small>
      </div>
    );
  }
  return (
    <Link to={to} className={`sd-quick ${tone}`}>
      <span className="sd-quick-label">{label}</span>
      <strong className="sd-quick-value">{value}</strong>
      {hint && <small className="sd-quick-hint">{hint}</small>}
    </Link>
  );
}

function SessionLine({ s }) {
  return (
    <li className={`sd-session ${s.status === 'Cancelled' ? 'is-cancelled' : ''}`}>
      <span className="sd-session-time">{s.time || '—'}</span>
      <div>
        <strong>{s.subjectName}</strong>
        <small>
          {[s.classType, s.labGroup && `Group ${s.labGroup}`, s.room && `Room ${s.room}`, s.faculty?.join(', ')]
            .filter(Boolean).join(' · ')}
        </small>
        {s.originalRoom !== undefined && s.status === 'Changed' && s.originalRoom !== s.room && (
          <small className="sd-change">Room changed from {s.originalRoom || '—'}</small>
        )}
        {s.substitute && <small className="sd-change">Substitute faculty</small>}
        {s.movedTo && <small className="sd-change">Moved to {fmtDate(s.movedTo.date)} {s.movedTo.time}</small>}
        {s.movedFrom && <small className="sd-change">Rescheduled from {fmtDate(s.movedFrom)}</small>}
        {s.note && s.status !== 'Scheduled' && <small className="sd-change">{s.note}</small>}
      </div>
      {s.status !== 'Scheduled' && <Badge tone={STATUS_TONE[s.status] || 'neutral'}>{s.status}</Badge>}
    </li>
  );
}

function NextClass({ schedule, onRetry }) {
  if (!schedule.ok) return <Card className="sd-next"><LoadFailed onRetry={onRetry} /></Card>;
  if (!schedule.published) {
    return (
      <Card className="sd-next is-empty">
        <small>Next class</small>
        <h2>Timetable not published yet</h2>
        <p>{schedule.pending
          ? 'Your department is preparing the timetable. It will appear here once the HOD publishes it.'
          : 'No timetable has been set up for your semester and section yet.'}</p>
      </Card>
    );
  }
  const n = schedule.next;
  if (!n) {
    return (
      <Card className="sd-next is-empty">
        <small>Next class</small>
        <h2>No upcoming classes this week</h2>
        <p>There is nothing on your timetable for the next few days.</p>
        <Link to="/student/timetable" className="btn small ghost">Open timetable</Link>
      </Card>
    );
  }
  return (
    <Card className="sd-next">
      <div className="sd-next-top">
        <small>{n.ongoing ? 'Happening now' : `Next class · ${relativeDay(n.date)}`}</small>
        <Badge tone={n.classType === 'Lab' ? 'success' : 'primary'}>{n.classType}</Badge>
      </div>
      <h2>{n.subjectName}</h2>
      <dl className="sd-next-grid">
        <div><dt>Time</dt><dd>{n.time || '—'}</dd></div>
        <div><dt>Room</dt><dd>{n.room || '—'}{n.status === 'Changed' && n.originalRoom !== undefined ? ' (changed)' : ''}</dd></div>
        <div><dt>Faculty</dt><dd>{n.faculty?.length ? n.faculty.join(', ') : 'To be announced'}{n.substitute ? ' (substitute)' : ''}</dd></div>
        <div><dt>Group</dt><dd>{[n.section && `Sec ${n.section}`, n.labGroup && `Lab ${n.labGroup}`].filter(Boolean).join(' · ') || 'Whole class'}</dd></div>
      </dl>
      {n.note && <p className="sd-change">{n.note}</p>}
      <Link to="/student/timetable" className="btn small ghost">Full timetable</Link>
    </Card>
  );
}

function TodayClasses({ schedule, onRetry }) {
  let body;
  if (!schedule.ok) body = <LoadFailed onRetry={onRetry} />;
  else if (!schedule.published) body = <Empty message="Timetable not published yet" />;
  else if (!schedule.today.length) body = <Empty message="No classes today" />;
  else body = <ul className="sd-list">{schedule.today.map((s) => <SessionLine key={`${s.slotId}-${s.date}-${s.status}`} s={s} />)}</ul>;
  return (
    <Card className="sd-card">
      <div className="card-title">
        <div><h2>Today's classes</h2><span>{fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'short' })}</span></div>
        <Link to="/student/timetable" className="btn small ghost">Week</Link>
      </div>
      {body}
    </Card>
  );
}

function AttendanceBars({ attendance, onRetry }) {
  if (!attendance.ok) return <LoadFailed onRetry={onRetry} />;
  const rows = attendance.subjects.filter((s) => s.total > 0);
  if (!rows.length) return <Empty message="No attendance recorded yet" />;
  const threshold = attendance.threshold;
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
                ? ` · attend next ${plural(s.needed, 'class')} to reach ${threshold}%`
                : s.canMiss > 0 ? ` · can miss ${s.canMiss}` : ''}
            </small>
          </li>
        );
      })}
    </ul>
  );
}

function feeCard(fees) {
  if (!fees.configured) return { value: '—', hint: 'Fee not published yet', tone: 'neutral' };
  if (!fees.balance) return { value: 'Paid', hint: `${fees.semesterName || 'This semester'} · no dues`, tone: 'teal' };
  return {
    value: rupees(fees.balance),
    hint: `${fees.status === 'Overdue' ? 'Overdue since' : 'Due by'} ${fmtDate(fees.dueDate)} · view breakup`,
    tone: fees.status === 'Overdue' ? 'rose' : 'amber'
  };
}

function admitCard(admit) {
  const sessionQuery = admit.sessionId ? `?sessionId=${encodeURIComponent(admit.sessionId)}&tab=admit` : '?tab=admit';
  if (admit.status === 'On hold') {
    return { value: 'On hold', hint: admit.reasons?.[0] || 'See what to clear', tone: 'rose', to: `/student/exams${sessionQuery}` };
  }
  if (admit.status === 'Available' || admit.status === 'Reissued') {
    return {
      value: admit.status === 'Reissued' ? 'Latest card' : 'Download',
      hint: `${admit.examTitle} · ${plural(admit.papers, 'paper')}`,
      tone: 'teal',
      to: `/student/exams${sessionQuery}`
    };
  }
  if (!admit.released) {
    return { value: 'Not issued yet', hint: admit.releaseDate ? `Opens ${fmtDate(admit.releaseDate)}` : 'Awaiting Exam Cell issue', tone: 'neutral', to: `/student/exams${sessionQuery}` };
  }
  if (!admit.papers) return { value: 'Ready', hint: 'Date sheet not added yet', tone: 'neutral', to: `/student/exams${sessionQuery}` };
  return { value: 'Download', hint: `${admit.examTitle} · ${plural(admit.papers, 'paper')}`, tone: 'teal', to: `/student/exams${sessionQuery}` };
}

export default function StudentDashboard() {
  const { data, loading, error, reload } = useFetch('/api/dashboard/student', {
    events: ['assignment.created', 'assignment.published', 'assignment.submitted', 'assignment.evaluated',
      'attendance.updated', 'attendance.corrected', 'result.published', 'payment.confirmed',
      'admitCard.published', 'admitCard.revoked', 'notice.published', 'timetable.published',
      'notification.created', 'fee.updated'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { student, schedule, attendance, assignments, exams, fees, admit, result, requests, announcements, events } = data;
  const firstName = (student.name || 'Student').split(' ')[0];
  const nextExam = exams.ok ? exams.items[0] : null;
  const fee = fees.ok ? feeCard(fees) : null;
  const admitInfo = admit.ok ? admitCard(admit) : null;
  const latest = result.ok ? result.latest : null;
  const todayCount = schedule.ok ? schedule.today.filter((s) => s.status !== 'Cancelled' && s.status !== 'Rescheduled').length : null;

  return (
    <div className="sd">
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
            <span><small>Section</small><strong>{[student.section, student.labGroup].filter(Boolean).join(' / ') || '—'}</strong></span>
            <span>
              <small>Today</small>
              <strong>{todayCount === null ? '—' : !schedule.published ? 'Timetable pending' : todayCount ? plural(todayCount, 'class') : 'No classes'}</strong>
            </span>
            {student.enrolmentStatus !== 'Active' && <span><small>Enrolment</small><strong>{student.enrolmentStatus}</strong></span>}
          </div>
        </div>
        <div className="sd-hero-side">
          <span className="sd-hero-date">{fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <Link to="/student/profile" className="sd-hero-btn">View profile</Link>
        </div>
      </section>

      <div className="sd-row">
        <NextClass schedule={schedule} onRetry={reload} />
        <TodayClasses schedule={schedule} onRetry={reload} />
      </div>

      <div className="sd-quick-grid">
        <ActionCard
          to="/student/attendance"
          label="Attendance"
          failed={!attendance.ok}
          tone={!attendance.hasData ? 'neutral' : attendance.short?.length ? 'rose' : 'teal'}
          value={attendance.hasData ? `${attendance.average}%` : '—'}
          hint={!attendance.hasData
            ? 'No classes marked yet'
            : attendance.short.length
              ? `Short in ${plural(attendance.short.length, 'subject')} (below ${attendance.threshold}%)`
              : `All subjects above ${attendance.threshold}%`}
        />
        <ActionCard
          to="/student/assignments"
          label="Assignments"
          failed={!assignments.ok}
          tone={assignments.pending ? 'amber' : 'teal'}
          value={assignments.pending ? `${assignments.pending} pending` : 'All done'}
          hint={assignments.items?.[0]
            ? `${assignments.items[0].title} · ${assignments.items[0].overdue ? 'overdue' : assignments.items[0].dueDate ? `due ${relativeDay(assignments.items[0].dueDate).toLowerCase()}` : 'no due date'}`
            : 'Nothing to submit'}
        />
        <ActionCard
          to="/student/exams"
          label="Next exam"
          failed={!exams.ok}
          tone={nextExam && daysUntil(nextExam.date) <= 3 ? 'amber' : 'primary'}
          value={nextExam ? relativeDay(nextExam.date) : 'None'}
          hint={nextExam
            ? `${nextExam.subjectName} · ${[fmtDate(nextExam.date, { day: 'numeric', month: 'short' }), nextExam.time].filter(Boolean).join(', ')}`
            : 'No exams scheduled'}
        />
        <ActionCard
          to={fees.ok ? `/student/fees?semester=${encodeURIComponent(fees.semesterId || '')}` : '/student/fees'}
          label="Fees"
          failed={!fees.ok}
          tone={fee?.tone}
          value={fee?.value}
          hint={fee?.hint}
        />
        <ActionCard
          to={admitInfo?.to || '/student/exams'}
          label="Admit card"
          failed={!admit.ok}
          tone={admitInfo?.tone}
          value={admitInfo?.value}
          hint={admitInfo?.hint}
        />
        <ActionCard
          to={latest ? `/student/results?semester=${encodeURIComponent(latest.semesterId)}` : '/student/results'}
          label="Latest result"
          failed={!result.ok}
          tone={!latest ? 'neutral' : latest.withheld || latest.pending ? 'amber' : latest.passed ? 'teal' : 'rose'}
          value={!latest ? 'Not yet'
            : latest.percentage !== null && latest.percentage !== undefined ? `${latest.percentage}%`
              : latest.withheld ? 'Withheld' : latest.pending ? 'Awaited' : 'Published'}
          hint={latest ? `${latest.semesterName} · ${latest.scope === 'internal' ? 'internal' : 'final'} · ${fmtDate(latest.publishedAt)}` : 'No result published'}
        />
        <ActionCard
          to="/student/requests"
          label="My requests"
          failed={!requests.ok}
          tone={requests.returned ? 'rose' : requests.pending ? 'amber' : 'neutral'}
          value={requests.pending ? `${requests.pending} open` : requests.returned ? `${requests.returned} returned` : 'None open'}
          hint={requests.returned
            ? `${plural(requests.returned, 'request')} returned to you for correction`
            : requests.items?.[0]
              ? `${requests.items[0].title}${requests.items[0].nextRole ? ` · with ${requests.items[0].nextRole}` : ''}`
              : 'Nothing waiting for a decision'}
        />
      </div>

      <div className="sd-row even">
        <Card className="sd-card">
          <div className="card-title">
            <div>
              <h2>Attendance by subject</h2>
              <span>{attendance.ok ? `Minimum ${attendance.threshold}% per subject` : ''}</span>
            </div>
            <Link to="/student/attendance" className="btn small ghost">Details</Link>
          </div>
          <AttendanceBars attendance={attendance} onRetry={reload} />
        </Card>

        <Card className="sd-card">
          <div className="card-title">
            <div><h2>Pending assignments</h2><span>Oldest due date first</span></div>
            <Link to="/student/assignments" className="btn small ghost">All</Link>
          </div>
          {!assignments.ok ? <LoadFailed onRetry={reload} /> : assignments.items.length ? (
            <ul className="sd-list">
              {assignments.items.map((a) => (
                <li key={a._id} className="sd-notice">
                  <div className="sd-notice-top">
                    <strong>{a.title}</strong>
                    {a.overdue ? <Badge tone="danger">Overdue</Badge> : <time>{a.dueDate ? fmtDate(a.dueDate, { day: 'numeric', month: 'short' }) : 'No due date'}</time>}
                  </div>
                  <p>{a.subjectName}</p>
                </li>
              ))}
            </ul>
          ) : <Empty message="No pending assignments" />}
        </Card>
      </div>

      <div className="sd-row even">
        <Card className="sd-card">
          <div className="card-title"><h2>Announcements</h2><Link to="/student/notices" className="btn small ghost">All</Link></div>
          {!announcements.ok ? <LoadFailed onRetry={reload} /> : announcements.items.length ? (
            <ul className="sd-list">
              {announcements.items.map((n) => (
                <li key={n._id} className="sd-notice">
                  <div className="sd-notice-top">
                    <strong>{n.title || 'Notice'}</strong>
                    <time>{fmtDate(n.date || n.createdAt, { day: 'numeric', month: 'short' })}</time>
                  </div>
                  {n.content && <p>{n.content}</p>}
                </li>
              ))}
            </ul>
          ) : <Empty message="No announcements" />}
        </Card>

        <Card className="sd-card">
          <div className="card-title">
            <h2>Upcoming events</h2>
            <Link to="/student/events" className="btn small ghost">Calendar</Link>
          </div>
          {!events.ok ? <LoadFailed onRetry={reload} /> : events.items.length ? (
            <div className="sd-events">
              {events.items.map((e) => (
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
    </div>
  );
}

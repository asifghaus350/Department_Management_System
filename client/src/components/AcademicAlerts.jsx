import { Link } from 'react-router-dom';
import useFetch from '../api/useFetch';
import { StatCard } from './UI';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const EVENTS = { events: ['attendance.updated', 'attendance.corrected', 'timetable.updated', 'workload.updated'] };

// Step 04.7 academic follow-up cards for HOD and Dean dashboards. Every count
// comes from the same role-scoped report the card links to, so the number on
// the dashboard and the drill-down list always agree.
export default function AcademicAlerts({ basePath }) {
  const now = new Date();
  const monthStart = ymd(new Date(now.getFullYear(), now.getMonth(), 1));
  const today = ymd(now);
  const ahead = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30));
  const shortage = useFetch('/api/step047/reports/student_shortage_report?limit=1', EVENTS);
  const corrections = useFetch('/api/step047/reports/attendance_corrections?status=Pending&limit=1', EVENTS);
  const compliance = useFetch(`/api/step047/reports/faculty_attendance_compliance?from=${monthStart}&to=${today}&limit=1`, EVENTS);
  const makeup = useFetch(`/api/step047/reports/rescheduled_makeup_classes?from=${today}&to=${ahead}&limit=1`, EVENTS);
  const value = (query, pick) => (query.error ? '—' : query.data ? pick(query.data.summary || {}) ?? 0 : '…');
  const link = (report) => `${basePath}/academic-reports?report=${report}`;
  return (
    <div className="stat-grid four">
      <Link className="stat-link" to={link('student_shortage_report')}>
        <StatCard label="Students below threshold" value={value(shortage, (s) => s.studentsShort)} hint="Configured minimum attendance" tone="rose" />
      </Link>
      <Link className="stat-link" to={link('attendance_corrections')}>
        <StatCard label="Pending corrections" value={value(corrections, (s) => s.pending)} hint="Attendance correction requests" tone="amber" />
      </Link>
      <Link className="stat-link" to={link('faculty_attendance_compliance')}>
        <StatCard
          label="Registers not submitted"
          value={value(compliance, (s) => s.notSubmitted)}
          hint={compliance.data ? `This month · ${compliance.data.summary?.unconfirmed ?? 0} delivery unconfirmed` : 'This month'}
          tone="primary"
        />
      </Link>
      <Link className="stat-link" to={link('rescheduled_makeup_classes')}>
        <StatCard label="Upcoming makeup classes" value={value(makeup, (s) => s.makeupPending)} hint="Next 30 days, not yet delivered" tone="teal" />
      </Link>
    </div>
  );
}

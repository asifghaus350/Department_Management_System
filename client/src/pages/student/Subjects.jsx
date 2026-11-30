import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Card, Empty, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';
import '../../styles/portal.css';

const TYPE_TONE = { Theory: 'primary', Lab: 'success', Elective: 'warning', Project: 'neutral' };

export default function Subjects() {
  const { data, loading, error, reload } = useFetch('/api/student/subjects');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { student, subjects, totalCredits } = data;
  const labs = subjects.filter((s) => s.type === 'Lab').length;

  return (
    <>
      <PageHeader
        title="My subjects"
        subtitle={`${student.courseName || 'Course'} · ${student.semesterName || student.semesterId || 'Semester not set'}`}
      />

      <div className="stat-grid three">
        <StatCard label="Subjects" value={subjects.length} hint="This semester" tone="primary" />
        <StatCard label="Total credits" value={totalCredits} hint="Sum of all subjects" tone="teal" />
        <StatCard label="Labs / practicals" value={labs} hint={`${subjects.length - labs} theory & others`} tone="amber" />
      </div>

      {!subjects.length ? (
        <Card><Empty message="No subjects added for your semester yet. Contact the department office." /></Card>
      ) : (
        <div className="pt-cards">
          {subjects.map((s) => {
            const a = s.attendance;
            const pct = a?.percentage;
            return (
              <Card className="pt-card" key={s._id}>
                <div className="pt-card-head">
                  <div>
                    <span className="pt-code">{s.subjectId}</span>
                    <h3 style={{ marginTop: 8 }}>{s.name}</h3>
                  </div>
                  <span className={`badge ${TYPE_TONE[s.type] || 'neutral'}`}>{s.type || 'Theory'}</span>
                </div>

                <dl className="pt-kv">
                  <div><dt>Credits</dt><dd>{s.credits || '—'}</dd></div>
                  <div>
                    <dt>Faculty</dt>
                    <dd>{s.faculty.length ? s.faculty.map((f) => f.name).join(', ') : 'Not assigned'}</dd>
                  </div>
                  {s.faculty[0]?.cabin && <div><dt>Cabin</dt><dd>{s.faculty[0].cabin}</dd></div>}
                  {s.faculty[0]?.officeHours && <div><dt>Office hours</dt><dd>{s.faculty[0].officeHours}</dd></div>}
                  <div><dt>Classes / week</dt><dd>{s.weeklyClasses || '—'}</dd></div>
                </dl>

                <div>
                  <div className="pt-progress-row">
                    <span className="muted-sm">Attendance</span>
                    <strong className={a?.short ? 'text-danger' : ''}>
                      {pct === null || pct === undefined ? 'No classes yet' : `${pct}% (${a.present}/${a.total})`}
                    </strong>
                  </div>
                  <div className={`pt-progress ${pct === null ? 'none' : a?.short ? 'short' : ''}`}>
                    <span style={{ width: `${pct ?? 0}%` }} />
                  </div>
                </div>

                <div className="pt-card-foot">
                  {s.syllabusUrl ? (
                    <a className="btn small ghost" href={s.syllabusUrl} target="_blank" rel="noreferrer">Syllabus</a>
                  ) : (
                    <span className="muted-sm">Syllabus not uploaded</span>
                  )}
                  <Link className="btn small ghost" to="/student/attendance">Attendance details</Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

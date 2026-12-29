import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, Empty, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';
import '../../styles/student-academics.css';

const TYPE_TONE = { Theory: 'primary', Lab: 'success', Elective: 'warning', Project: 'neutral' };
const REG_TONE = { Pending: 'warning', Approved: 'success', Rejected: 'danger' };
const capital = (d = '') => d.charAt(0) + d.slice(1).toLowerCase();

function SubjectCard({ s, current }) {
  const a = s.attendance;
  const pct = a?.percentage;
  return (
    <Card className="pt-card">
      <div className="pt-card-head">
        <div>
          <span className="pt-code">{s.subjectId}</span>
          <h3 style={{ marginTop: 8 }}>{s.name}</h3>
        </div>
        <span className={`badge ${TYPE_TONE[s.type] || 'neutral'}`}>{s.type}</span>
      </div>

      <dl className="pt-kv">
        <div><dt>Credits</dt><dd>{s.credits || '—'}</dd></div>
        <div><dt>Semester</dt><dd>{s.semesterName}</dd></div>
        <div>
          <dt>Faculty</dt>
          <dd>{s.faculty.length
            ? s.faculty.map((f) => `${f.name}${f.labGroup ? ` (group ${f.labGroup})` : ''}`).join(', ')
            : 'Not assigned yet'}</dd>
        </div>
        {s.faculty[0]?.cabin && <div><dt>Cabin</dt><dd>{s.faculty[0].cabin}</dd></div>}
        {s.faculty[0]?.officeHours && <div><dt>Office hours</dt><dd>{s.faculty[0].officeHours}</dd></div>}
      </dl>

      {current && (
        <div className="sa-slots">
          {s.timetablePending ? (
            <span className="badge warning">Timetable pending</span>
          ) : (
            s.sessions.map((slot, i) => (
              <span key={i} className="sa-slot">
                {capital(slot.day).slice(0, 3)} {slot.time}{slot.room ? ` · ${slot.room}` : ''}{slot.labGroup ? ` · ${slot.labGroup}` : ''}
              </span>
            ))
          )}
        </div>
      )}

      <div>
        <div className="pt-progress-row">
          <span className="muted-sm">Attendance</span>
          <strong className={a?.short ? 'text-danger' : ''}>
            {pct === null || pct === undefined ? 'No classes yet' : `${pct}% (${a.present}/${a.total})`}
          </strong>
        </div>
        <div className={`pt-progress ${pct === null || pct === undefined ? 'none' : a?.short ? 'short' : ''}`}>
          <span style={{ width: `${pct ?? 0}%` }} />
        </div>
      </div>

      <div className="pt-card-foot">
        {s.syllabusUrl
          ? <a className="btn small ghost" href={s.syllabusUrl} target="_blank" rel="noreferrer">Syllabus</a>
          : <span className="muted-sm">Syllabus not uploaded</span>}
        {current && <Link className="btn small ghost" to="/student/attendance">Attendance details</Link>}
      </div>
    </Card>
  );
}

function Electives({ onChange }) {
  const { data, loading, error, reload } = useFetch('/api/student/electives');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [err, setErr] = useState('');
  // This card loads after the page, so the page's own #hash scroll runs too
  // early for it. Scroll here once the card is actually on screen.
  const location = useLocation();
  const hasGroups = Boolean(data?.groups?.length);
  useEffect(() => {
    if (hasGroups && location.hash === '#electives') {
      document.getElementById('electives')?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [hasGroups, location.hash]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (!data.groups.length) return null;

  const act = async (fn, okText, key) => {
    setBusy(key);
    setErr('');
    setMessage('');
    try {
      await fn();
      setMessage(okText);
      reload();
      onChange();
    } catch (e) {
      setErr(apiMessage(e, 'Could not save your choice'));
    } finally {
      setBusy('');
    }
  };

  const status = data.blocked
    ? 'Elective selection is not available for your current enrolment status.'
    : data.open
      ? `Selection is open${data.deadline ? ` until ${fmtDate(data.deadline)}` : ''}. Pick one subject in each group; the HOD approves it.`
      : data.enabled
        ? `Selection closed${data.deadline ? ` on ${fmtDate(data.deadline)}` : ''}.`
        : 'Elective selection has not opened yet.';

  return (
    <Card id="electives">
      <div className="card-title">
        <div><h2>Electives</h2><span>{status}</span></div>
        <Badge tone={data.open && !data.blocked ? 'success' : 'neutral'}>{data.open && !data.blocked ? 'Open' : 'Closed'}</Badge>
      </div>
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={err} onClose={() => setErr('')} />
      {data.groups.map((g) => {
        const locked = g.subjects.some((s) => s.registration?.status === 'Approved');
        return (
          <div key={g.name} className="sa-elective-group">
            <h3>{g.name}</h3>
            <div className="sa-elective-list">
              {g.subjects.map((s) => {
                const reg = s.registration;
                const canPick = data.open && !data.blocked && !locked && !reg;
                return (
                  <div key={s.subjectId} className={`sa-elective ${reg ? `is-${reg.status.toLowerCase()}` : ''}`}>
                    <div>
                      <strong>{s.name}</strong>
                      <small>{s.subjectId}{s.credits ? ` · ${s.credits} credits` : ''}</small>
                      {reg?.remark && <small>Note: {reg.remark}</small>}
                    </div>
                    <div className="row-actions">
                      {reg && <Badge tone={REG_TONE[reg.status]}>{reg.status === 'Pending' ? 'Awaiting approval' : reg.status}</Badge>}
                      {canPick && (
                        <button type="button" className="btn small primary" disabled={Boolean(busy)}
                          onClick={() => act(() => api.post('/api/student/electives', { subjectId: s.subjectId }), 'Choice submitted for approval', s.subjectId)}>
                          {busy === s.subjectId ? 'Saving…' : 'Choose'}
                        </button>
                      )}
                      {reg?.status === 'Pending' && data.open && !data.blocked && (
                        <button type="button" className="btn small ghost" disabled={Boolean(busy)}
                          onClick={() => act(() => api.delete(`/api/student/electives/${reg._id}`), 'Choice withdrawn', reg._id)}>
                          Withdraw
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </Card>
  );
}

export default function Subjects() {
  const [semesterId, setSemesterId] = useState('');
  const url = `/api/student/subjects${semesterId ? `?semesterId=${encodeURIComponent(semesterId)}` : ''}`;
  const { data, loading, error, reload } = useFetch(url);
  const location = useLocation();

  useEffect(() => {
    if (data && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [data, location.hash]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { student, semester, semesters, subjects, totalCredits, electiveRequests, timetablePublished } = data;
  const labs = subjects.filter((s) => s.type === 'Lab').length;
  const current = semester.current;

  return (
    <>
      <PageHeader
        title="Subjects & faculty"
        subtitle={[student.courseName, semester.name, semester.section && `Section ${semester.section}`, semester.labGroup && `Lab group ${semester.labGroup}`]
          .filter(Boolean).join(' · ')}
        action={semesters.length > 1 && (
          <select value={semester.semesterId} onChange={(e) => setSemesterId(e.target.value)} aria-label="Semester">
            {semesters.map((s) => <option key={s.semesterId} value={s.semesterId}>{s.name}{s.current ? ' (current)' : ''}</option>)}
          </select>
        )}
      />

      {!current && <p className="pt-hint info">You are viewing an earlier semester. This record is read-only.</p>}
      {current && timetablePublished === false && (
        <p className="pt-hint info">Timetable pending — class timings will appear once your department publishes the timetable.</p>
      )}

      <div className="stat-grid three">
        <StatCard label="Subjects" value={subjects.length} hint={current ? 'This semester' : semester.name} tone="primary" />
        <StatCard label="Total credits" value={totalCredits} hint="Core + approved electives" tone="teal" />
        <StatCard label="Labs / practicals" value={labs} hint={`${subjects.length - labs} theory & others`} tone="amber" />
      </div>

      {!subjects.length ? (
        <Card><Empty message="No subjects added for this semester yet. Contact the department office." /></Card>
      ) : (
        <div className="pt-cards">
          {subjects.map((s) => <SubjectCard key={s.subjectId} s={s} current={current} />)}
        </div>
      )}

      {!current && electiveRequests.length > 0 && (
        <Card>
          <div className="card-title"><h2>Elective requests</h2></div>
          {electiveRequests.map((r) => (
            <p key={r._id}>{r.name} · <Badge tone={REG_TONE[r.status]}>{r.status}</Badge></p>
          ))}
        </Card>
      )}

      {current && <Electives onChange={reload} />}
    </>
  );
}

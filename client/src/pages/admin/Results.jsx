import { useState } from 'react';
import useRemoteDraft from '../../api/useRemoteDraft';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, Empty, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import MarkSheetEditor from '../../components/MarkSheetEditor';
import { fmtDate, naturalSort } from '../../utils/format';
import '../../styles/portal.css';

const TONE = { 'Not started': 'neutral', Draft: 'warning', Submitted: 'success' };

export default function Results() {
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const [courseId, setCourseId] = useState('');
  const [semesterId, setSemesterId] = useState('');

  if (courses.loading || semesters.loading) return <Loading />;
  const courseList = courses.data || [];
  const activeCourse = courseId || courseList[0]?.courseId || '';
  const sems = (semesters.data || []).filter((s) => s.courseId === activeCourse).sort(naturalSort);
  const activeSem = sems.some((s) => s.semesterId === semesterId) ? semesterId : sems[0]?.semesterId || '';

  return (
    <>
      <PageHeader title="Results" subtitle="Set the marks pattern, track marks entry and publish results" />
      <Card style={{ marginBottom: 16 }}>
        <div className="pt-toolbar" style={{ marginBottom: 10 }}>
          <Field label="Course">
            <select value={activeCourse} onChange={(e) => { setCourseId(e.target.value); setSemesterId(''); }}>
              {courseList.map((c) => <option key={c._id} value={c.courseId}>{c.courseId} — {c.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="pt-chips" style={{ marginBottom: 0 }}>
          {sems.map((s) => (
            <button key={s._id} className={`pt-chip ${activeSem === s.semesterId ? 'active' : ''}`} onClick={() => setSemesterId(s.semesterId)}>
              {s.name}
            </button>
          ))}
          {!sems.length && <span className="muted-sm">This course has no semesters.</span>}
        </div>
      </Card>
      {activeSem ? <SemesterResults key={activeSem} semesterId={activeSem} /> : <Card><Empty message="Pick a semester" /></Card>}
    </>
  );
}

function SemesterResults({ semesterId }) {
  const { data, loading, error, reload } = useFetch(`/api/results/overview?semesterId=${encodeURIComponent(semesterId)}`);
  const [scheme, setScheme, conflict, discard] = useRemoteDraft(data ? {
    components: data.scheme.components, passPercent: data.scheme.passPercent
  } : null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [openSubject, setOpenSubject] = useState('');
  const [confirmPublish, setConfirmPublish] = useState(false);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (!data || !scheme) return null;

  const published = data.scheme.published;
  const maxTotal = scheme.components.reduce((n, c) => n + (Number(c.max) || 0), 0);
  const submitted = data.subjects.filter((s) => s.status === 'Submitted').length;

  const run = async (fn, okMsg) => {
    setBusy(true);
    setMessage('');
    setErrorMessage('');
    try {
      await fn();
      setMessage(okMsg);
      reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Action failed'));
    } finally {
      setBusy(false);
    }
  };

  const saveScheme = (e) => {
    e.preventDefault();
    if (conflict) return;
    run(async () => {
      await api.put(`/api/results/scheme/${semesterId}`, scheme);
      discard();
    }, 'Marks pattern saved');
  };
  const setComp = (i, key, value) =>
    setScheme({ ...scheme, components: scheme.components.map((c, idx) => (idx === i ? { ...c, [key]: value } : c)) });

  return (
    <>
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      {conflict && <div role="alert">The marks pattern changed elsewhere. Your edits are preserved; reload before saving.
        <button className="btn ghost" onClick={discard}>Discard edits and load latest</button>
      </div>}

      <div className={`pt-banner ${published ? 'ok' : data.ready ? 'warn' : ''}`}>
        <div>
          <h2>{published ? 'Result published' : data.ready ? 'All marks submitted — ready to publish' : 'Marks entry in progress'}</h2>
          <p>
            {published
              ? `Students can see their result since ${fmtDate(data.scheme.publishedAt)}.`
              : `${submitted} of ${data.subjects.length} subjects submitted by faculty.`}
          </p>
        </div>
        {published ? (
          <button className="btn ghost" disabled={busy} onClick={() => run(() => api.post(`/api/results/publish/${semesterId}`, { published: false }), 'Result hidden from students')}>
            Unpublish
          </button>
        ) : (
          <button className="btn primary" disabled={busy || !data.subjects.length} onClick={() => (data.ready ? run(() => api.post(`/api/results/publish/${semesterId}`, { published: true }), 'Result published') : setConfirmPublish(true))}>
            Publish result
          </button>
        )}
      </div>

      <div className="stat-grid four">
        <StatCard label="Students" value={data.studentCount} tone="primary" />
        <StatCard label="Subjects" value={data.subjects.length} tone="violet" />
        <StatCard label="Submitted" value={`${submitted}/${data.subjects.length}`} tone="teal" />
        <StatCard label="Fails (so far)" value={data.subjects.reduce((n, s) => n + s.failed, 0)} hint="Across all subjects" tone="rose" />
      </div>

      <div className="pt-two">
        <Card>
          <div className="card-title"><h2>Subjects</h2><span>Faculty enter marks from their portal</span></div>
          <DataTable
            rows={data.subjects}
            empty="No subjects in this semester"
            columns={[
              { key: 'subjectId', label: 'Code', render: (s) => <span className="pt-code">{s.subjectId}</span> },
              { key: 'name', label: 'Subject', render: (s) => <><strong>{s.name}</strong><div className="muted-sm">{s.faculty.join(', ') || 'No faculty allotted'}</div></> },
              { key: 'entered', label: 'Entered', render: (s) => `${s.entered}/${data.studentCount}` },
              { key: 'status', label: 'Status', render: (s) => <span className={`badge ${TONE[s.status]}`}>{s.status}</span> },
              {
                key: 'a', label: '', render: (s) => (
                  <div className="row-actions">
                    <button className="btn small ghost" onClick={() => setOpenSubject(s.subjectId)}>{s.status === 'Not started' ? 'Enter marks' : 'View / edit'}</button>
                    {s.status === 'Submitted' && (
                      <button className="btn small ghost" disabled={busy} onClick={() => run(() => api.post(`/api/marks/${encodeURIComponent(s.subjectId)}/unlock`), `${s.name} unlocked for faculty`)}>Unlock</button>
                    )}
                  </div>
                )
              }
            ]}
          />
        </Card>

        <Card>
          <div className="card-title"><h2>Marks pattern</h2><span>Total {maxTotal}</span></div>
          <form onSubmit={saveScheme}>
            <div className="pt-heads">
              {scheme.components.map((c, i) => (
                <div className="pt-head-row" key={i} style={{ gridTemplateColumns: 'minmax(0,1fr) 80px 32px' }}>
                  <input placeholder="Component" value={c.name} disabled={published} onChange={(e) => setComp(i, 'name', e.target.value)} />
                  <input type="number" min="1" placeholder="Max" value={c.max} disabled={published} onChange={(e) => setComp(i, 'max', e.target.value)} />
                  <button type="button" className="icon-btn small" disabled={published} aria-label="Remove component" onClick={() => setScheme({ ...scheme, components: scheme.components.filter((_, idx) => idx !== i) })}>×</button>
                </div>
              ))}
              {!published && (
                <button type="button" className="btn small ghost" style={{ justifySelf: 'start' }} onClick={() => setScheme({ ...scheme, components: [...scheme.components, { name: '', max: '' }] })}>
                  + Add component
                </button>
              )}
            </div>
            <Field label="Pass percentage">
              <input type="number" min="0" max="100" value={scheme.passPercent} disabled={published} onChange={(e) => setScheme({ ...scheme, passPercent: e.target.value })} />
            </Field>
            {published
              ? <p className="pt-hint info">Unpublish to change the pattern.</p>
              : <button className="btn primary block" disabled={busy}>Save pattern</button>}
            <p className="muted-sm" style={{ marginTop: 10 }}>
              Changing a component's name after marks are entered hides those marks. Set the pattern before faculty start.
            </p>
          </form>
          <div className="card-title" style={{ marginTop: 18 }}><h2>Grade scale</h2></div>
          <table>
            <tbody>
              {(data.gradeScale || GRADES).map((g) => (
                <tr key={g.grade}><td><strong>{g.grade}</strong></td><td>{g.min}% and above</td><td>{g.points} points</td></tr>
              ))}
              <tr><td><strong>F</strong></td><td>Below pass %</td><td>0 points</td></tr>
            </tbody>
          </table>
        </Card>
      </div>

      {openSubject && (
        <Modal title="Marks" onClose={() => { setOpenSubject(''); reload(); }} width={980}>
          <MarkSheetEditor subjectId={openSubject} isAdmin onChanged={reload} />
        </Modal>
      )}
      {confirmPublish && (
        <Modal title="Publish anyway?" onClose={() => setConfirmPublish(false)}>
          <p>Only {submitted} of {data.subjects.length} subjects are submitted. Students will see incomplete results for the rest.</p>
          <div className="form-actions">
            <button className="btn ghost" onClick={() => setConfirmPublish(false)}>Cancel</button>
            <button className="btn primary" onClick={() => { setConfirmPublish(false); run(() => api.post(`/api/results/publish/${semesterId}`, { published: true }), 'Result published'); }}>Publish</button>
          </div>
        </Modal>
      )}
    </>
  );
}

const GRADES = [
  { grade: 'O', min: 90, points: 10 }, { grade: 'A+', min: 80, points: 9 }, { grade: 'A', min: 70, points: 8 },
  { grade: 'B+', min: 60, points: 7 }, { grade: 'B', min: 50, points: 6 }, { grade: 'C', min: 45, points: 5 },
  { grade: 'P', min: 40, points: 4 }
];

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

const REQ_TONE = { Pending: 'warning', Approved: 'success', Rejected: 'danger' };

// Student-raised requests waiting for this faculty member, plus recent decisions.
function CorrectionRequests({ onChanged }) {
  const list = useFetch('/api/faculty/corrections');
  const [acting, setActing] = useState(null);
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  if (list.loading && !list.data) return null;
  if (list.error) return <ErrorBox message={list.error} onRetry={list.reload} />;
  const rows = (list.data || []).filter((c) => c.raisedBy === 'student');
  if (!rows.length) return null;
  const waiting = rows.filter((c) => c.status === 'Pending' && c.stage === 'Faculty').length;

  const decide = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.put(`/api/faculty/corrections/${acting.row._id}/verify`, { decision: acting.decision, remark });
      setMsg(data.status === 'Approved' ? 'Register corrected' : data.stage === 'HOD' ? 'Verified and sent to the HOD (register is locked)' : 'Request rejected');
      setActing(null);
      list.reload();
      onChanged();
    } catch (e) {
      setErr(apiMessage(e, 'Could not save decision'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="card-title"><h2>Student correction requests</h2><span>{waiting} waiting for you</span></div>
      <Alert message={msg} onClose={() => setMsg('')} />
      <DataTable
        rows={rows}
        columns={[
          { key: 'rollno', label: 'Student' },
          { key: 'class', label: 'Class', render: (c) => <span>{c.subjectId}<br /><small className="muted">{fmtDate(c.attendanceDate)}</small></span> },
          { key: 'change', label: 'Change', render: (c) => `${c.oldStatus} → ${c.newStatus}` },
          { key: 'reason', label: 'Reason' },
          { key: 'status', label: 'Status', render: (c) => <Badge tone={REQ_TONE[c.status]}>{c.status === 'Pending' ? (c.stage === 'Faculty' ? 'Needs your check' : 'With HOD') : c.status}</Badge> },
          {
            key: 'actions', label: '', render: (c) => c.status === 'Pending' && c.stage === 'Faculty' && (
              <div className="row-actions">
                <button className="btn small primary" onClick={() => { setActing({ row: c, decision: 'Verified' }); setRemark(''); setErr(''); }}>Verify</button>
                <button className="btn small danger-ghost" onClick={() => { setActing({ row: c, decision: 'Rejected' }); setRemark(''); setErr(''); }}>Reject</button>
              </div>
            )
          }
        ]}
      />
      {acting && (
        <Modal title={acting.decision === 'Verified' ? 'Verify correction' : 'Reject correction'} onClose={() => setActing(null)}>
          <form className="form-grid" onSubmit={decide}>
            <Alert type="error" message={err} onClose={() => setErr('')} />
            <p>{acting.row.rollno} · {acting.row.subjectId} · {fmtDate(acting.row.attendanceDate)}: {acting.row.oldStatus} → {acting.row.newStatus}</p>
            {acting.decision === 'Verified' && (
              <p className="muted-sm">{acting.row.locked
                ? 'This register is locked. After your verification the HOD approves the change.'
                : 'The register is still open, so the entry is corrected right away.'}</p>
            )}
            <Field label={acting.decision === 'Rejected' ? 'Reason (required, shown to the student)' : 'Note (optional)'}>
              <textarea rows="3" required={acting.decision === 'Rejected'} minLength={acting.decision === 'Rejected' ? 3 : undefined}
                value={remark} onChange={(e) => setRemark(e.target.value)} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setActing(null)}>Cancel</button>
              <button className={`btn ${acting.decision === 'Verified' ? 'primary' : 'danger'}`} disabled={busy}>{busy ? 'Saving…' : acting.decision === 'Verified' ? 'Verify' : 'Reject'}</button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}

export default function FacultyAttendance() {
  const dashboard = useFetch('/api/faculty/allocations');
  const [searchParams] = useSearchParams();
  const [subjectId, setSubjectId] = useState(searchParams.get('subject') || '');
  const [section, setSection] = useState(searchParams.get('section') || '');
  const [labGroup, setLabGroup] = useState(searchParams.get('labGroup') || '');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [students, setStudents] = useState([]);
  const [lock, setLock] = useState({ locked: false, lockDays: 3 });
  const [present, setPresent] = useState([]);
  const dirty = useRef(false);
  const [conflict, setConflict] = useState(false);
  const rosterUrl = subjectId && date
    ? `/api/attendance/students?subjectId=${subjectId}&date=${date}${section ? `&section=${encodeURIComponent(section)}` : ''}${labGroup ? `&labGroup=${encodeURIComponent(labGroup)}` : ''}` : '';
  const roster = useFetch(rosterUrl);
  const loadingStudents = roster.loading;
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dirty.current = false;
    setConflict(false);
    setStudents([]);
  }, [rosterUrl]);
  useEffect(() => {
    if (!roster.data) return;
    if (dirty.current) { setConflict(true); return; }
    setStudents(roster.data.students);
    setLock({ locked: Boolean(roster.data.locked), lockDays: roster.data.lockDays ?? 3 });
    setPresent(roster.data.students.filter((s) => s.status === 'Present').map((s) => s.rollno));
  }, [roster.data]);

  if (dashboard.loading) return <Loading />;
  if (dashboard.error) return <ErrorBox message={dashboard.error} onRetry={dashboard.reload} />;

  const toggle = (rollno) => {
    dirty.current = true;
    setPresent((current) =>
      current.includes(rollno) ? current.filter((value) => value !== rollno) : [...current, rollno]
    );
  };

  const submit = async (event) => {
    event.preventDefault();
    if (conflict || roster.denied) return;
    setMessage('');
    setErrorMessage('');
    setBusy(true);
    try {
      const { data } = await api.post('/api/attendance', { subjectId, attendanceDate: date, presentRollnos: present, section, labGroup });
      setMessage(`Saved ${data.present} present / ${data.total} students`);
      dirty.current = false;
      setStudents((current) => current.map((s) => ({
        ...s, status: present.includes(s.rollno) ? 'Present' : 'Absent'
      })));
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not save attendance'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Attendance" subtitle="Mark attendance for your subjects" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      {roster.error && <ErrorBox message={roster.error} onRetry={roster.reload} />}
      {conflict && <div role="alert" className="pt-hint warn">
        The attendance roster changed. Your selections are preserved; saving is paused.
        <button type="button" className="btn ghost" onClick={() => {
          dirty.current = false; setConflict(false);
          setStudents(roster.data.students);
          setPresent(roster.data.students.filter((s) => s.status === 'Present').map((s) => s.rollno));
        }}>Discard selections and load latest</button>
      </div>}
      <Card className="form-card">
        <div className="form-grid two">
          <Field label="Subject">
            <select value={subjectId} onChange={(e) => {
              const allocation = (dashboard.data.allocations || []).find((a) => a.subjectId === e.target.value);
              setSection(allocation?.section || '');
              setLabGroup(allocation?.labGroup || '');
              setSubjectId(e.target.value);
            }}>
              <option value="">Select subject</option>
              {(dashboard.data.allocations || []).map((a) => (
                <option key={a._id} value={a.subjectId}>{a.subjectName} · {a.semesterId}{a.section ? ` · Sec ${a.section}` : ''}</option>
              ))}
            </select>
          </Field>
          <Field label="Date">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
      </Card>

      <CorrectionRequests onChanged={() => setDate((d) => d)} />

      {subjectId && lock.locked && (
        <p className="pt-hint bad">
          This register was submitted more than {lock.lockDays} day(s) ago and is locked. Changes now go through a correction request approved by the HOD.
        </p>
      )}

      {subjectId && !roster.denied && (
        <form onSubmit={submit}>
          <Card>
            <div className="card-title">
              <h2>Students</h2>
              <span>{present.length} of {students.length} present</span>
            </div>
            {loadingStudents ? <Loading /> : students.length ? (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Roll no</th><th>Name</th><th>Present</th></tr></thead>
                  <tbody>
                    {students.map((student) => (
                      <tr key={student.rollno}>
                        <td>{student.rollno}</td>
                        <td>{student.name}</td>
                        <td>
                          <input type="checkbox" checked={present.includes(student.rollno)}
                            onChange={() => toggle(student.rollno)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="muted">No students in this subject's semester.</p>}
          </Card>
          <div className="form-actions">
            <button className="btn primary" disabled={!students.length || busy || lock.locked}>
              {busy ? 'Saving…' : 'Submit attendance'}
            </button>
          </div>
        </form>
      )}
    </>
  );
}

import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

export default function ExamCellResults() {
  const sessions = useFetch('/api/exam-cell/sessions');
  const subjects = useFetch('/api/subjects');
  const requests = useFetch('/api/exam-cell/results/revaluation-requests');
  const [sessionId, setSessionId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [rollno, setRollno] = useState('');
  const [score, setScore] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [review, setReview] = useState(null);
  const [revised, setRevised] = useState('');
  const [remark, setRemark] = useState('');
  const [processed, setProcessed] = useState([]);
  const session = sessions.data?.find((row) => row.sessionId === sessionId);
  const scheme = useFetch(session ? `/api/results/scheme/${encodeURIComponent(session.semesterId)}` : '', Boolean(session));
  const external = scheme.data?.components?.filter((component) => /external|end|final/i.test(component.key)) || [];
  const validScore = external.length === 1 && score.trim() !== '' && Number.isFinite(Number(score))
    && Number(score) >= 0 && Number(score) <= external[0].max;

  async function run(action) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { await action(); } catch (err) { setError(apiMessage(err, 'The operation could not be completed.')); }
    finally { setBusy(false); }
  }
  if (sessions.loading || subjects.loading) return <Loading />;
  if (sessions.error || subjects.error) return <ErrorBox message={sessions.error || subjects.error}
    onRetry={() => { sessions.reload(); subjects.reload(); }} />;

  return <>
    <PageHeader title="Marks & results" subtitle="Examination-office marks entry, publication and revaluation" />
    <Alert type="error" message={error} onClose={() => setError('')} />
    <Alert message={message} onClose={() => setMessage('')} />
    <Card className="form-card">
      <h2>External marks</h2>
      <div className="form-grid">
        <Field label="Examination session"><select disabled={busy} value={sessionId} onChange={(event) => {
          setSessionId(event.target.value); setSubjectId(''); setScore(''); setProcessed([]);
        }}>
          <option value="">Select session</option>
          {(sessions.data || []).map((row) => <option key={row.sessionId} value={row.sessionId}>{row.name} · {row.sessionId}</option>)}
        </select></Field>
        <Field label="Subject"><select disabled={!session || busy} value={subjectId} onChange={(event) => setSubjectId(event.target.value)}>
          <option value="">Select subject</option>
          {(subjects.data || []).filter((row) => row.semesterId === session?.semesterId)
            .map((row) => <option key={row.subjectId} value={row.subjectId}>{row.name} · {row.subjectId}</option>)}
        </select></Field>
        <Field label="Student roll number"><input disabled={busy} value={rollno} onChange={(event) => setRollno(event.target.value)} /></Field>
        <Field label={`External marks${external.length === 1 ? ` / ${external[0].max}` : ''}`}>
          <input type="number" min="0" max={external[0]?.max} step="any" disabled={busy || external.length !== 1}
            value={score} onChange={(event) => setScore(event.target.value)} />
        </Field>
      </div>
      {scheme.error && <ErrorBox message={scheme.error} onRetry={scheme.reload} />}
      {session && !scheme.loading && external.length !== 1 && <p className="muted">This entry workflow requires one configured external component.</p>}
      <div className="form-actions"><button className="btn primary" disabled={busy || !subjectId || !rollno.trim() || !validScore}
        onClick={() => run(async () => {
          const { data } = await api.post('/api/exam-cell/results/external-marks', { sessionId, subjectId, rollno: rollno.trim(), externalMarks: Number(score) });
          setMessage(`${data.message} · ${data.marks.status}${data.marks.total === null ? '' : ` · total ${data.marks.total}`}`);
        })}>{busy ? 'Saving…' : 'Save external marks'}</button></div>
    </Card>
    <Card>
      <h2>Process and publish</h2>
      <p className="muted">Publishes the selected semester using this examination session's marks. Incomplete assessments remain pending. Earlier publication versions are retained.</p>
      <button className="btn primary" disabled={!session || busy} onClick={() => setConfirming(true)}>Publish semester results</button>
      {!!processed.length && <DataTable rows={processed} columns={[
        { key: 'rollno', label: 'Roll number' }, { key: 'subjectId', label: 'Subject' },
        { key: 'totalMarks', label: 'Total' }, { key: 'grade', label: 'Grade' }, { key: 'status', label: 'Status' }
      ]} />}
    </Card>
    <Card>
      <h2>Revaluation requests</h2>
      {requests.loading ? <Loading /> : requests.error ? <ErrorBox message={requests.error} onRetry={requests.reload} /> :
        <DataTable rows={requests.data || []} columns={[
          { key: 'rollno', label: 'Student' }, { key: 'subjectId', label: 'Subject' },
          { key: 'sessionId', label: 'Examination' }, { key: 'reason', label: 'Reason' },
          { key: 'status', label: 'Status' }, { key: 'action', label: 'Review', render: (row) =>
            ['Pending', 'Under Review'].includes(row.status) && <button className="btn small ghost" disabled={busy}
              onClick={() => { setReview(row); setRevised(''); setRemark(''); }}>Review</button> }
        ]} />}
    </Card>
    {confirming && <Modal title="Publish semester results" onClose={() => !busy && setConfirming(false)}>
      <p>Publish {session?.semesterId} using examination {sessionId}? Students will receive their own published records.</p>
      <button className="btn primary" disabled={busy} onClick={() => run(async () => {
        const { data } = await api.post(`/api/exam-cell/results/finalize/${encodeURIComponent(session.semesterId)}`, { sessionId });
        setProcessed(data.rows || []); setMessage(data.message || 'Results published'); setConfirming(false);
      })}>{busy ? 'Publishing…' : 'Confirm publication'}</button>
    </Modal>}
    {review && <Modal title={`Review ${review.rollno} · ${review.subjectId}`} onClose={() => !busy && setReview(null)}>
      <Field label="Revised external marks"><input type="number" min="0" step="any" value={revised}
        disabled={busy} onChange={(event) => setRevised(event.target.value)} /></Field>
      <Field label="Review remarks"><textarea disabled={busy} value={remark} onChange={(event) => setRemark(event.target.value)} /></Field>
      <div className="form-actions">{['Approved', 'Rejected'].map((status) => <button key={status} className="btn primary"
        disabled={busy || (status === 'Approved' && (revised.trim() === '' || !Number.isFinite(Number(revised)) || Number(revised) < 0))}
        onClick={() => run(async () => {
          await api.put(`/api/student/results/revaluation-requests/${review._id}/review`, {
            status, remark, ...(status === 'Approved' ? { revisedExternalMarks: Number(revised) } : {})
          });
          setMessage(`Revaluation ${status.toLowerCase()}`); setReview(null); requests.reload();
        })}>{status === 'Approved' ? 'Approve revised marks' : 'Reject request'}</button>)}</div>
    </Modal>}
  </>;
}

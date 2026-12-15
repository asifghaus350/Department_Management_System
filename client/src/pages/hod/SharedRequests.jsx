import { useEffect, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';

export default function HodSharedRequests() {
  const [direction, setDirection] = useState('all');
  const [status, setStatus] = useState('all');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ toDepartment: '', subjectId: '', semesterId: '', section: '', batch: '', requiredHours: 4, proposedFacultyId: '', startDate: '', endDate: '', reason: '' });
  const requestUrl = `/api/dean/shared-requests?${new URLSearchParams({
    ...(direction !== 'all' ? { direction } : {}),
    ...(status !== 'all' ? { status } : {})
  }).toString()}`;
  const { data, loading, error, reload } = useFetch(requestUrl, {
    events: ['sharedRequest.created', 'sharedRequest.recommended', 'sharedRequest.approved',
      'sharedRequest.rejected', 'sharedRequest.updated'],
    refetchOnFocus: true
  });
  const [recommendationRequest, setRecommendationRequest] = useState(null);
  const [recommendation, setRecommendation] = useState('');
  const [optionsError, setOptionsError] = useState('');
  const options = useFetch(`/api/dean/shared-requests/options${form.toDepartment ? `?toDepartment=${encodeURIComponent(form.toDepartment)}` : ''}`);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (options.error) setOptionsError(options.error);
  }, [options.error]);

  if (loading || options.loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post('/api/dean/shared-requests', {
        ...form,
        requiredHours: Number(form.requiredHours),
        subjectName: options.data?.subjects?.find((s) => s.subjectId === form.subjectId)?.name || ''
      });
      setOpen(false);
      setMessage('Request submitted to the receiving HOD and Dean');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not submit request')); }
    finally { setBusy(false); }
  };

  const changeDepartment = (toDepartment) => setForm({
    ...form, toDepartment, proposedFacultyId: '', semesterId: '', subjectId: ''
  });
  const recommend = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.put(`/api/dean/shared-requests/${recommendationRequest._id}/recommend`, { recommendation });
      setRecommendationRequest(null);
      setRecommendation('');
      setMessage('Recommendation submitted to the Dean');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not recommend request')); }
    finally { setBusy(false); }
  };

  const statusText = (r) => r.status === 'Forwarded' && r.forwardedTo
    ? `Dean recommended – ${r.forwardedTo} decision pending`
    : r.status;

  return (
    <>
      <PageHeader
        title="Shared faculty requests"
        subtitle="Ask another department's faculty for a subject"
        action={<button className="btn primary" onClick={() => setOpen(true)}>+ New request</button>}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Alert type="error" message={optionsError} onClose={() => setOptionsError('')} />
      <Card>
        <div className="form-actions">
          <Field label="Direction">
            <select value={direction} onChange={(e) => setDirection(e.target.value)}>
              <option value="all">All requests</option><option value="incoming">Incoming</option><option value="outgoing">Outgoing</option>
            </select>
          </Field>
          <Field label="Status">
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              {['Pending HOD', 'Pending Dean', 'Approved', 'Rejected', 'Returned', 'Forwarded'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
        </div>
        <DataTable
          columns={[
            { key: 'requestId', label: 'ID' },
            { key: 'toDepartment', label: 'From → To', render: (r) => `${r.fromDepartment} → ${r.toDepartment}` },
            { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId },
            { key: 'proposedFacultyName', label: 'Faculty' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : 'warning'}>{statusText(r)}</Badge> },
            { key: 'pendingWith', label: 'Pending with', render: (r) => r.pendingWith || '—' },
             { key: 'hodRecommendation', label: 'Receiving HOD', render: (r) => r.hodRecommendation || '—' },
             { key: 'action', label: 'Action', render: (r) => r.action || '—' },
             { key: 'history', label: 'Decision history', render: (r) => (
              <div className="hod-history">
                {(r.history || []).map((h, i) => <p key={i}>{h.action} by {h.actor} · {h.comment || '—'} · {new Date(h.at).toLocaleString()}</p>)}
              </div>
            ) }
          ]}
           rows={(data || []).map((r) => ({ ...r, action: r.status === 'Pending HOD' ? (
             <button className="btn small primary" onClick={() => setRecommendationRequest(r)}>Recommend</button>
           ) : null }))}
          empty="No shared faculty requests"
        />
      </Card>

      {open && (
        <Modal title="Request faculty from another department" onClose={() => setOpen(false)} width={640}>
          <form onSubmit={submit} className="form-grid">
            <Field label="To department">
              <select required value={form.toDepartment} onChange={(e) => setForm({ ...form, toDepartment: e.target.value })}>
                <option value="">Select department</option>
                {(options.data?.departments || []).map((d) => <option key={d.courseId} value={d.courseId}>{d.name}</option>)}
              </select>
            </Field>
            <Field label="Subject">
              <select required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">Select subject</option>
                {(options.data?.subjects || []).filter((s) => !form.semesterId || s.semesterId === form.semesterId).map((s) => <option key={s.subjectId} value={s.subjectId}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Semester"><select required value={form.semesterId} onChange={(e) => setForm({ ...form, semesterId: e.target.value, subjectId: '' })}><option value="">Select semester</option>{(options.data?.semesters || []).map((s) => <option key={s.semesterId} value={s.semesterId}>{s.name}</option>)}</select></Field>
            <Field label="Section"><select required value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })}><option value="">Select section</option>{[...new Set((options.data?.semesters || []).filter((s) => !form.semesterId || s.semesterId === form.semesterId).map((s) => s.section).filter(Boolean))].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
            <Field label="Batch"><input value={form.batch} onChange={(e) => setForm({ ...form, batch: e.target.value })} placeholder="2025-29" /></Field>
            <Field label="Required hours"><input type="number" min="0" value={form.requiredHours} onChange={(e) => setForm({ ...form, requiredHours: e.target.value })} /></Field>
            <Field label="Proposed faculty">
              <select value={form.proposedFacultyId} onChange={(e) => setForm({ ...form, proposedFacultyId: e.target.value })}>
                <option value="">Select faculty</option>
                 {(options.data?.faculty || []).map((f) => <option key={f.facultyId} value={f.facultyId}>{f.name}</option>)}
              </select>
            </Field>
            <Field label="Start date"><input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
            <Field label="End date"><input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
            <Field label="Reason"><textarea rows="3" required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit request'}</button>
            </div>
          </form>
        </Modal>
      )}
      {recommendationRequest && (
        <Modal title="Recommend shared faculty request" onClose={() => setRecommendationRequest(null)} width={520}>
          <form onSubmit={recommend} className="form-grid">
            <p>{recommendationRequest.subjectName || recommendationRequest.subjectId} · {recommendationRequest.fromDepartment} → {recommendationRequest.toDepartment}</p>
            <Field label="Recommendation remarks"><textarea required minLength="3" rows="4" value={recommendation} onChange={(e) => setRecommendation(e.target.value)} placeholder="Confirm faculty availability and any conditions" /></Field>
            <div className="form-actions"><button type="button" className="btn ghost" onClick={() => setRecommendationRequest(null)}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Recommend to Dean'}</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

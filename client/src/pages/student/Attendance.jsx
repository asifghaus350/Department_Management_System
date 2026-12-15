import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, Empty, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

const EFFECTIVE_TONE = { Present: 'success', Absent: 'danger', OD: 'primary', Leave: 'neutral', Cancelled: 'neutral', 'Not counted': 'neutral' };
const REQ_TONE = { Pending: 'warning', Approved: 'success', Rejected: 'danger' };
const stageText = (c) => (c.status !== 'Pending' ? c.status : c.stage === 'Faculty' ? 'Waiting for faculty' : 'Waiting for HOD');

export default function Attendance() {
  const { data, loading, error, reload } = useFetch('/api/student/attendance', {
    events: ['attendance.updated', 'attendance.corrected', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const [subject, setSubject] = useState('');
  const [status, setStatus] = useState('');
  const [raising, setRaising] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [err, setErr] = useState('');
  const location = useLocation();

  useEffect(() => {
    if (data && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [data, location.hash]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { threshold, subjects, overall, records, corrections, policy } = data;
  const shortCount = subjects.filter((s) => s.short).length;
  const rows = records
    .filter((r) => !subject || r.subjectId === subject)
    .filter((r) => !status || r.effective === status);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api.post(`/api/student/attendance/${raising._id}/correction`, { reason });
      setRaising(null);
      setMessage('Correction request sent to your faculty. Your attendance changes only if it is approved.');
      reload();
    } catch (e) {
      setErr(apiMessage(e, 'Could not send the request'));
    } finally {
      setBusy(false);
    }
  };

  const policyNotes = [
    `Minimum ${threshold}% in every subject`,
    'cancelled and unmarked classes are not counted',
    policy.odCountsAsPresent && 'approved OD counts as present',
    policy.leaveExcluded && 'approved leave days are not counted',
    policy.enrolledOn && `counted from ${fmtDate(policy.enrolledOn)}`
  ].filter(Boolean).join(' · ');

  return (
    <>
      <PageHeader title="Attendance" subtitle={policyNotes} />
      <Alert message={message} onClose={() => setMessage('')} />

      <div className="stat-grid four">
        <StatCard
          label="Overall"
          value={overall.percentage === null ? '—' : `${overall.percentage}%`}
          hint={overall.total ? `${overall.present} of ${overall.total} eligible classes` : 'Attendance not available yet'}
          tone={overall.percentage !== null && overall.percentage < threshold ? 'rose' : 'teal'}
        />
        <StatCard label="Present" value={overall.present} hint="Including approved OD" tone="primary" />
        <StatCard label="Absent" value={overall.absent} hint="Eligible classes missed" tone="amber" />
        <StatCard label="Short subjects" value={shortCount} hint={shortCount ? `Below ${threshold}%` : 'All good'} tone={shortCount ? 'rose' : 'teal'} />
      </div>

      <div className="pt-section-title"><h2>Subject wise</h2><span>Tap a subject to filter the register</span></div>
      {!subjects.length ? (
        <Card><Empty message="No subjects in your semester yet." /></Card>
      ) : (
        <div className="pt-cards">
          {subjects.map((s) => (
            <Card
              className="pt-card"
              key={s.subjectId}
              style={{ cursor: 'pointer', outline: subject === s.subjectId ? '2px solid var(--primary)' : 'none' }}
              onClick={() => setSubject(subject === s.subjectId ? '' : s.subjectId)}
            >
              <div className="pt-card-head">
                <div>
                  <span className="pt-code">{s.subjectId}</span>
                  <h3 style={{ marginTop: 8 }}>{s.subjectName}</h3>
                </div>
                <strong style={{ fontSize: 22 }} className={s.short ? 'text-danger' : s.available ? 'text-success' : ''}>
                  {s.available ? `${s.percentage}%` : '—'}
                </strong>
              </div>
              <div className={`pt-progress ${!s.available ? 'none' : s.short ? 'short' : ''}`}>
                <span style={{ width: `${s.percentage ?? 0}%` }} />
              </div>
              <div className="muted-sm">
                {s.present} present of {s.eligible} eligible session{s.eligible === 1 ? '' : 's'}
                {s.od ? ` · ${s.od} OD` : ''}{s.excluded ? ` · ${s.excluded} not counted` : ''} · threshold {threshold}%
              </div>
              {!s.available ? (
                <div className="pt-hint info">Attendance not available yet.</div>
              ) : s.short ? (
                <div className="pt-hint bad">
                  Attend the next <strong>{s.needed}</strong> class{s.needed === 1 ? '' : 'es'} in a row to reach {threshold}%.
                </div>
              ) : (
                <div className="pt-hint ok">
                  {s.canMiss
                    ? <>You can miss up to <strong>{s.canMiss}</strong> class{s.canMiss === 1 ? '' : 'es'} and stay above {threshold}%.</>
                    : <>You are exactly at the limit, do not miss the next class.</>}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <Card>
        <div className="card-title">
          <h2>Date-wise register</h2>
          <span>{rows.length} entries · registers lock {policy.lockDays} day{policy.lockDays === 1 ? '' : 's'} after the class</span>
        </div>
        <div className="pt-toolbar">
          <label className="field">
            <span>Subject</span>
            <select value={subject} onChange={(e) => setSubject(e.target.value)}>
              <option value="">All subjects</option>
              {subjects.map((s) => <option key={s.subjectId} value={s.subjectId}>{s.subjectName}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {['Present', 'Absent', 'OD', 'Leave', 'Cancelled', 'Not counted'].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
        </div>
        <DataTable
          rows={rows}
          empty="No attendance has been marked yet"
          columns={[
            { key: 'date', label: 'Date', render: (r) => fmtDate(r.date, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) },
            { key: 'subjectName', label: 'Subject' },
            {
              key: 'effective', label: 'Status', render: (r) => (
                <span>
                  <Badge tone={EFFECTIVE_TONE[r.effective] || 'neutral'}>{r.effective}</Badge>
                  {r.note && <small className="muted" style={{ display: 'block' }}>{r.note}</small>}
                </span>
              )
            },
            {
              key: 'correction', label: 'Correction', render: (r) => (
                r.correction ? (
                  <button type="button" className="btn small ghost" onClick={() => setViewing(r.correction)}>
                    <Badge tone={REQ_TONE[r.correction.status]}>{stageText(r.correction)}</Badge>
                  </button>
                ) : r.effective === 'Cancelled' ? '—' : (
                  <button type="button" className="btn small ghost" onClick={() => { setRaising(r); setReason(''); setErr(''); }}>
                    Request correction
                  </button>
                )
              )
            }
          ]}
        />
      </Card>

      <Card id="corrections">
        <div className="card-title"><h2>My correction requests</h2><span>The official figure changes only after approval</span></div>
        <DataTable
          rows={corrections}
          empty="No correction requests"
          columns={[
            { key: 'date', label: 'Class', render: (c) => <span>{c.subjectName}<br /><small className="muted">{fmtDate(c.date)}</small></span> },
            { key: 'change', label: 'Change', render: (c) => `${c.oldStatus} → ${c.newStatus}` },
            { key: 'reason', label: 'Reason' },
            { key: 'status', label: 'Status', render: (c) => <Badge tone={REQ_TONE[c.status]}>{stageText(c)}</Badge> },
            { key: 'decision', label: 'Decision', render: (c) => [c.facultyRemark && `Faculty: ${c.facultyRemark}`, c.remark && c.remark !== c.facultyRemark && `HOD: ${c.remark}`].filter(Boolean).join(' · ') || '—' }
          ]}
        />
      </Card>

      {raising && (
        <Modal title="Request attendance correction" onClose={() => setRaising(null)}>
          <form className="form-grid" onSubmit={submit}>
            <Alert type="error" message={err} onClose={() => setErr('')} />
            <p>
              <strong>{raising.subjectName}</strong> · {fmtDate(raising.date)}<br />
              Marked <strong>{raising.status}</strong>. You are asking to change it to <strong>{raising.status === 'Present' ? 'Absent' : 'Present'}</strong>.
            </p>
            <p className="muted-sm">
              Your faculty verifies the request first.{raising.locked ? ' This register is locked, so the HOD must also approve it.' : ''}
            </p>
            <Field label="Reason">
              <textarea rows="3" required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. I was present; marked absent by mistake" />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setRaising(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
            </div>
          </form>
        </Modal>
      )}

      {viewing && (
        <Modal title="Correction request" onClose={() => setViewing(null)}>
          <div className="review-summary">
            <div><span>Status</span><strong><Badge tone={REQ_TONE[viewing.status]}>{stageText(viewing)}</Badge></strong></div>
            <div><span>Change</span><strong>→ {viewing.newStatus}</strong></div>
            <div><span>Reason</span><strong>{viewing.reason}</strong></div>
            <div><span>Raised</span><strong>{fmtDate(viewing.createdAt)}</strong></div>
            {viewing.facultyRemark && <div><span>Faculty</span><strong>{viewing.facultyRemark}</strong></div>}
            {viewing.remark && viewing.remark !== viewing.facultyRemark && <div><span>Decision</span><strong>{viewing.remark}</strong></div>}
          </div>
          <div className="form-actions">
            {viewing.status !== 'Pending' && (
              <button type="button" className="btn ghost" onClick={() => {
                const record = records.find((r) => r.correction?._id === viewing._id);
                setViewing(null);
                if (record) { setRaising(record); setReason(''); }
              }}>Raise a new request</button>
            )}
            <button type="button" className="btn primary" onClick={() => setViewing(null)}>Close</button>
          </div>
        </Modal>
      )}
    </>
  );
}

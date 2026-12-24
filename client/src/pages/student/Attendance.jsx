import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import api, { apiMessage, downloadFile } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, Empty, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

const EFFECTIVE_TONE = {
  Present: 'success', Absent: 'danger', Late: 'warning', Excused: 'primary', OD: 'primary',
  Leave: 'neutral', Cancelled: 'neutral', 'Not counted': 'neutral'
};
const REQ_TONE = { Pending: 'warning', Approved: 'success', Rejected: 'danger', Returned: 'warning', Withdrawn: 'neutral' };
const stageText = (c) => (c.status === 'Returned' ? 'Returned for clarification'
  : c.status !== 'Pending' ? c.status : c.stage === 'Faculty' ? 'Waiting for faculty' : 'Waiting for HOD');
const monthLabel = (key) => new Date(`${key}-01T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Projected percentage if the student attends `attend` of the next `upcoming` classes.
function project(subject, upcoming, attend) {
  const total = subject.total + upcoming;
  if (!total) return null;
  return Math.round(((subject.credited + attend) / total) * 100);
}

function RecoveryPlanner({ subjects, threshold }) {
  const counted = subjects.filter((s) => s.available);
  const [subjectId, setSubjectId] = useState(counted.find((s) => s.short)?.subjectId || counted[0]?.subjectId || '');
  const [upcoming, setUpcoming] = useState(10);
  const [attend, setAttend] = useState(10);
  const subject = counted.find((s) => s.subjectId === subjectId);
  if (!counted.length) return null;
  const projected = subject ? project(subject, Number(upcoming) || 0, Math.min(Number(attend) || 0, Number(upcoming) || 0)) : null;
  return (
    <Card>
      <div className="card-title"><h2>Recovery planner</h2><span>Estimate only · the official figure comes from submitted registers</span></div>
      <div className="form-grid three">
        <Field label="Subject">
          <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            {counted.map((s) => <option key={s.subjectId} value={s.subjectId}>{s.subjectName}{s.short ? ' (short)' : ''}</option>)}
          </select>
        </Field>
        <Field label="Upcoming classes"><input type="number" min={0} max={200} value={upcoming} onChange={(e) => setUpcoming(e.target.value)} /></Field>
        <Field label="Classes I will attend"><input type="number" min={0} max={upcoming} value={attend} onChange={(e) => setAttend(e.target.value)} /></Field>
      </div>
      {subject && (
        <div className={`pt-hint ${projected !== null && threshold !== null && projected < threshold ? 'bad' : 'ok'}`}>
          Now {subject.percentage}% ({subject.credited}/{subject.total}). Attending {Math.min(Number(attend) || 0, Number(upcoming) || 0)} of the next {Number(upcoming) || 0} gives about <strong>{projected ?? '—'}%</strong>
          {threshold !== null && <> against the {threshold}% requirement</>}.
          {subject.short && (subject.needed === null
            ? ' The requirement can no longer be reached by attending more classes; contact your faculty or HOD.'
            : ` You need ${subject.needed} consecutive class(es) to recover.`)}
        </div>
      )}
    </Card>
  );
}

function MonthCalendar({ records, month }) {
  const byDay = {};
  records.filter((r) => r.date.startsWith(month)).forEach((r) => { (byDay[r.date] ||= []).push(r); });
  const first = new Date(`${month}-01T12:00:00`);
  const offset = (first.getDay() + 6) % 7;
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = [...Array(offset).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  return (
    <div className="table-wrap">
      <table className="calendar-table">
        <thead><tr>{WEEKDAYS.map((d) => <th key={d}>{d}</th>)}</tr></thead>
        <tbody>
          {Array.from({ length: Math.ceil(cells.length / 7) }, (_, w) => (
            <tr key={w}>
              {cells.slice(w * 7, w * 7 + 7).map((key, i) => (
                <td key={key || `e${w}-${i}`} style={{ verticalAlign: 'top', minWidth: 90 }}>
                  {key && (
                    <>
                      <small className="muted">{Number(key.slice(8))}</small>
                      {(byDay[key] || []).map((r) => (
                        <div key={r._id} title={`${r.subjectName}: ${r.effective}${r.note ? ` (${r.note})` : ''}`}>
                          <Badge tone={EFFECTIVE_TONE[r.effective] || 'neutral'}>{r.subjectId} · {r.effective}</Badge>
                        </div>
                      ))}
                    </>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Attendance() {
  const { data, loading, error, reload } = useFetch('/api/student/attendance', {
    events: ['attendance.updated', 'attendance.corrected', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const [subject, setSubject] = useState('');
  const [status, setStatus] = useState('');
  const [month, setMonth] = useState('');
  const [view, setView] = useState('list');
  const [raising, setRaising] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [resubmitting, setResubmitting] = useState(null);
  const [form, setForm] = useState({ reason: '', newStatus: '', evidence: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [err, setErr] = useState('');
  const location = useLocation();

  useEffect(() => {
    if (data && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [data, location.hash]);

  const monthly = useMemo(() => {
    if (!data) return [];
    const groups = {};
    data.records.filter((r) => !subject || r.subjectId === subject).forEach((r) => {
      const key = r.date.slice(0, 7);
      const g = (groups[key] ||= { month: key, total: 0, present: 0, absent: 0, late: 0, excused: 0, credit: 0 });
      if (r.excused) g.excused += 1;
      if (!r.counted) return;
      g.total += 1;
      g.credit += Number(r.credit || 0);
      if (r.late) g.late += 1;
      if (r.present) g.present += 1; else g.absent += 1;
    });
    return Object.values(groups).sort((a, b) => b.month.localeCompare(a.month))
      .map((g) => ({ ...g, percentage: g.total ? Math.round((g.credit / g.total) * 100) : null }));
  }, [data, subject]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { threshold, subjects, overall, records, corrections, policy } = data;
  const allowed = policy.allowedStatuses || ['Present', 'Absent'];
  const shortCount = subjects.filter((s) => s.short).length;
  const months = [...new Set(records.map((r) => r.date.slice(0, 7)))].sort().reverse();
  const calendarMonth = month || months[0] || new Date().toISOString().slice(0, 7);
  const rows = records
    .filter((r) => !subject || r.subjectId === subject)
    .filter((r) => !status || r.effective === status)
    .filter((r) => !month || r.date.startsWith(month));

  const openRequest = (record) => {
    setRaising(record);
    setForm({ reason: '', newStatus: allowed.find((s) => s !== record.status) || 'Present', evidence: '' });
    setErr('');
  };

  const run = async (fn, success) => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await fn();
      setMessage(success);
      setRaising(null);
      setResubmitting(null);
      setViewing(null);
      reload();
    } catch (e) {
      setErr(apiMessage(e, 'Could not complete the request'));
    } finally {
      setBusy(false);
    }
  };

  const submitRequest = (event) => {
    event.preventDefault();
    run(() => api.post(`/api/student/attendance/${raising._id}/correction`, form),
      'Correction request sent to your faculty. Your attendance changes only if it is approved.');
  };
  const submitResubmit = (event) => {
    event.preventDefault();
    run(() => api.post(`/api/student/corrections/${resubmitting._id}/resubmit`, { reason: form.reason, evidence: form.evidence }),
      'Clarification sent. Your request is back with the reviewer.');
  };
  const withdraw = (c) => run(() => api.post(`/api/student/corrections/${c._id}/withdraw`, { reason: 'Withdrawn by student' }), 'Request withdrawn');

  const download = async (type, filename) => {
    try {
      await downloadFile(`/api/step047/reports/${type}/export?format=pdf${subject ? `&subjectId=${encodeURIComponent(subject)}` : ''}`, filename);
    } catch (e) {
      setErr(apiMessage(e, 'Could not download the report'));
    }
  };

  const policyNotes = [
    threshold !== null && `Minimum ${threshold}% in every subject`,
    'cancelled and unmarked classes are not counted',
    policy.odCountsAsPresent && 'approved OD counts as present',
    policy.leaveExcluded && 'approved leave days are not counted',
    allowed.includes('Late') && (policy.lateWeight < 1 ? `late counts as ${policy.lateWeight} of a class` : 'late counts as present'),
    allowed.includes('Excused') && (policy.excusedPolicy === 'exclude' ? 'excused classes are not counted' : `excused counts as ${policy.excusedPolicy}`),
    policy.enrolledOn && `counted from ${fmtDate(policy.enrolledOn)}`
  ].filter(Boolean).join(' · ');

  return (
    <>
      <PageHeader
        title="Attendance"
        subtitle={policyNotes}
        action={(
          <div className="row-actions">
            <button type="button" className="btn small ghost" onClick={() => download('student_attendance_summary', 'attendance-summary.pdf')}>Summary PDF</button>
            <button type="button" className="btn small ghost" onClick={() => download('student_attendance_detail', 'attendance-detail.pdf')}>Detailed PDF</button>
          </div>
        )}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      {!raising && !resubmitting && <Alert type="error" message={err} onClose={() => setErr('')} />}

      <div className="stat-grid four">
        <StatCard
          label="Overall"
          value={overall.percentage === null ? '—' : `${overall.percentage}%`}
          hint={overall.total ? `${overall.credited ?? overall.present} of ${overall.total} counted classes` : 'Attendance not available yet'}
          tone={overall.short ? 'rose' : 'teal'}
        />
        <StatCard label="Present" value={overall.present} hint={overall.late ? `Including ${overall.late} late` : 'Including approved OD'} tone="primary" />
        <StatCard label="Absent" value={overall.absent} hint={overall.excused ? `${overall.excused} excused` : 'Counted classes missed'} tone="amber" />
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
                {s.present} present of {s.eligible} counted
                {s.late ? ` · ${s.late} late` : ''}{s.excused ? ` · ${s.excused} excused` : ''}
                {s.od ? ` · ${s.od} OD` : ''}{s.excluded ? ` · ${s.excluded} not counted` : ''}
                {threshold !== null ? ` · threshold ${threshold}%` : ''}
              </div>
              {!s.available ? (
                <div className="pt-hint info">Attendance not available yet.</div>
              ) : s.short ? (
                <div className="pt-hint bad">
                  {s.shortage ? <>Short by {s.shortage}%. </> : null}
                  {s.needed === null
                    ? <>The requirement cannot be reached by attending more classes.</>
                    : <>Attend the next <strong>{s.needed}</strong> class{s.needed === 1 ? '' : 'es'} in a row to reach {threshold}%.</>}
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

      <RecoveryPlanner subjects={subjects} threshold={threshold} />

      <Card>
        <div className="card-title"><h2>Monthly attendance</h2><span>{subject ? subjects.find((s) => s.subjectId === subject)?.subjectName : 'All subjects'}</span></div>
        <DataTable
          rows={monthly}
          empty="No counted classes yet"
          columns={[
            { key: 'month', label: 'Month', render: (m) => monthLabel(m.month) },
            { key: 'total', label: 'Counted' },
            { key: 'present', label: 'Present' },
            { key: 'late', label: 'Late' },
            { key: 'absent', label: 'Absent' },
            { key: 'excused', label: 'Excused' },
            { key: 'percentage', label: '%', render: (m) => (m.percentage === null ? '—' : <strong className={threshold !== null && m.percentage < threshold ? 'text-danger' : ''}>{m.percentage}%</strong>) }
          ]}
        />
      </Card>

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
              {['Present', 'Late', 'Absent', 'Excused', 'OD', 'Leave', 'Cancelled', 'Not counted'].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Month</span>
            <select value={month} onChange={(e) => setMonth(e.target.value)}>
              <option value="">All months</option>
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </label>
          <label className="field">
            <span>View</span>
            <select value={view} onChange={(e) => setView(e.target.value)}>
              <option value="list">List</option>
              <option value="calendar">Calendar</option>
            </select>
          </label>
        </div>
        {view === 'calendar' ? (
          <>
            <p className="muted-sm">{monthLabel(calendarMonth)}</p>
            <MonthCalendar records={records.filter((r) => (!subject || r.subjectId === subject) && (!status || r.effective === status))} month={calendarMonth} />
          </>
        ) : (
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
                  ) : r.effective === 'Cancelled' || policy.studentCorrections === false ? '—' : (
                    <button type="button" className="btn small ghost" onClick={() => openRequest(r)}>Request correction</button>
                  )
                )
              }
            ]}
          />
        )}
      </Card>

      <Card id="corrections">
        <div className="card-title"><h2>My correction requests</h2><span>The official figure changes only after approval</span></div>
        <DataTable
          rows={corrections}
          empty="No correction requests"
          columns={[
            { key: 'date', label: 'Class', render: (c) => <span>{c.subjectName}<br /><small className="muted">{fmtDate(c.date)}</small></span> },
            { key: 'change', label: 'Change', render: (c) => `${c.oldStatus} → ${c.newStatus}` },
            { key: 'reason', label: 'Reason', render: (c) => <span>{c.reason}{c.evidence && <small className="muted" style={{ display: 'block' }}>Evidence: {c.evidence}</small>}</span> },
            { key: 'status', label: 'Status', render: (c) => <Badge tone={REQ_TONE[c.status]}>{stageText(c)}</Badge> },
            {
              key: 'decision', label: 'Reviewer note', render: (c) => [
                c.status === 'Returned' && c.returnReason && `Clarify: ${c.returnReason}`,
                c.facultyRemark && `Faculty: ${c.facultyRemark}`,
                c.status !== 'Returned' && c.remark && c.remark !== c.facultyRemark && `HOD: ${c.remark}`
              ].filter(Boolean).join(' · ') || '—'
            },
            {
              key: 'actions', label: '', render: (c) => (
                <div className="row-actions">
                  {c.status === 'Returned' && (
                    <button type="button" className="btn small primary" onClick={() => { setResubmitting(c); setForm({ reason: '', newStatus: c.newStatus, evidence: c.evidence || '' }); setErr(''); }}>Resubmit</button>
                  )}
                  {['Pending', 'Returned'].includes(c.status) && (
                    <button type="button" className="btn small danger-ghost" disabled={busy} onClick={() => withdraw(c)}>Withdraw</button>
                  )}
                </div>
              )
            }
          ]}
        />
      </Card>

      {raising && (
        <Modal title="Request attendance correction" onClose={() => setRaising(null)}>
          <form className="form-grid" onSubmit={submitRequest}>
            <Alert type="error" message={err} onClose={() => setErr('')} />
            <p>
              <strong>{raising.subjectName}</strong> · {fmtDate(raising.date)}<br />
              Marked <strong>{raising.status}</strong>.
            </p>
            <Field label="Change to">
              <select value={form.newStatus} onChange={(e) => setForm({ ...form, newStatus: e.target.value })}>
                {allowed.filter((s) => s !== raising.status).map((s) => <option key={s}>{s}</option>)}
              </select>
            </Field>
            <p className="muted-sm">
              Your faculty verifies the request first.{raising.locked ? ' This register is locked, so the HOD must also approve it.' : ''}
              {policy.correctionWindowDays !== null && policy.correctionWindowDays !== undefined ? ` Requests are accepted up to ${policy.correctionWindowDays} day(s) after the class.` : ''}
            </p>
            <Field label="Reason">
              <textarea rows="3" required minLength={5} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}
                placeholder="e.g. I was present; marked absent by mistake" />
            </Field>
            <Field label="Evidence (optional)">
              <input maxLength={500} value={form.evidence} onChange={(e) => setForm({ ...form, evidence: e.target.value })} placeholder="e.g. signed in on the lab sheet" />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setRaising(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
            </div>
          </form>
        </Modal>
      )}

      {resubmitting && (
        <Modal title="Resubmit correction request" onClose={() => setResubmitting(null)}>
          <form className="form-grid" onSubmit={submitResubmit}>
            <Alert type="error" message={err} onClose={() => setErr('')} />
            <p><strong>{resubmitting.subjectName}</strong> · {fmtDate(resubmitting.date)} · {resubmitting.oldStatus} → {resubmitting.newStatus}</p>
            {resubmitting.returnReason && <div className="pt-hint warn">Reviewer asked: {resubmitting.returnReason}</div>}
            <Field label="Your clarification">
              <textarea rows="3" required minLength={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </Field>
            <Field label="Evidence (optional)">
              <input maxLength={500} value={form.evidence} onChange={(e) => setForm({ ...form, evidence: e.target.value })} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setResubmitting(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Resubmit'}</button>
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
            {['Rejected', 'Withdrawn', 'Approved'].includes(viewing.status) && policy.studentCorrections !== false && (
              <button type="button" className="btn ghost" onClick={() => {
                const record = records.find((r) => r.correction?._id === viewing._id);
                setViewing(null);
                if (record) openRequest(record);
              }}>Raise a new request</button>
            )}
            <button type="button" className="btn primary" onClick={() => setViewing(null)}>Close</button>
          </div>
        </Modal>
      )}
    </>
  );
}

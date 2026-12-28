import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import ConflictPreview from '../../components/ConflictPreview';
import EffectiveSessions from '../../components/EffectiveSessions';
import TimetableChangeForm from '../../components/TimetableChangeForm';
import TimetableChangePanel from '../../components/TimetableChangePanel';
import { useAuthority } from '../../context/AuthorityContext.jsx';

const pad = (n) => String(n).padStart(2, '0');
const todayYmd = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DAY_INDEX = { SUNDAY: 0, MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6 };

// Next date (from today) on which a weekly slot runs.
function nextDateFor(day) {
  const d = new Date();
  const diff = ((DAY_INDEX[day] ?? d.getDay()) - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const EMPTY_CHANGE = { date: '', type: 'Cancelled', roomno: '', substituteFacultyId: '', newDate: '', newStartTime: '', newEndTime: '', reason: '' };
const CHANGE_TONE = { Cancelled: 'warning', Changed: 'primary', Rescheduled: 'primary' };
const isPublished = (row) => row.status === 'Approved' && Boolean(row.publishedAt);
// Pending drafts may be approved + published in one action; Approved-unpublished
// slots keep their recorded approval and await publication. Rejected and already
// published slots never show a publish action.
const canPublish = (row) => !isPublished(row) && ['Pending', 'Approved'].includes(row.status);
const statusTone = (row) => (isPublished(row) || row.status === 'Approved'
  ? 'success' : row.status === 'Rejected' ? 'danger' : 'primary');

function EscalationSection({ onChanged }) {
  const list = useFetch('/api/academic/escalations');
  const [reason, setReason] = useState('');
  const [category, setCategory] = useState('AuthorizedReviewRequest');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(''); setMsg('');
    try {
      await api.post('/api/academic/escalations', { reason, category });
      setReason(''); setMsg('Escalation submitted for authorized review');
      list.reload(); onChanged?.();
    } catch (error) { setErr(apiMessage(error, 'Could not create escalation')); }
    finally { setBusy(false); }
  };
  return (
    <Card>
      <div className="card-title"><h2>Academic escalations</h2><span>Route unresolved decisions to authorized review</span></div>
      {msg && <Alert message={msg} onClose={() => setMsg('')} />}
      {err && <Alert type="error" message={err} onClose={() => setErr('')} />}
      <form className="row-actions" onSubmit={submit}>
        <input placeholder="Reason for escalation" value={reason} onChange={(e) => setReason(e.target.value)} required />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="AuthorizedReviewRequest">Authorized review request</option>
          <option value="NoEligibleReviewer">No eligible reviewer</option>
          <option value="AcademicDisagreement">Academic disagreement</option>
          <option value="CrossDepartment">Cross-department coordination</option>
          <option value="UnresolvedAllocation">Unresolved allocation</option>
          <option value="SelfApprovalRouting">Self-approval routing</option>
        </select>
        <button className="btn small primary" disabled={busy}>Create escalation</button>
      </form>
      <DataTable
        rows={list.data || []}
        empty="No escalations"
        columns={[
          { key: 'reference', label: 'Reference' },
          { key: 'category', label: 'Category' },
          { key: 'escalatedBy', label: 'Raised by' },
          { key: 'reviewingAuthority', label: 'Reviewer', render: (r) => r.reviewingAuthority || 'Awaiting assignment' },
          { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' || r.status === 'Resolved' ? 'success' : 'neutral'}>{r.status}</Badge> },
          { key: 'reason', label: 'Reason' }
        ]}
      />
    </Card>
  );
}

export default function HodTimetable() {
  const { hasPermission, authority } = useAuthority();
  // The legacy one-day change and undo routes require permanent HOD authority
  // and publish permission; Acting HODs use the change-request workflow.
  const canUseLegacyChanges = hasPermission('timetable.publish') && !authority?.isActing;
  const canReviewTimetable = ['timetable.approve', 'timetable.reject', 'timetable.returnCorrection']
    .some((k) => hasPermission(k));
  const canApproveTimetable = hasPermission('timetable.approve');
  const canRejectTimetable = hasPermission('timetable.reject');
  const canPublishTimetable = hasPermission('timetable.publish');
  const canRaiseEscalation = hasPermission('escalation.create');
  const { data, loading, error, reload } = useFetch('/api/hod/timetable', {
    events: ['timetable.created', 'timetable.updated', 'timetable.published', 'timetable.cancelled']
  });
  const changes = useFetch(`/api/hod/timetable-changes?from=${todayYmd()}`);
  const options = useFetch('/api/hod/allocation-options');
  const effective = useFetch('/api/hod/timetable/effective?days=14', {
    events: ['timetable.published', 'timetable.updated', 'timetable.cancelled'],
    refetchOnFocus: true
  });
  const [reviewing, setReviewing] = useState(null);
  const [form, setForm] = useState({ status: 'Approved', remark: '' });
  const [changing, setChanging] = useState(null);
  const [requesting, setRequesting] = useState(null);
  const [change, setChange] = useState(EMPTY_CHANGE);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const publish = async (row) => {
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post(`/api/hod/timetable/${row._id}/publish`);
      setMessage('Timetable published to faculty and students');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not publish slot')); }
    finally { setBusy(false); }
  };

  const review = async (event) => {
    event.preventDefault();
    if (form.status === 'Rejected' && !String(form.remark || '').trim()) {
      setErrorMessage('Please give a reason for rejection');
      return;
    }
    setBusy(true);
    setErrorMessage('');
    try {
      await api.put(`/api/hod/timetable/${reviewing._id}/review`, form);
      setReviewing(null);
      setMessage('Timetable slot reviewed');
      reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not review slot')); }
    finally { setBusy(false); }
  };

  const openChange = (row) => {
    setChanging(row);
    setChange({ ...EMPTY_CHANGE, date: nextDateFor(row.day) });
    setErrorMessage('');
  };

  const saveChange = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      await api.post(`/api/hod/timetable/${changing._id}/changes`, change);
      setChanging(null);
      setMessage('Change saved. Affected students have been notified.');
      changes.reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not save change')); }
    finally { setBusy(false); }
  };

  const removeChange = async (row) => {
    setBusy(true);
    setErrorMessage('');
    try {
      await api.delete(`/api/hod/timetable-changes/${row._id}`);
      setMessage('Change removed. The regular class applies again.');
      changes.reload();
    } catch (err) { setErrorMessage(apiMessage(err, 'Could not remove change')); }
    finally { setBusy(false); }
  };

  const columns = [
    { key: 'day', label: 'Day' },
    { key: 'time', label: 'Time' },
    { key: 'subjectName', label: 'Subject' },
    { key: 'facultyName', label: 'Faculty', render: (r) => r.facultyName || 'Not allotted' },
    { key: 'classType', label: 'Type' },
    { key: 'labGroup', label: 'Lab group', render: (r) => r.labGroup || '—' },
    { key: 'roomno', label: 'Room', render: (r) => r.roomno || '—' },
    { key: 'section', label: 'Sec', render: (r) => r.section || '—' },
    { key: 'status', label: 'Status', render: (r) => <Badge tone={statusTone(r)}>{isPublished(r) ? 'Published' : r.status}</Badge> },
    { key: 'remark', label: 'Remark', render: (r) => r.remark || '—' },
    { key: 'actions', label: 'Actions', render: (r) => (
      <div className="row-actions">
        {!isPublished(r) && canReviewTimetable && (
          <button className="btn small ghost" onClick={() => { setReviewing(r); setForm({ status: canApproveTimetable ? 'Approved' : canRejectTimetable ? 'Rejected' : 'Pending', remark: r.remark || '' }); setErrorMessage(''); }}>Review</button>
        )}
        {canPublish(r) && canPublishTimetable && (
          <button className="btn small primary" disabled={busy} onClick={() => publish(r)}>
            {r.status === 'Approved' ? 'Publish approved' : 'Approve & publish'}
          </button>
        )}
        {canPublish(r) && !canPublishTimetable && <span className="muted-sm">Approved · awaiting authorized publisher</span>}
        {isPublished(r) && canUseLegacyChanges && <button className="btn small ghost" onClick={() => openChange(r)}>Change a date</button>}
        {isPublished(r) && <button className="btn small ghost" onClick={() => { setRequesting(r); setErrorMessage(''); }}>Request change</button>}
        {isPublished(r) && <Badge tone="success">Published</Badge>}
      </div>
    ) }
  ];

  const changeColumns = [
    { key: 'date', label: 'Date', render: (r) => fmtDate(r.date) },
    { key: 'subjectName', label: 'Class', render: (r) => <span>{r.subjectName}<br /><small className="muted">{r.day} {r.time}{r.section ? ` · Sec ${r.section}` : ''}{r.labGroup ? ` · ${r.labGroup}` : ''}</small></span> },
    { key: 'type', label: 'Change', render: (r) => <Badge tone={CHANGE_TONE[r.type]}>{r.type}</Badge> },
    {
      key: 'detail', label: 'Details', render: (r) => [
        r.roomno && `Room ${r.originalRoom || '—'} → ${r.roomno}`,
        r.substituteFacultyName && `Substitute: ${r.substituteFacultyName}`,
        r.newDate && `Moved to ${fmtDate(r.newDate)} ${r.newStartTime}${r.newEndTime ? `–${r.newEndTime}` : ''}`
      ].filter(Boolean).join(' · ') || '—'
    },
    { key: 'reason', label: 'Reason' },
    { key: 'actions', label: '', render: (r) => (canUseLegacyChanges
      ? <button className="btn small danger-ghost" disabled={busy} onClick={() => removeChange(r)}>Undo</button>
      : null) }
  ];

  const faculty = options.data?.faculty || [];

  return (
    <>
      <PageHeader title="Timetable & labs" subtitle="Review classes, lab groups, rooms and clashes" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <div className="stat-grid four">
        <StatCard label="Slots" value={data?.stats?.total} tone="primary" />
        <StatCard label="Labs" value={data?.stats?.labs} tone="violet" />
        <StatCard label="Pending review" value={data?.stats?.pending} tone="amber" />
        <StatCard label="Clashes" value={data?.clashes?.length} tone="rose" />
      </div>

      {data?.clashes?.length > 0 && (
        <Card>
          <div className="card-title"><h2>Clashes detected</h2><span>Needs attention</span></div>
          {data.clashes.map((clash, i) => (
            <div key={i} className="announcement-item">
              <strong>{clash.kind}</strong><p>{clash.detail}</p>
            </div>
          ))}
        </Card>
      )}

      <Card>
        <div className="card-title"><h2>Department timetable</h2><span>Published classes appear for faculty and students</span></div>
        <DataTable columns={columns} rows={data?.slots} empty="No timetable slots yet" />
      </Card>

      <Card>
        <div className="card-title"><h2>Upcoming class changes</h2><span>Cancellations, room changes, substitutes and rescheduled classes</span></div>
        {changes.error
          ? <ErrorBox message={changes.error} onRetry={changes.reload} />
          : <DataTable columns={changeColumns} rows={changes.data || []} empty="No changes planned" />}
      </Card>

      {effective.error
        ? <ErrorBox message={effective.error} onRetry={effective.reload} />
        : (
          <EffectiveSessions
            sessions={effective.data?.sessions || []}
            title="Effective timetable — next 14 days"
            subtitle="Published weekly timetable with approved occurrence-specific changes"
            empty="No effective sessions in the next 14 days"
          />
        )}

      <TimetableChangePanel
        role="hod"
        endpoint="/api/hod/timetable-change-requests"
        faculty={options.data?.faculty || []}
        onChanged={() => { changes.reload(); effective.reload(); }}
        title="Timetable change requests"
        subtitle="Review faculty requests, assign substitutes, and reverse approved changes"
      />

      {canRaiseEscalation && <EscalationSection onChanged={() => { reload(); changes.reload(); }} />}

      {reviewing && (
        <Modal title={`Review · ${reviewing.subjectName}`} onClose={() => setReviewing(null)}>
          <form onSubmit={review} className="form-grid">
            <Field label="Decision">
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {canApproveTimetable && <option value="Approved">Approve (awaits publish)</option>}
                {hasPermission('timetable.returnCorrection') && <option value="Pending">Send back for correction</option>}
                {canRejectTimetable && <option value="Rejected">Reject</option>}
              </select>
            </Field>
            <Field label={`Remark${form.status === 'Rejected' ? ' (rejection reason required)' : ''}`}>
              <textarea rows="3" value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
            </Field>
            <ConflictPreview
              form={{
                semesterId: reviewing.semesterId, courseId: reviewing.courseId,
                day: reviewing.day, time: reviewing.time,
                startTime: reviewing.startTime || '', endTime: reviewing.endTime || '',
                roomno: reviewing.roomno, subjectId: reviewing.subjectId,
                facultyId: reviewing.facultyId || '', section: reviewing.section,
                labGroup: reviewing.labGroup, batch: reviewing.batch,
                classType: reviewing.classType
              }}
              excludeId={reviewing._id}
              stage="publish"
            />
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save decision'}</button>
            </div>
          </form>
        </Modal>
      )}

      {changing && (
        <Modal title={`Change · ${changing.subjectName} (${changing.day} ${changing.time})`} onClose={() => setChanging(null)} width={560}>
          <form onSubmit={saveChange} className="form-grid">
            <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
            <Field label="Class date" hint={`Must be a ${changing.day.toLowerCase()}`}>
              <input type="date" required min={todayYmd()} value={change.date} onChange={(e) => setChange({ ...change, date: e.target.value })} />
            </Field>
            <Field label="What changes?">
              <select value={change.type} onChange={(e) => setChange({ ...change, type: e.target.value })}>
                <option value="Cancelled">Cancel this class</option>
                <option value="Changed">Room change / substitute faculty</option>
                <option value="Rescheduled">Move to another date or time</option>
              </select>
            </Field>
            {change.type === 'Rescheduled' && (
              <>
                <Field label="New date"><input type="date" required min={todayYmd()} value={change.newDate} onChange={(e) => setChange({ ...change, newDate: e.target.value })} /></Field>
                <Field label="Start time"><input type="time" required value={change.newStartTime} onChange={(e) => setChange({ ...change, newStartTime: e.target.value })} /></Field>
                <Field label="End time"><input type="time" value={change.newEndTime} onChange={(e) => setChange({ ...change, newEndTime: e.target.value })} /></Field>
              </>
            )}
            {change.type !== 'Cancelled' && (
              <>
                <Field label={change.type === 'Changed' ? 'New room' : 'Room (if different)'}>
                  <input value={change.roomno} placeholder={changing.roomno || ''} onChange={(e) => setChange({ ...change, roomno: e.target.value })} />
                </Field>
                <Field label="Substitute faculty (optional)">
                  <select value={change.substituteFacultyId} onChange={(e) => setChange({ ...change, substituteFacultyId: e.target.value })}>
                    <option value="">Regular faculty</option>
                    {faculty.map((f) => <option key={f.facultyId} value={f.facultyId}>{f.name || f.facultyId}</option>)}
                  </select>
                </Field>
              </>
            )}
            <Field label="Reason (shown to students)">
              <textarea rows="2" required minLength={3} value={change.reason} onChange={(e) => setChange({ ...change, reason: e.target.value })} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setChanging(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save and notify'}</button>
            </div>
          </form>
        </Modal>
      )}

      {requesting && (
        <TimetableChangeForm
          slot={requesting}
          faculty={options.data?.faculty || []}
          onClose={() => setRequesting(null)}
          onSaved={(_doc, draft) => {
            setMessage(draft
              ? 'Draft saved.'
              : 'Change request recorded and sent to the substitute faculty when applicable.');
            changes.reload();
            effective.reload();
          }}
        />
      )}
    </>
  );
}

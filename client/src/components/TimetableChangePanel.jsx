import { useMemo, useState } from 'react';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import { useAuthority } from '../context/AuthorityContext.jsx';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Modal } from './UI';
import { fmtDate } from '../utils/format';

const STATUS_TONE = {
  Draft: 'neutral',
  Pending: 'primary',
  Returned: 'warning',
  AwaitingSubstituteAcceptance: 'warning',
  Approved: 'success',
  Rejected: 'danger',
  Withdrawn: 'neutral',
  Expired: 'neutral',
  Reversed: 'danger',
  Completed: 'success'
};
const TYPE_TONE = {
  Cancelled: 'danger',
  Rescheduled: 'primary',
  Substitute: 'warning',
  RoomChange: 'primary',
  Makeup: 'primary',
  Changed: 'warning'
};
const STATUS_OPTIONS = ['', 'Draft', 'Pending', 'Returned', 'AwaitingSubstituteAcceptance', 'Approved', 'Rejected', 'Withdrawn', 'Expired', 'Reversed', 'Completed'];

const statusLabel = (status) => (status === 'AwaitingSubstituteAcceptance' ? 'Awaiting substitute' : status || 'Approved');

function changeDetail(row) {
  return [
    row.roomno && `Room ${row.originalRoom || '—'} → ${row.roomno}`,
    row.substituteFacultyName && `Substitute: ${row.substituteFacultyName}`,
    row.newDate && `${row.type === 'Makeup' ? 'Makeup on' : 'Moved to'} ${fmtDate(row.newDate)} ${row.newStartTime || ''}${row.newEndTime ? `–${row.newEndTime}` : ''}`,
    row.type === 'Makeup' && row.makeupForDate && `For missed class ${fmtDate(row.makeupForDate)}`
  ].filter(Boolean).join(' · ') || '—';
}

const CHANGE_PERMISSION = {
  Cancelled: 'change.approveCancellation',
  Rescheduled: 'change.approveRescheduling',
  RoomChange: 'change.approveRoomChange',
  Changed: 'change.approveRoomChange',
  Substitute: 'change.assignSubstitute',
  Makeup: 'change.approveMakeup'
};

export default function TimetableChangePanel({
  role = 'faculty',
  endpoint = '/api/timetable-changes',
  faculty = [],
  onChanged,
  title,
  subtitle
}) {
  const { user } = useAuth();
  const { hasPermission } = useAuthority();
  const identifier = user?.identifier || '';
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(null);
  const [reviewForm, setReviewForm] = useState({ action: 'approve', note: '' });
  const [assigning, setAssigning] = useState(null);
  const [assignForm, setAssignForm] = useState({ substituteFacultyId: '', note: '' });
  const [reversing, setReversing] = useState(null);
  const [reverseReason, setReverseReason] = useState('');
  const [declining, setDeclining] = useState(null);
  const [declineReason, setDeclineReason] = useState('');

  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (type) params.set('type', type);
  if (search.trim()) params.set('search', search.trim());
  params.set('limit', '200');
  const url = `${endpoint}?${params.toString()}`;
  const requests = useFetch(url, {
    events: ['timetable.published', 'timetable.updated', 'timetable.cancelled'],
    refetchOnFocus: true
  });

  const rows = useMemo(() => (Array.isArray(requests.data) ? requests.data : requests.data?.items || []), [requests.data]);

  const refresh = () => {
    requests.reload();
    onChanged?.();
  };

  const staleNote = (row, allowedStatuses) => {
    if (!row) return '';
    const current = rows.find((item) => item._id === row._id);
    if (!current) {
      return 'This request is no longer available in your current scope. It may have moved or access may have changed.';
    }
    if (!allowedStatuses.includes(current.status)) {
      return `Another session changed this request to "${statusLabel(current.status)}". Review the latest state before acting.`;
    }
    if (row.updatedAt && current.updatedAt && row.updatedAt !== current.updatedAt) {
      return 'This request was updated in another session. Your note is preserved; review the latest details before saving.';
    }
    return '';
  };

  const act = async (fn, successMessage) => {
    setBusy(true);
    setErrorMessage('');
    try {
      await fn();
      setMessage(successMessage);
      refresh();
      return true;
    } catch (err) {
      const status = err.response?.status;
      // A concurrent edit or deleted record is stale context: refresh the list
      // while keeping the user's current note visible in the modal.
      if (status === 404 || status === 409) requests.reload();
      setErrorMessage(apiMessage(err, 'Could not complete this action'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const review = async (event) => {
    event.preventDefault();
    const done = await act(
      () => api.post(`/api/hod/timetable-changes/${reviewing._id}/review`, reviewForm),
      `Request ${reviewForm.action === 'approve' ? 'approved' : reviewForm.action === 'reject' ? 'rejected' : 'returned'}`
    );
    if (done) setReviewing(null);
  };

  const assign = async (event) => {
    event.preventDefault();
    const done = await act(
      () => api.post(`/api/hod/timetable-changes/${assigning._id}/assign-substitute`, assignForm),
      'Substitute invited'
    );
    if (done) setAssigning(null);
  };

  const reverse = async (event) => {
    event.preventDefault();
    const done = await act(
      () => api.post(`/api/hod/timetable-changes/${reversing._id}/reverse`, { reason: reverseReason }),
      'Approved change reversed; the regular class applies again'
    );
    if (done) { setReversing(null); setReverseReason(''); }
  };

  const respond = async (row, decision, reason = '') => act(
    () => api.post(`/api/timetable-changes/${row._id}/substitute-response`, { decision, reason }),
    decision === 'accept' ? 'Substitution accepted' : 'Substitution declined'
  );

  const withdraw = async (row) => act(
    () => api.post(`/api/timetable-changes/${row._id}/withdraw`, { reason: 'Withdrawn by requester' }),
    'Request withdrawn'
  );

  const submitDraft = async (row) => act(
    () => api.post(`/api/timetable-changes/${row._id}/submit`),
    'Draft submitted for HOD review'
  );

  const resubmit = async (row) => act(
    () => api.put(`/api/timetable-changes/${row._id}`, {
      type: row.type,
      date: row.date,
      roomno: row.roomno || '',
      substituteFacultyId: row.substituteFacultyId || '',
      newDate: row.newDate || '',
      newStartTime: row.newStartTime || '',
      newEndTime: row.newEndTime || '',
      makeupForDate: row.makeupForDate || '',
      reason: row.reason || '',
      submit: true
    }),
    'Request resubmitted for HOD review'
  );

  const actionsFor = (row) => {
    if (role === 'hod') {
      const buttons = [];
      const typePermission = CHANGE_PERMISSION[row.type] || 'change.review';
      const mine = row.requestedBy === identifier || row.routedTo === identifier;
      if (row.status === 'Pending' && hasPermission(typePermission) && !mine) {
        buttons.push(
          <button key="review" type="button" className="btn small primary" disabled={busy}
            onClick={() => { setReviewing(row); setReviewForm({ action: 'approve', note: '' }); }}>
            Review
          </button>
        );
      }
      if (row.status === 'Pending' && mine) {
        buttons.push(<span key="self" className="muted-sm">Self-approval restricted · routed for independent review</span>);
      }
      if (['Pending', 'Returned', 'AwaitingSubstituteAcceptance'].includes(row.status)
          && row.type !== 'Cancelled'
          && hasPermission(row.substituteFacultyId ? 'change.reassignSubstitute' : 'change.assignSubstitute')) {
        buttons.push(
          <button key="assign" type="button" className="btn small ghost" disabled={busy}
            onClick={() => { setAssigning(row); setAssignForm({ substituteFacultyId: row.substituteFacultyId || '', note: '' }); }}>
            {row.substituteFacultyId ? 'Change substitute' : 'Assign substitute'}
          </button>
        );
      }
      if (row.status === 'Approved' && hasPermission('change.reverse') && !mine) {
        buttons.push(
          <button key="reverse" type="button" className="btn small danger-ghost" disabled={busy}
            onClick={() => { setReversing(row); setReverseReason(''); }}>
            Reverse
          </button>
        );
      }
      return buttons;
    }
    if (role === 'faculty') {
      const mine = row.requestedBy === identifier;
      const invited = row.substituteFacultyId === identifier;
      const buttons = [];
      if (invited && row.status === 'AwaitingSubstituteAcceptance') {
        buttons.push(
          <button key="accept" type="button" className="btn small primary" disabled={busy}
            onClick={() => respond(row, 'accept')}>Accept</button>
        );
        buttons.push(
          <button key="decline" type="button" className="btn small danger-ghost" disabled={busy}
            onClick={() => { setDeclining(row); setDeclineReason(''); }}>Decline</button>
        );
      }
      if (mine && row.status === 'Draft') {
        buttons.push(
          <button key="submit" type="button" className="btn small primary" disabled={busy}
            onClick={() => submitDraft(row)}>Submit</button>
        );
      }
      if (mine && row.status === 'Returned') {
        buttons.push(
          <button key="resubmit" type="button" className="btn small primary" disabled={busy}
            onClick={() => resubmit(row)}>Resubmit</button>
        );
      }
      if (mine && ['Draft', 'Pending', 'Returned', 'AwaitingSubstituteAcceptance'].includes(row.status)) {
        buttons.push(
          <button key="withdraw" type="button" className="btn small danger-ghost" disabled={busy}
            onClick={() => withdraw(row)}>Withdraw</button>
        );
      }
      return buttons;
    }
    return [];
  };

  const columns = [
    {
      key: 'date', label: 'Occurrence', render: (r) => (
        <span>
          {fmtDate(r.date)}
          <br /><small className="muted">{r.day} {r.time}</small>
        </span>
      )
    },
    {
      key: 'subjectName', label: 'Class', render: (r) => (
        <span>
          {r.subjectName}
          <br /><small className="muted">
            {[r.section && `Sec ${r.section}`, r.labGroup].filter(Boolean).join(' · ') || r.slotId}
          </small>
        </span>
      )
    },
    { key: 'type', label: 'Change', render: (r) => <Badge tone={TYPE_TONE[r.type] || 'neutral'}>{r.type}</Badge> },
    {
      key: 'status', label: 'Status', render: (r) => (
        <span>
          <Badge tone={STATUS_TONE[r.status] || 'neutral'}>{statusLabel(r.status)}</Badge>
          {r.reviewNote && <><br /><small className="muted">{r.reviewNote}</small></>}
        </span>
      )
    },
    { key: 'detail', label: 'Details', render: (r) => changeDetail(r) },
    { key: 'reason', label: 'Reason', render: (r) => r.reason || '—' },
    {
      key: 'requestedBy', label: 'Requested by', render: (r) => (
        <span>
          {r.requestedBy || '—'}
          {r.substituteDeclinedReason && <><br /><small className="muted">{r.substituteDeclinedReason}</small></>}
        </span>
      )
    },
    { key: 'actions', label: 'Actions', render: (r) => <div className="row-actions">{actionsFor(r)}</div> }
  ];

  return (
    <>
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card>
        <div className="card-title">
          <h2>{title || 'Timetable change requests'}</h2>
          <span>{subtitle || `${rows.length} request${rows.length === 1 ? '' : 's'}`}</span>
        </div>
        <div className="row-actions" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
          <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS_OPTIONS.map((s) => <option key={s || 'all'} value={s}>{s ? statusLabel(s) : 'All statuses'}</option>)}
          </select>
          <select aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {['Cancelled', 'Rescheduled', 'Substitute', 'RoomChange', 'Makeup'].map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <input
            aria-label="Search requests"
            placeholder="Search reason, substitute, status…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" className="btn small ghost" onClick={refresh}>Refresh</button>
        </div>
        {requests.error
          ? <ErrorBox message={requests.error} onRetry={requests.reload} />
          : <DataTable columns={columns} rows={rows} empty="No timetable change requests" />}
      </Card>

      {reviewing && (
        <Modal title={`Review change — ${reviewing.subjectName}`} onClose={() => setReviewing(null)}>
          <form className="form-grid" onSubmit={review}>
            <Alert type="warning" message={staleNote(reviewing, ['Pending'])} />
            <Field label="Decision">
              <select value={reviewForm.action} onChange={(e) => setReviewForm({ ...reviewForm, action: e.target.value })}>
                {hasPermission(CHANGE_PERMISSION[reviewing.type] || 'change.review') && <option value="approve">Approve</option>}
                {hasPermission('change.review') && <option value="return">Return for correction</option>}
                {hasPermission('change.reject') && <option value="reject">Reject</option>}
              </select>
            </Field>
            <Field label={`Note${reviewForm.action !== 'approve' ? ' (recommended)' : ''}`}>
              <textarea rows="3" value={reviewForm.note} onChange={(e) => setReviewForm({ ...reviewForm, note: e.target.value })} />
            </Field>
            <p className="muted-sm">
              {reviewing.substituteFacultyId && reviewing.type !== 'Cancelled'
                ? 'Approving a substitute request sends an invitation to the substitute faculty; the change takes effect only after they accept.'
                : 'Approval applies the change only to this occurrence and revalidates conflicts.'}
            </p>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy || Boolean(staleNote(reviewing, ['Pending']))}>
                {busy ? 'Saving…' : 'Save decision'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {assigning && (
        <Modal title={`Assign substitute — ${assigning.subjectName}`} onClose={() => setAssigning(null)}>
          <form className="form-grid" onSubmit={assign}>
            <Alert type="warning" message={staleNote(assigning, ['Pending', 'Returned', 'AwaitingSubstituteAcceptance'])} />
            <Field label="Substitute faculty">
              <select required value={assignForm.substituteFacultyId}
                onChange={(e) => setAssignForm({ ...assignForm, substituteFacultyId: e.target.value })}>
                <option value="">Choose faculty</option>
                {faculty.map((f) => <option key={f.facultyId} value={f.facultyId}>{f.name || f.facultyId}</option>)}
              </select>
            </Field>
            <Field label="Note to substitute">
              <textarea rows="2" value={assignForm.note} onChange={(e) => setAssignForm({ ...assignForm, note: e.target.value })} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setAssigning(null)}>Cancel</button>
              <button className="btn primary" disabled={busy || Boolean(staleNote(assigning, ['Pending', 'Returned', 'AwaitingSubstituteAcceptance']))}>
                {busy ? 'Inviting…' : 'Send invitation'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {reversing && (
        <Modal title={`Reverse change — ${reversing.subjectName}`} onClose={() => setReversing(null)}>
          <form className="form-grid" onSubmit={reverse}>
            <Alert type="warning" message={staleNote(reversing, ['Approved'])} />
            <Alert type="error" message="Reversal restores the regular class for this occurrence. It is blocked if attendance is already finalized." />
            <Field label="Reason (required)">
              <textarea rows="2" required minLength={3} value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setReversing(null)}>Cancel</button>
              <button className="btn danger" disabled={busy || Boolean(staleNote(reversing, ['Approved']))}>
                {busy ? 'Reversing…' : 'Reverse change'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {declining && (
        <Modal title={`Decline substitution — ${declining.subjectName}`} onClose={() => setDeclining(null)}>
          <form className="form-grid" onSubmit={async (e) => {
            e.preventDefault();
            const done = await respond(declining, 'decline', declineReason);
            if (done) setDeclining(null);
          }}>
            <Alert type="warning" message={staleNote(declining, ['AwaitingSubstituteAcceptance'])} />
            <Field label="Reason (optional)">
              <textarea rows="2" value={declineReason} onChange={(e) => setDeclineReason(e.target.value)} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setDeclining(null)}>Cancel</button>
              <button className="btn danger" disabled={busy || Boolean(staleNote(declining, ['AwaitingSubstituteAcceptance']))}>
                {busy ? 'Sending…' : 'Decline invitation'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

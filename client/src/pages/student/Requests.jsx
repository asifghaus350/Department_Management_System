import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, Empty, ErrorBox, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/student-profile.css';
import '../../styles/portal.css';

const TONE = {
  pending: 'warning', open: 'warning', 'in review': 'warning', 'under review': 'warning', applied: 'warning',
  shortlisted: 'primary', interview: 'primary', submitted: 'warning', returned: 'danger',
  approved: 'success', issued: 'success', resolved: 'success', verified: 'success', selected: 'success', reviewed: 'success',
  rejected: 'danger', expired: 'neutral', withdrawn: 'neutral'
};
// The server says where each request stands; older responses fall back to status.
// Request types the student can withdraw while nobody has decided them yet.
const WITHDRAW_URL = {
  leave: (id) => `/api/leave-requests/${id}/withdraw`,
  profile: (id) => `/api/profile-requests/${id}/withdraw`,
  certificate: (id) => `/api/certificates/${id}/withdraw`
};
// Request types that support a clarification thread on the server.
const THREAD_KINDS = ['fee', 'profile', 'admitCard', 'document', 'revaluation', 'attendance', 'leave', 'certificate', 'elective'];
const stateOf = (r) => r.state || (r.status === 'pending' ? 'open' : 'decided');
const KINDS = [
  { key: 'all', label: 'All' },
  { key: 'profile', label: 'Profile corrections' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'fee', label: 'Fee complaints' },
  { key: 'admitCard', label: 'Admit card' },
  { key: 'revaluation', label: 'Marks review' },
  { key: 'document', label: 'Download issues' },
  { key: 'leave', label: 'Leave / OD' },
  { key: 'certificate', label: 'Certificates' },
  { key: 'elective', label: 'Electives' },
  { key: 'transport', label: 'Bus pass' },
  { key: 'hostel', label: 'Hostel' },
  { key: 'placement', label: 'Placements' },
  { key: 'project', label: 'Projects' },
  { key: 'payment', label: 'Offline payments' }
];

export default function StudentRequests() {
  const { data, loading, error, reload } = useFetch('/api/student/requests');
  const [params] = useSearchParams();
  const focusRef = params.get('ref') || '';
  const [kind, setKind] = useState('all');
  const [replying, setReplying] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const rows = (data || []).filter((r) => kind === 'all' || r.kind === kind);
  const openCount = (data || []).filter((r) => stateOf(r) === 'open').length;
  const returnedCount = (data || []).filter((r) => stateOf(r) === 'returned').length;

  const withdraw = async (r) => {
    if (!window.confirm(`Withdraw "${r.title}"? This cannot be undone.`)) return;
    setBusy(true); setMessage(''); setErrorMessage('');
    try {
      await api.post(WITHDRAW_URL[r.kind](r.id));
      setMessage('Request withdrawn');
      reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not withdraw the request'));
    } finally {
      setBusy(false);
    }
  };

  const sendReply = async (event) => {
    event.preventDefault();
    setBusy(true); setMessage(''); setErrorMessage('');
    try {
      await api.post(`/api/requests/${replying.kind}/${encodeURIComponent(replying.threadRef || replying.reference)}/reply`, { message: replyText });
      setMessage('Reply sent');
      setReplying(null);
      setReplyText('');
      reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not send reply'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sp-page">
      <PageHeader
        title="My requests"
        subtitle={[
          openCount ? `${openCount} request${openCount > 1 ? 's' : ''} awaiting a decision` : '',
          returnedCount ? `${returnedCount} returned to you for action` : ''
        ].filter(Boolean).join(' · ') || 'Track every request you have raised'}
        action={<Link className="btn primary" to="/student/profile#corrections">New correction request</Link>}
      />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
      {!replying && <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />}
      <div className="tabs">
        {KINDS.map((k) => (
          <button key={k.key} type="button" className={kind === k.key ? 'active' : ''} onClick={() => setKind(k.key)}>
            {k.label}
          </button>
        ))}
      </div>
      {!rows.length ? <Empty message="No requests yet" /> : (
        <div className="sp-requests">
          {rows.map((r) => (
            <Card key={`${r.kind}-${r.id}`} className={`sp-request ${focusRef && (focusRef === r.reference || focusRef === r.threadRef) ? 'request-focused' : ''}`}>
              <div className="sp-request-top">
                <strong>{r.title}</strong>
                <Badge tone={TONE[r.status] || 'neutral'}>{r.status}</Badge>
              </div>
              <small className="sp-muted">{r.reference} · submitted {fmtDate(r.submittedAt)}</small>
              {r.detail && <p className="sp-request-detail">{r.detail}</p>}
              {stateOf(r) === 'returned' && <small><strong>Returned to you:</strong> please correct it and send it again.</small>}
              {stateOf(r) === 'open'
                ? <small>Waiting for: <strong>{r.nextRole || 'the office'}</strong></small>
                : stateOf(r) === 'returned' ? null
                : <small>Decided {r.decidedAt ? fmtDate(r.decidedAt) : ''}{r.reviewer ? ` by ${r.reviewer}` : ''}</small>}
              {r.comment && <small>Comment: {r.comment}</small>}

              {/* Decision history */}
              {!!r.history?.length && (
                <details className="request-history">
                  <summary>Decision history ({r.history.length})</summary>
                  {r.history.map((h, i) => (
                    <div key={i} className="request-history-item">
                      <strong>{h.action || 'Update'}</strong>
                      <span>{h.comment || h.reason || ''}</span>
                      <small>{h.user || ''} · {h.at ? fmtDate(h.at) : ''}</small>
                    </div>
                  ))}
                </details>
              )}

              {/* Clarification thread */}
              {!!r.thread?.length && (
                <div className="request-thread">
                  {r.thread.map((m, i) => (
                    <div key={i} className={`request-thread-msg ${m.role === 'student' ? 'mine' : ''}`}>
                      <small>{m.role} · {m.at ? fmtDate(m.at) : ''}</small>
                      <span>{m.message}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="row-actions" style={{ marginTop: 10 }}>
                {THREAD_KINDS.includes(r.kind) && (
                  <button
                    className="btn small ghost"
                    onClick={() => { setReplying(r); setReplyText(''); }}
                  >{stateOf(r) === 'decided' ? 'Add a message' : 'Reply / clarify'}</button>
                )}
                {WITHDRAW_URL[r.kind] && stateOf(r) === 'open' && (
                  <button className="btn small danger-ghost" disabled={busy} onClick={() => withdraw(r)}>Withdraw</button>
                )}
                <Link className="sp-link" to={r.link}>Open request →</Link>
              </div>
            </Card>
          ))}
        </div>
      )}

      {replying && (
        <Modal title={`Message on ${replying.reference}`} onClose={() => { setReplying(null); setErrorMessage(''); }}>
          <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
          <form onSubmit={sendReply}>
            <p className="muted-sm">{replying.title}</p>
            <div className="field">
              <span>Your message</span>
              <textarea rows="4" required value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder="Write your reply or clarification…" />
            </div>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setReplying(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send message'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

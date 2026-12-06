import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, Empty, ErrorBox, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/student-profile.css';
import '../../styles/portal.css';

const TONE = { pending: 'warning', approved: 'success', issued: 'success', resolved: 'success', rejected: 'danger' };
const KINDS = [
  { key: 'all', label: 'All' },
  { key: 'profile', label: 'Profile corrections' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'fee', label: 'Fee complaints' },
  { key: 'admitCard', label: 'Admit card' },
  { key: 'revaluation', label: 'Marks review' },
  { key: 'leave', label: 'Leave / OD' },
  { key: 'certificate', label: 'Certificates' },
  { key: 'elective', label: 'Electives' }
];

export default function StudentRequests() {
  const { data, loading, error, reload } = useFetch('/api/student/requests');
  const [params] = useSearchParams();
  const focusRef = params.get('ref') || '';
  const [kind, setKind] = useState('all');
  const [replying, setReplying] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const rows = (data || []).filter((r) => kind === 'all' || r.kind === kind);
  const openCount = (data || []).filter((r) => r.status === 'pending').length;

  const sendReply = async (event) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      await api.post(`/api/requests/${replying.kind}/${encodeURIComponent(replying.reference)}/reply`, { message: replyText });
      setMessage('Reply sent');
      setReplying(null);
      setReplyText('');
      reload();
    } catch (err) {
      setMessage(apiMessage(err, 'Could not send reply'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sp-page">
      <PageHeader
        title="My requests"
        subtitle={openCount ? `${openCount} request${openCount > 1 ? 's' : ''} awaiting a decision` : 'Track every request you have raised'}
        action={<Link className="btn primary" to="/student/profile#corrections">New correction request</Link>}
      />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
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
            <Card key={`${r.kind}-${r.id}`} className={`sp-request ${focusRef && focusRef === r.reference ? 'request-focused' : ''}`}>
              <div className="sp-request-top">
                <strong>{r.title}</strong>
                <Badge tone={TONE[r.status] || 'neutral'}>{r.status}</Badge>
              </div>
              <small className="sp-muted">{r.reference} · submitted {fmtDate(r.submittedAt)}</small>
              {r.detail && <p className="sp-request-detail">{r.detail}</p>}
              {r.status === 'pending'
                ? <small>Waiting for: <strong>{r.nextRole}</strong></small>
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
                <button
                  className="btn small ghost"
                  onClick={() => { setReplying(r); setReplyText(''); }}
                >{r.status === 'pending' ? 'Reply / clarify' : 'Add a message'}</button>
                <Link className="sp-link" to={r.link}>Open request →</Link>
              </div>
            </Card>
          ))}
        </div>
      )}

      {replying && (
        <Modal title={`Message on ${replying.reference}`} onClose={() => setReplying(null)}>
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

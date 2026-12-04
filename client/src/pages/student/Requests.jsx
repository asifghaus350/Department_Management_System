import { useState } from 'react';
import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Badge, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/student-profile.css';

const TONE = { pending: 'warning', approved: 'success', issued: 'success', resolved: 'success', rejected: 'danger' };
const KINDS = [
  { key: 'all', label: 'All' },
  { key: 'profile', label: 'Profile corrections' },
  { key: 'leave', label: 'Leave / OD' },
  { key: 'certificate', label: 'Certificates' },
  { key: 'elective', label: 'Electives' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'fee', label: 'Fees' }
];

export default function StudentRequests() {
  const { data, loading, error, reload } = useFetch('/api/student/requests');
  const [kind, setKind] = useState('all');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const rows = (data || []).filter((r) => kind === 'all' || r.kind === kind);
  const openCount = (data || []).filter((r) => r.status === 'pending').length;

  return (
    <div className="sp-page">
      <PageHeader
        title="My requests"
        subtitle={openCount ? `${openCount} request${openCount > 1 ? 's' : ''} awaiting a decision` : 'Track every request you have raised'}
        action={<Link className="btn primary" to="/student/profile#corrections">New correction request</Link>}
      />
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
            <Card key={`${r.kind}-${r.id}`} className="sp-request">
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
              <Link className="sp-link" to={r.link}>Open →</Link>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

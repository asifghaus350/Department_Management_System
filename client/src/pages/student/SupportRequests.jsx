import { Link } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Badge, Card, DataTable, ErrorBox, Loading, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';

// Student view of the support queue: every open profile, fee, admit card and
// marks-review request is tracked with its current office, how long it has been
// pending and the final response. Requests are raised from their own pages.
const RAISE = [
  { label: 'Profile correction', to: '/student/profile#corrections', office: 'Department Office' },
  { label: 'Fee complaint', to: '/student/fees#complaints', office: 'Accounts' },
  { label: 'Admit card correction', to: '/student/exams?tab=requests', office: 'Exam Cell' },
  { label: 'Marks review', to: '/student/results', office: 'Faculty / HOD' },
  { label: 'Admit card / result download issue', to: '/student/service-authority', office: 'Exam Cell' }
];
const TONE = { Open: 'warning', 'In review': 'info', Forwarded: 'info', Resolved: 'success', Rejected: 'danger' };

export default function StudentSupportRequests() {
  const { data, loading, error, reload } = useFetch('/api/support/mine', { refetchOnFocus: true });
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const rows = Array.isArray(data) ? data : [];

  return (
    <>
      <PageHeader title="Support requests" subtitle="Where each of your requests is and who is handling it" />

      <Card className="form-card">
        <div className="card-title"><h2>Raise a request</h2><span>Each request is raised from its own page and tracked here</span></div>
        <div className="row-actions" style={{ flexWrap: 'wrap' }}>
          {RAISE.map((item) => (
            <Link key={item.label} className="btn small ghost" to={item.to} title={`Handled by ${item.office}`}>{item.label}</Link>
          ))}
        </div>
      </Card>

      <Card style={{ marginTop: 16 }}>
        <div className="card-title"><h2>My support requests</h2><span>{rows.filter((r) => r.open).length} open</span></div>
        <DataTable
          columns={[
            { key: 'referenceNo', label: 'Reference' },
            { key: 'title', label: 'Request' },
            { key: 'currentOwner', label: 'With' },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={TONE[r.status] || 'neutral'}>{r.displayStatus || r.status}</Badge> },
            { key: 'pendingDuration', label: 'Pending for', render: (r) => (r.open ? r.pendingDuration : '—') },
            { key: 'createdAt', label: 'Raised', render: (r) => fmtDate(r.createdAt) },
            { key: 'finalResponse', label: 'Final response', render: (r) => r.finalResponse || '—' },
            {
              key: 'history', label: 'History', render: (r) => (r.history?.length ? (
                <details>
                  <summary>{r.history.length} step(s)</summary>
                  <ul className="muted-sm">
                    {r.history.map((h) => (
                      <li key={h._id || `${h.action}-${h.at}`}>
                        {fmtDate(h.at)} · {h.action}{h.toOwner ? ` → ${h.toOwner}` : ''}{h.note ? ` · ${h.note}` : ''}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : '—')
            }
          ]}
          rows={rows}
          empty="You have no support requests. Requests you raise appear here automatically."
        />
      </Card>
    </>
  );
}

import useFetch from '../../api/useFetch';
import { Card, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';

function Stars({ value }) {
  return <span className="rating-stars">{'★'.repeat(Math.round(value || 0))}<span>{'☆'.repeat(5 - Math.round(value || 0))}</span></span>;
}

export default function FacultyFeedback() {
  const summary = useFetch('/api/feedback/summary');
  const rows = useFetch('/api/feedback');

  if (summary.loading || rows.loading) return <Loading />;
  if (summary.error || rows.error) return <ErrorBox message={summary.error || rows.error} />;

  const overall = (summary.data || []).reduce((n, s) => n + s.overall, 0) / (summary.data?.length || 1) || 0;

  return (
    <>
      <PageHeader title="Feedback received" subtitle="What students say about your teaching" />
      <div className="stat-grid four">
        <StatCard label="Overall rating" value={`${overall.toFixed(1)} / 5`} tone="primary" />
        <StatCard label="Responses" value={rows.data?.length || 0} tone="violet" />
        <StatCard label="Faculty ranked" value={summary.data?.length || 0} tone="teal" />
        <StatCard label="Subjects covered" value={new Set((rows.data || []).map((r) => r.subjectId).filter(Boolean)).size} tone="amber" />
      </div>

      <Card>
        <div className="card-title"><h2>Rating summary</h2></div>
        {(summary.data || []).length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Faculty</th><th>Responses</th><th>Teaching</th><th>Clarity</th><th>Punctuality</th><th>Communication</th><th>Overall</th></tr></thead>
              <tbody>
                {summary.data.map((s) => (
                  <tr key={s.facultyId}>
                    <td><strong>{s.facultyName}</strong></td>
                    <td>{s.count}</td><td>{s.teaching}</td><td>{s.clarity}</td><td>{s.punctuality}</td><td>{s.communication}</td>
                    <td><Stars value={s.overall} /> {s.overall}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No feedback submitted yet.</p>}
      </Card>

      <Card>
        <div className="card-title"><h2>Student comments</h2></div>
        {(rows.data || []).filter((r) => r.comments).length ? (rows.data || []).filter((r) => r.comments).map((item) => (
          <div key={item._id} className="announcement-item">
            <strong>{item.facultyName} · {item.subjectId || 'General'}</strong>
            <p>{item.comments}</p>
            <small>{new Date(item.createdAt).toLocaleDateString()}</small>
          </div>
        )) : <p className="muted">No written comments yet.</p>}
      </Card>
    </>
  );
}

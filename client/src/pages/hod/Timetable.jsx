import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Loading, Modal, PageHeader, StatCard } from '../../components/UI';

export default function HodTimetable() {
  const { data, loading, error, reload } = useFetch('/api/hod/timetable');
  const [reviewing, setReviewing] = useState(null);
  const [form, setForm] = useState({ status: 'Approved', remark: '' });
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

  const columns = [
    { key: 'day', label: 'Day' },
    { key: 'time', label: 'Time' },
    { key: 'subjectName', label: 'Subject' },
    { key: 'facultyName', label: 'Faculty', render: (r) => r.facultyName || 'Not allotted' },
    { key: 'classType', label: 'Type' },
    { key: 'labGroup', label: 'Lab group', render: (r) => r.labGroup || '—' },
    { key: 'roomno', label: 'Room', render: (r) => r.roomno || '—' },
    { key: 'section', label: 'Sec', render: (r) => r.section || '—' },
    { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Approved' ? 'success' : r.status === 'Rejected' ? 'warning' : 'primary'}>{r.status}</Badge> },
    { key: 'actions', label: 'Actions', render: (r) => (
      <div className="row-actions">
        <button className="btn small ghost" onClick={() => { setReviewing(r); setForm({ status: r.status === 'Pending' ? 'Approved' : 'Pending', remark: r.remark || '' }); }}>Review</button>
        {!r.publishedAt && <button className="btn small primary" disabled={busy} onClick={() => publish(r)}>Publish</button>}
        {r.publishedAt && <Badge tone="success">Published</Badge>}
      </div>
    ) }
  ];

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
        <div className="card-title"><h2>Department timetable</h2><span>Approved classes appear on faculty dashboards</span></div>
        <DataTable columns={columns} rows={data?.slots} empty="No timetable slots yet" />
      </Card>

      {reviewing && (
        <Modal title={`Review · ${reviewing.subjectName}`} onClose={() => setReviewing(null)}>
          <form onSubmit={review} className="form-grid">
            <Field label="Decision">
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="Approved">Approve</option>
                <option value="Pending">Send back for correction</option>
                <option value="Rejected">Reject</option>
              </select>
            </Field>
            <Field label="Remark"><textarea rows="3" value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setReviewing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save decision'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

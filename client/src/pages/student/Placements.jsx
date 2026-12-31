import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, Empty, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

export default function StudentPlacements() {
  const { data, loading, error, reload } = useFetch('/api/student/placements');
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const rows = data?.rows || [];
  const applied = rows.filter((r) => r.application).length;
  const open = rows.filter((r) => r.canApply).length;

  const apply = async (drive) => {
    setBusyId(drive.driveId); setMessage(''); setErrorMessage('');
    try {
      await api.post(`/api/student/placements/${encodeURIComponent(drive.driveId)}/apply`);
      setMessage(`Applied to ${drive.company}`);
      reload();
    } catch (err) {
      // Shown as an error, not in the success style (C7).
      setErrorMessage(apiMessage(err, 'Could not apply'));
    } finally {
      setBusyId('');
    }
  };

  const statusTone = { Applied: 'primary', Shortlisted: 'warning', Interview: 'warning', Selected: 'success', Rejected: 'danger' };

  return (
    <>
      <PageHeader title="Placements" subtitle="Eligible drives, deadlines and application status" />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <div className="stat-grid three exam-stats">
        <StatCard label="Eligible drives" value={rows.length} hint="Matching your profile" tone="primary" />
        <StatCard label="Open to apply" value={open} hint="Before deadline" tone="teal" />
        <StatCard label="Applied" value={applied} hint="Your applications" tone="primary" />
      </div>

      <div className="notice-list">
        {rows.length === 0 ? (
          <Card><Empty message="No placement drives match your profile right now" /></Card>
        ) : rows.map((d) => (
          <Card key={d.driveId} className="notice-card">
            <div className="notice-top">
              <div>
                <strong>{d.company} · {d.role}</strong>
                <div className="muted-sm">{d.driveId}{d.location ? ` · ${d.location}` : ''}</div>
              </div>
              {d.application
                ? <Badge tone={statusTone[d.application.status] || 'neutral'}>{d.application.status}</Badge>
                : d.deadlinePassed
                  ? <Badge tone="neutral">Closed</Badge>
                  : <Badge tone="success">Open</Badge>}
            </div>
            {d.description && <p className="notice-content">{d.description}</p>}
            <div className="notice-meta">
              {d.package && <span>Package <strong>{d.package}</strong></span>}
              <span>Deadline <strong className={d.deadlinePassed ? 'text-danger' : ''}>{fmtDate(d.applicationDeadline)}</strong></span>
              {d.driveDate && <span>Drive {fmtDate(d.driveDate)}</span>}
              <span>Min {d.eligibility?.minPercentage || 0}% · semester {d.eligibility?.semesters?.join(', ') || 'any'}</span>
            </div>
            {d.application?.remark && <p className="muted-sm" style={{ marginTop: 8 }}>Remark: {d.application.remark}</p>}
            {d.application && <small className="sp-muted">Applied {fmtDate(d.application.appliedAt)}</small>}
            <div className="row-actions" style={{ marginTop: 10 }}>
              <button
                className="btn small primary"
                disabled={!d.canApply || !!busyId}
                onClick={() => apply(d)}
              >
                {busyId === d.driveId ? 'Applying…' : d.application ? 'Applied' : d.deadlinePassed ? 'Deadline passed' : 'Apply now'}
              </button>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

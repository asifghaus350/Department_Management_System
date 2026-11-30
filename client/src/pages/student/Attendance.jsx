import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { Card, DataTable, Empty, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

export default function Attendance() {
  const { data, loading, error, reload } = useFetch('/api/student/attendance');
  const [subject, setSubject] = useState('');
  const [status, setStatus] = useState('');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { threshold, subjects, overall, records } = data;
  const shortCount = subjects.filter((s) => s.short).length;
  const rows = records
    .filter((r) => !subject || r.subjectId === subject)
    .filter((r) => !status || r.status === status);

  return (
    <>
      <PageHeader title="Attendance" subtitle={`Minimum required: ${threshold}% in every subject`} />

      <div className="stat-grid four">
        <StatCard
          label="Overall"
          value={overall.percentage === null ? '—' : `${overall.percentage}%`}
          hint={`${overall.present} of ${overall.total} classes`}
          tone={overall.percentage !== null && overall.percentage < threshold ? 'rose' : 'teal'}
        />
        <StatCard label="Classes attended" value={overall.present} hint="Present" tone="primary" />
        <StatCard label="Classes missed" value={overall.absent} hint="Absent" tone="amber" />
        <StatCard
          label="Short subjects"
          value={shortCount}
          hint={shortCount ? `Below ${threshold}%` : 'All good'}
          tone={shortCount ? 'rose' : 'teal'}
        />
      </div>

      <div className="pt-section-title"><h2>Subject wise</h2><span>Tap a subject to see its classes</span></div>
      {!subjects.length ? (
        <Card><Empty message="No subjects in your semester yet." /></Card>
      ) : (
        <div className="pt-cards">
          {subjects.map((s) => {
            const none = s.percentage === null;
            return (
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
                  <strong style={{ fontSize: 22 }} className={s.short ? 'text-danger' : none ? '' : 'text-success'}>
                    {none ? '—' : `${s.percentage}%`}
                  </strong>
                </div>
                <div className={`pt-progress ${none ? 'none' : s.short ? 'short' : ''}`}>
                  <span style={{ width: `${s.percentage ?? 0}%` }} />
                </div>
                <div className="muted-sm">{s.present} present · {s.absent} absent · {s.total} total</div>
                {none ? (
                  <div className="pt-hint info">No classes recorded yet.</div>
                ) : s.short ? (
                  <div className="pt-hint bad">
                    Attend the next <strong>{s.needed}</strong> class{s.needed === 1 ? '' : 'es'} in a row to reach {threshold}%.
                  </div>
                ) : (
                  <div className="pt-hint ok">
                    {s.canMiss
                      ? <>You can miss up to <strong>{s.canMiss}</strong> class{s.canMiss === 1 ? '' : 'es'} and stay above {threshold}%.</>
                      : <>You are exactly at the limit, do not miss the next class.</>}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <Card>
        <div className="card-title">
          <h2>Class log</h2>
          <span>{rows.length} records</span>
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
              <option value="Present">Present</option>
              <option value="Absent">Absent</option>
            </select>
          </label>
        </div>
        <DataTable
          rows={rows}
          empty="No attendance records"
          columns={[
            { key: 'date', label: 'Date', render: (r) => fmtDate(r.date, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) },
            { key: 'subjectName', label: 'Subject' },
            {
              key: 'status', label: 'Status',
              render: (r) => <span className={`badge ${r.status === 'Present' ? 'success' : 'danger'}`}>{r.status}</span>
            }
          ]}
        />
      </Card>
    </>
  );
}

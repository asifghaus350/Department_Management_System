import { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiMessage, downloadFile } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, ErrorBox, Field, Loading, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function monthRange() {
  const now = new Date();
  return { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
}
function weekRange() {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { from: ymd(monday), to: ymd(sunday) };
}
const qs = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v !== null && v !== undefined)).toString();

const STATE_TONE = { Delivered: 'success', Pending: 'neutral', Unconfirmed: 'danger', Cancelled: 'neutral', Rescheduled: 'warning', Moved: 'neutral' };
const ATTR_TONE = { Scheduled: 'neutral', Substitute: 'primary', Makeup: 'warning', Cancelled: 'danger', Rescheduled: 'warning', 'Ad-hoc': 'neutral' };

export default function FacultyWorkload() {
  const [range, setRange] = useState(monthRange);
  const [subjectId, setSubjectId] = useState('');
  const [state, setState] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const base = { from: range.from, to: range.to, subjectId };
  const events = { events: ['attendance.updated', 'workload.updated', 'timetable.updated'] };
  const summary = useFetch(`/api/step047/reports/faculty_workload_summary?${qs(base)}`, events);
  const detail = useFetch(`/api/step047/reports/faculty_workload_detail?${qs({ ...base, page, limit: 50 })}`, events);

  const me = summary.data?.rows?.[0];
  const ds = detail.data?.summary || {};
  const subjects = ds.bySubject || [];
  const rows = (detail.data?.rows || []).filter((r) => !state || r.deliveryState === state);
  const planned = me ? (me.scheduled || 0) + (me.substitute || 0) + (me.makeup || 0) : 0;
  const compliance = me?.compliancePercent ?? (planned ? Math.round(((me?.delivered || 0) / planned) * 100) : null);

  const download = async (type, format) => {
    setError('');
    try {
      await downloadFile(`/api/step047/reports/${type}/export?${qs({ ...base, format })}`, `${type}-${range.from}-${range.to}.${format}`);
    } catch (e) {
      setError(apiMessage(e, 'Could not download the workload report'));
    }
  };
  const changeRange = (next) => { setRange(next); setPage(1); };

  return (
    <>
      <PageHeader
        title="My Workload"
        subtitle="Planned and delivered teaching from the published timetable and your submitted registers"
        action={(
          <div className="row-actions">
            <button type="button" className="btn small ghost" onClick={() => download('faculty_workload_detail', 'pdf')}>Download PDF</button>
            <button type="button" className="btn small ghost" onClick={() => download('faculty_workload_detail', 'xlsx')}>Excel</button>
            <button type="button" className="btn small ghost" onClick={() => download('faculty_workload_detail', 'csv')}>CSV</button>
          </div>
        )}
      />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <Card className="form-card">
        <div className="pt-toolbar">
          <label className="field"><span>From</span><input type="date" value={range.from} max={range.to} onChange={(e) => changeRange({ ...range, from: e.target.value })} /></label>
          <label className="field"><span>To</span><input type="date" value={range.to} min={range.from} onChange={(e) => changeRange({ ...range, to: e.target.value })} /></label>
          <label className="field">
            <span>Subject</span>
            <select value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setPage(1); }}>
              <option value="">All subjects</option>
              {[...new Map(subjects.map((s) => [s.subjectId, s])).values()].map((s) => <option key={s.subjectId} value={s.subjectId}>{s.subjectName}</option>)}
            </select>
          </label>
          <div className="row-actions" style={{ alignSelf: 'end' }}>
            <button type="button" className="btn small ghost" onClick={() => changeRange(weekRange())}>This week</button>
            <button type="button" className="btn small ghost" onClick={() => changeRange(monthRange())}>This month</button>
          </div>
        </div>
      </Card>

      {(summary.error || detail.error) && <ErrorBox message={summary.error || detail.error} onRetry={() => { summary.reload(); detail.reload(); }} />}
      {(summary.loading && !summary.data) || (detail.loading && !detail.data) ? <Loading /> : (
        <>
          <div className="stat-grid four">
            <StatCard label="Planned classes" value={planned} hint={`${me?.scheduled || 0} scheduled · ${me?.substitute || 0} substitute · ${me?.makeup || 0} makeup`} />
            <StatCard label="Delivered" value={me?.delivered || 0} hint={`${me?.deliveredHours ?? 0} h delivered of ${me?.scheduledHours ?? 0} h scheduled`} tone="teal" />
            <StatCard label="Pending / unconfirmed" value={`${ds.pending ?? me?.pending ?? 0} / ${ds.unconfirmedPast ?? me?.unconfirmedPast ?? 0}`} hint="Upcoming / past classes with no submitted register" tone={(ds.unconfirmedPast ?? me?.unconfirmedPast) ? 'rose' : 'amber'} />
            <StatCard label="Compliance" value={compliance === null || compliance === undefined ? '—' : `${compliance}%`} hint={`${me?.cancelled || 0} cancelled · ${me?.rescheduled || 0} rescheduled`} tone={compliance !== null && compliance < 100 ? 'amber' : 'teal'} />
          </div>
          {me?.expectedHours ? (
            <p className="muted-sm">Expected {me.expectedHours} h for this period · utilisation {me.utilisationPercent ?? '—'}%</p>
          ) : null}
          {(ds.unconfirmed || 0) > 0 && (
            <div className="pt-hint warn">
              {ds.unconfirmed} delivered class(es) still need a delivery confirmation (topic covered and duration). Open the class in <Link to="/faculty/attendance">Attendance</Link> to confirm.
            </div>
          )}

          <Card>
            <div className="card-title"><h2>Subject-wise workload</h2><span>{fmtDate(range.from)} – {fmtDate(range.to)}</span></div>
            <DataTable
              rows={subjects}
              empty="No timetabled teaching in this period"
              columns={[
                { key: 'subject', label: 'Subject', render: (s) => <span>{s.subjectName}<br /><small className="muted">{s.subjectId}{s.section ? ` · Sec ${s.section}` : ''}{s.labGroup ? ` · Lab ${s.labGroup}` : ''}</small></span> },
                { key: 'planned', label: 'Planned' },
                { key: 'delivered', label: 'Delivered' },
                { key: 'confirmed', label: 'Confirmed' },
                { key: 'pending', label: 'Pending' },
                { key: 'unconfirmedPast', label: 'Not submitted', render: (s) => (s.unconfirmedPast ? <strong className="text-danger">{s.unconfirmedPast}</strong> : 0) },
                { key: 'substitute', label: 'Substitute' },
                { key: 'makeup', label: 'Makeup' },
                { key: 'cancelled', label: 'Cancelled' },
                { key: 'deliveredHours', label: 'Hours' },
                { key: 'compliancePercent', label: 'Compliance', render: (s) => (s.compliancePercent === null ? '—' : `${s.compliancePercent}%`) }
              ]}
            />
          </Card>

          <Card>
            <div className="card-title">
              <h2>Class-by-class</h2>
              <span className="row-actions">
                <select value={state} onChange={(e) => setState(e.target.value)} aria-label="Filter by delivery state">
                  <option value="">All states</option>
                  {['Delivered', 'Pending', 'Unconfirmed', 'Cancelled', 'Rescheduled'].map((v) => <option key={v} value={v}>{v === 'Unconfirmed' ? 'Not submitted (past)' : v}</option>)}
                </select>
              </span>
            </div>
            <DataTable
              rows={rows}
              empty="No classes match"
              columns={[
                { key: 'date', label: 'Date', render: (r) => <span>{fmtDate(r.date)}<br /><small className="muted">{r.startTime}–{r.endTime}</small></span> },
                { key: 'subjectName', label: 'Subject', render: (r) => <span>{r.subjectName}<br /><small className="muted">{r.section ? `Sec ${r.section}` : ''}{r.labGroup ? ` · Lab ${r.labGroup}` : ''}{r.room ? ` · ${r.room}` : ''}</small></span> },
                { key: 'attribution', label: 'Type', render: (r) => <Badge tone={ATTR_TONE[r.attribution] || 'neutral'}>{r.attribution}</Badge> },
                { key: 'deliveryState', label: 'Delivery', render: (r) => <Badge tone={STATE_TONE[r.deliveryState] || 'neutral'}>{r.deliveryState === 'Unconfirmed' ? 'Not submitted' : r.deliveryState}</Badge> },
                { key: 'confirmed', label: 'Confirmed', render: (r) => (r.delivered ? (r.deliveryConfirmed ? 'Yes' : <Link to={`/faculty/attendance?${qs({ subject: r.subjectId, section: r.section, labGroup: r.labGroup, date: r.date })}`}>Confirm</Link>) : '—') },
                { key: 'topicCovered', label: 'Topic', render: (r) => r.topicCovered || '—' },
                { key: 'minutes', label: 'Minutes', render: (r) => r.deliveredMinutes || r.durationMinutes || 0 }
              ]}
            />
            {detail.data?.pagination?.pages > 1 && (
              <div className="form-actions">
                <button type="button" className="btn small ghost" disabled={!detail.data.pagination.hasPrev} onClick={() => setPage((p) => p - 1)}>Previous</button>
                <span className="muted-sm">Page {detail.data.pagination.page} of {detail.data.pagination.pages}</span>
                <button type="button" className="btn small ghost" disabled={!detail.data.pagination.hasNext} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

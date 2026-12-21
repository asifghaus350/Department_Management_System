import { Badge, Card, Empty } from './UI';
import { fmtDate } from '../utils/format';

const STATUS_TONE = {
  Scheduled: 'neutral',
  Cancelled: 'danger',
  Changed: 'warning',
  Rescheduled: 'warning',
  Moved: 'primary',
  Makeup: 'primary'
};

export function SessionStatusBadge({ status }) {
  if (!status || status === 'Scheduled') return null;
  return <Badge tone={STATUS_TONE[status] || 'neutral'}>{status}</Badge>;
}

export function SessionDetails({ session }) {
  const s = session;
  return (
    <div>
      <strong>{s.subjectName || s.subjectId || 'Class'}</strong>
      <div className="muted-sm">
        {[s.time, s.room && `Room ${s.room}`, s.classType].filter(Boolean).join(' · ')}
      </div>
      <div className="muted-sm">
        {s.faculty?.length ? s.faculty.join(', ') : 'Faculty to be announced'}
        {s.substitute ? ' (substitute)' : ''}
      </div>
      {(s.section || s.labGroup) && (
        <div className="muted-sm">
          {[s.section && `Section ${s.section}`, s.labGroup && `Lab group ${s.labGroup}`].filter(Boolean).join(' · ')}
        </div>
      )}
      {s.status === 'Changed' && s.originalRoom !== undefined && (
        <div className="muted-sm">Room changed from {s.originalRoom || '—'}</div>
      )}
      {s.movedTo && (
        <div className="muted-sm">Moved to {fmtDate(s.movedTo.date)} {s.movedTo.time}</div>
      )}
      {s.status === 'Makeup' && (
        <div className="muted-sm">Makeup for {fmtDate(s.makeupFor?.date || s.movedFrom)}</div>
      )}
      {s.status === 'Moved' && (
        <div className="muted-sm">Rescheduled from {fmtDate(s.movedFrom)}</div>
      )}
      {s.note && s.status !== 'Scheduled' && <div className="muted-sm">{s.note}</div>}
    </div>
  );
}

// Central effective timetable read model rendered for faculty/HOD views.
export default function EffectiveSessions({ sessions = [], title = 'Effective timetable', subtitle = '', empty = 'No sessions in this period' }) {
  const rows = [...sessions].sort((a, b) => String(a.date).localeCompare(String(b.date))
    || (a.startMin ?? 9999) - (b.startMin ?? 9999));
  return (
    <Card>
      <div className="card-title">
        <h2>{title}</h2>
        <span>{subtitle || `${rows.length} session${rows.length === 1 ? '' : 's'}`}</span>
      </div>
      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Time</th>
                <th>Class</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.occurrenceId || `${s.slotId}-${s.date}-${s.changeId || ''}`}>
                  <td>{fmtDate(s.date)}<br /><small className="muted">{s.day}</small></td>
                  <td>{s.time || '—'}</td>
                  <td><SessionDetails session={s} /></td>
                  <td><SessionStatusBadge status={s.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty message={empty} />}
    </Card>
  );
}

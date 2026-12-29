import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api/http';
import useFetch from '../../api/useFetch';
import { Badge, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import TimetablePdfButton from '../../components/TimetablePdfButton';
import '../../styles/student-dashboard.css';
import '../../styles/student-academics.css';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function mondayOf(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

const STATUS_TONE = { Cancelled: 'danger', Changed: 'warning', Rescheduled: 'warning', Moved: 'primary', Makeup: 'primary' };

function Session({ s, compact, focusChange }) {
  const focused = focusChange && (s.changeIds || []).includes(focusChange);
  return (
    <div className={`sa-session ${s.status === 'Cancelled' ? 'is-cancelled' : ''} ${s.classType === 'Lab' ? 'is-lab' : ''} ${focused ? 'request-focused' : ''}`}>
      <div className="sa-session-head">
        <span className="sa-time">{s.time || '—'}</span>
        {s.status !== 'Scheduled' && <Badge tone={STATUS_TONE[s.status] || 'neutral'}>{s.status}</Badge>}
      </div>
      <strong>{s.subjectName}</strong>
      <small>
        {[s.classType, s.room && `Room ${s.room}`].filter(Boolean).join(' · ')}
      </small>
      {!compact && <small>{s.faculty?.length ? s.faculty.join(', ') : 'Faculty to be announced'}{s.substitute ? ' (substitute)' : ''}</small>}
      {!compact && (s.section || s.labGroup) && (
        <small>{[s.section && `Section ${s.section}`, s.labGroup && `Lab group ${s.labGroup}`].filter(Boolean).join(' · ')}</small>
      )}
      {s.status === 'Changed' && s.originalRoom !== undefined && <small className="sd-change">Room changed from {s.originalRoom || '—'}</small>}
      {s.movedTo && <small className="sd-change">Moved to {fmtDate(s.movedTo.date)} {s.movedTo.time}</small>}
      {s.status === 'Makeup' && <small className="sd-change">Makeup for {fmtDate(s.makeupFor?.date || s.movedFrom)}</small>}
      {s.status === 'Moved' && <small className="sd-change">Rescheduled from {fmtDate(s.movedFrom)}</small>}
      {s.note && s.status !== 'Scheduled' && !compact && <small className="sd-change">{s.note}</small>}
    </div>
  );
}

export default function StudentTimetable() {
  const [weekStart, setWeekStart] = useState(() => ymd(mondayOf(new Date())));
  const [view, setView] = useState('day');
  const [selected, setSelected] = useState(() => ymd(new Date()));
  // A notification link (?change=<id>) opens the week and day of that change.
  const [params] = useSearchParams();
  const focusChange = params.get('change') || '';
  const [changeNote, setChangeNote] = useState('');
  useEffect(() => {
    if (!focusChange) return;
    let live = true;
    api.get('/api/student/timetable-changes', { params: { id: focusChange } }).then(({ data: rows }) => {
      if (!live) return;
      const change = (rows || []).find((c) => String(c._id) === focusChange);
      if (!change) { setChangeNote('That timetable change is no longer available.'); return; }
      const day = change.newDate || change.date;
      if (!day) return;
      setWeekStart(ymd(mondayOf(fromYmd(day))));
      setSelected(day);
      setView('day');
      setChangeNote('');
    }).catch(() => live && setChangeNote('Could not open that timetable change.'));
    return () => { live = false; };
  }, [focusChange]);
  const { data, loading, error, reload } = useFetch(`/api/student/timetable?from=${weekStart}&days=7`, {
    events: ['timetable.published', 'timetable.updated', 'timetable.cancelled', 'notice.published'],
    refetchOnFocus: true
  });

  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => ymd(addDays(fromYmd(weekStart), i))),
    [weekStart]
  );

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { placement = {}, sessions = [], published, pending, todayDate } = data;
  const activeDay = days.includes(selected) ? selected : days[0];
  const byDay = Object.fromEntries(days.map((d) => [d, sessions.filter((s) => s.date === d)]));
  const changes = sessions.filter((s) => s.status !== 'Scheduled');

  const moveWeek = (n) => {
    const next = addDays(fromYmd(weekStart), n * 7);
    setWeekStart(ymd(next));
    setSelected(ymd(next));
  };
  const thisWeek = () => {
    setWeekStart(ymd(mondayOf(new Date())));
    setSelected(ymd(new Date()));
  };

  const subtitle = [placement.semesterName, placement.section && `Section ${placement.section}`, placement.labGroup && `Lab group ${placement.labGroup}`]
    .filter(Boolean).join(' · ');

  return (
    <>
      <PageHeader title="Timetable" subtitle={subtitle || 'Your classes'} action={<TimetablePdfButton from={days[0]} to={days[6]} />} />

      {!published ? (
        <Card>
          <Empty message={pending
            ? 'Timetable not published yet. Your department is still preparing it.'
            : 'No timetable has been set up for your semester and section yet.'}
          />
        </Card>
      ) : (
        <>
          <div className="sa-toolbar">
            <div className="tabs">
              <button type="button" className={view === 'day' ? 'active' : ''} onClick={() => setView('day')}>Day</button>
              <button type="button" className={view === 'week' ? 'active' : ''} onClick={() => setView('week')}>Week</button>
            </div>
            <div className="row-actions">
              <button type="button" className="btn small ghost" onClick={() => moveWeek(-1)}>← Previous</button>
              <button type="button" className="btn small ghost" onClick={thisWeek}>This week</button>
              <button type="button" className="btn small ghost" onClick={() => moveWeek(1)}>Next →</button>
            </div>
          </div>
          {changeNote && <p className="muted-sm">{changeNote}</p>}
          <p className="muted-sm sa-range">
            {fmtDate(fromYmd(days[0]), { day: 'numeric', month: 'short' })} – {fmtDate(fromYmd(days[6]), { day: 'numeric', month: 'short', year: 'numeric' })}
            {changes.length ? ` · ${changes.length} change${changes.length === 1 ? '' : 's'} this week` : ''}
          </p>

          {view === 'day' ? (
            <Card>
              <div className="day-pills">
                {days.map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`day-pill ${d === activeDay ? 'active' : ''} ${d === todayDate ? 'is-today' : ''}`}
                    onClick={() => setSelected(d)}
                  >
                    {fmtDate(fromYmd(d), { weekday: 'short' })} {fromYmd(d).getDate()}
                  </button>
                ))}
              </div>
              {byDay[activeDay].length ? (
                <div className="sa-day-list">
                  {byDay[activeDay].map((s) => <Session key={`${s.occurrenceId || s.slotId}-${s.status}`} s={s} focusChange={focusChange} />)}
                </div>
              ) : (
                <Empty message={activeDay === todayDate ? 'No classes today' : 'No classes on this day'} />
              )}
            </Card>
          ) : (
            <div className="sa-week">
              {days.map((d) => (
                <div key={d} className={`sa-week-col ${d === todayDate ? 'is-today' : ''}`}>
                  <div className="sa-week-head">
                    <strong>{fmtDate(fromYmd(d), { weekday: 'short' })}</strong>
                    <small>{fmtDate(fromYmd(d), { day: 'numeric', month: 'short' })}</small>
                  </div>
                  {byDay[d].length
                    ? byDay[d].map((s) => <Session key={`${s.occurrenceId || s.slotId}-${s.status}`} s={s} compact />)
                    : <small className="muted-sm sa-none">No classes</small>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

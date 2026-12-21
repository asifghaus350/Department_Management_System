import { useState } from 'react';
import { Card, Empty } from './UI';
import '../styles/portal.css';

const conflictLabel = (slot) => {
  const count = Number(slot.conflictCount || slot.conflicts?.length || 0);
  return count > 0 ? `${count} conflict(s) — needs attention` : '';
};

const DAYS = [
  { key: 'SUNDAY', short: 'Sun' }, { key: 'MONDAY', short: 'Mon' },
  { key: 'TUESDAY', short: 'Tue' }, { key: 'WEDNESDAY', short: 'Wed' },
  { key: 'THURSDAY', short: 'Thu' }, { key: 'FRIDAY', short: 'Fri' },
  { key: 'SATURDAY', short: 'Sat' }
];

export default function TimetableGrid({ slots = [], title = 'Timetable', todayDay, onRequestChange }) {
  const serverToday = DAYS.findIndex((day) => day.key === todayDay);
  const todayIndex = serverToday >= 0 ? serverToday : new Date().getDay();
  const [index, setIndex] = useState(todayIndex);
  const day = DAYS[index].key;
  const rows = slots
    .filter((slot) => slot.day === day)
    .sort((a, b) => a.time.localeCompare(b.time));

  return (
    <Card className="timetable-card">
      <div className="timetable-head">
        <div>
          <h2>{title}</h2>
          <small>Select a day to view classes</small>
        </div>
        {index === todayIndex && <span className="badge primary">Today</span>}
      </div>

      <div className="day-pills">
        {DAYS.map((item, i) => (
          <button
            key={item.key}
            type="button"
            className={`day-pill ${i === index ? 'active' : ''} ${i === todayIndex ? 'is-today' : ''}`}
            aria-pressed={i === index}
            aria-current={i === todayIndex ? 'date' : undefined}
            onClick={() => setIndex(i)}
          >
            {item.short}
          </button>
        ))}
      </div>

      {rows.length ? (
        <>
          <div className="table-wrap timetable-table">
            <table>
              <thead>
                <tr><th>Time</th><th>Subject</th><th>Room</th><th>Semester</th>{onRequestChange && <th>Actions</th>}</tr>
              </thead>
              <tbody>
                {rows.map((slot) => (
                  <tr key={slot._id}>
                    <td><strong>{slot.time}</strong></td>
                    <td>{slot.subjectName || slot.subjectId || '—'}</td>
                    <td>{slot.roomno || '—'}</td>
                    <td>
                      {slot.semesterId || '—'}
                      {conflictLabel(slot) && <span className="badge warning" title={conflictLabel(slot)}> {conflictLabel(slot)}</span>}
                    </td>
                    {onRequestChange && (
                      <td>
                        <button type="button" className="btn small ghost" onClick={() => onRequestChange(slot)}>
                          Request change
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="timetable-list" aria-label={`Classes for ${DAYS[index].short}`}>
            {rows.map((slot) => (
              <li key={slot._id}>
                <span className="timetable-time">{slot.time}</span>
                <div>
                  <strong>{slot.subjectName || slot.subjectId || '—'}</strong>
                  <small>
                    {[slot.roomno && `Room ${slot.roomno}`, slot.semesterId].filter(Boolean).join(' · ') || 'Room not listed'}
                  </small>
                  {conflictLabel(slot) && <small className="text-warning">{conflictLabel(slot)}</small>}
                  {onRequestChange && (
                    <div className="row-actions">
                      <button type="button" className="btn small ghost" onClick={() => onRequestChange(slot)}>
                        Request change
                      </button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <Empty message={`No classes scheduled for ${DAYS[index].short}`} />
      )}
    </Card>
  );
}

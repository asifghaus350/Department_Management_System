import { useState } from 'react';
import { apiMessage, downloadFile } from '../api/http';
import { resolveTimetableRange, timetableExportQuery, timetablePdfFileName } from '../utils/timetableWeek';

// Downloads the caller's own effective timetable as a PDF. Pass `from` and
// `to` (YYYY-MM-DD) to export the week the page is showing; without them the
// current week is used. The server scopes the timetable_schedule report to
// the signed-in role.
export default function TimetablePdfButton({ from, to, filters = {}, label = 'Download timetable (PDF)' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const download = async () => {
    // Older callers passed the dates inside filters; explicit props win.
    const range = resolveTimetableRange({ from: from ?? filters.from, to: to ?? filters.to });
    if (range.error) {
      setError(range.error);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await downloadFile(
        `/api/step047/reports/timetable_schedule/export?${timetableExportQuery(range, filters)}`,
        timetablePdfFileName(range)
      );
    } catch (e) {
      setError(apiMessage(e, 'Could not download the timetable'));
    } finally {
      setBusy(false);
    }
  };
  const shown = from && to ? `Download the timetable for ${from} to ${to}` : 'Download the timetable for this week';
  return (
    <span className="row-actions">
      <button type="button" className="btn small ghost" disabled={busy} onClick={download} title={shown} aria-label={shown}>
        {busy ? 'Preparing…' : label}
      </button>
      {error && <small className="text-danger" role="alert">{error}</small>}
    </span>
  );
}

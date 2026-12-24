import { useState } from 'react';
import { apiMessage, downloadFile } from '../api/http';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Downloads the caller's own effective timetable for the current week as a
// PDF. The server scopes the timetable_schedule report to the signed-in role.
export default function TimetablePdfButton({ filters = {}, label = 'Download timetable (PDF)' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const download = async () => {
    setBusy(true);
    setError('');
    try {
      const now = new Date();
      const monday = new Date(now);
      monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      const params = new URLSearchParams({ format: 'pdf', from: ymd(monday), to: ymd(sunday) });
      Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, v); });
      await downloadFile(`/api/step047/reports/timetable_schedule/export?${params}`, `timetable-${ymd(monday)}.pdf`);
    } catch (e) {
      setError(apiMessage(e, 'Could not download the timetable'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="row-actions">
      <button type="button" className="btn small ghost" disabled={busy} onClick={download}>{busy ? 'Preparing…' : label}</button>
      {error && <small className="text-danger" role="alert">{error}</small>}
    </span>
  );
}

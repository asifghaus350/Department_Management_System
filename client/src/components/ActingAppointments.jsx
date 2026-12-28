import { useState } from 'react';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuthority } from '../context/AuthorityContext.jsx';
import { Alert } from './UI';

// Approved acting HOD / Dean / Exam Cell appointments for the signed-in
// employee. Authority begins only after the appointee accepts, so the
// appointee accepts or declines here; the role then appears in the switcher.
export default function ActingAppointments() {
  const { refreshAuthority } = useAuthority();
  const { data, reload } = useFetch('/api/acting-assignments/mine', { refetchOnFocus: true });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const pending = (data?.assignments || []).filter((a) => a.canRespond);
  if (!pending.length && !message && !issue) return null;

  const respond = async (row, action) => {
    let body = {};
    if (action === 'decline') {
      const reason = window.prompt('Reason for declining this acting appointment');
      if (!reason || reason.trim().length < 3) return;
      body = { reason: reason.trim() };
    }
    setBusy(true); setIssue(''); setMessage('');
    try {
      await api.post(`/api/acting-assignments/${row._id}/${action}`, body);
      setMessage(action === 'accept'
        ? `Acting ${row.role} appointment accepted. Switch role from the header when it starts.`
        : `Acting ${row.role} appointment declined.`);
      await refreshAuthority?.();
      reload();
    } catch (err) {
      setIssue(apiMessage(err, 'Could not update the appointment'));
    } finally {
      setBusy(false);
    }
  };

  const fmt = (value) => (value ? new Date(value).toLocaleDateString('en-IN') : '—');
  return (
    <div className="acting-appointments">
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />
      {pending.map((row) => (
        <div key={row._id} className="alert info">
          <strong>Acting {row.role} appointment {row.reference}</strong>
          {' · '}{row.role === 'dean' ? `School ${row.schoolId}` : `Department ${row.departmentId}`}
          {' · '}{fmt(row.from)} to {fmt(row.until)}
          {row.reason ? ` · ${row.reason}` : ''}
          <div className="row-actions" style={{ marginTop: 8 }}>
            <button type="button" className="btn small primary" disabled={busy} onClick={() => respond(row, 'accept')}>Accept</button>
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => respond(row, 'decline')}>Decline</button>
          </div>
        </div>
      ))}
    </div>
  );
}

import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

const SCOPES = ['all', 'staff', 'school', 'department', 'programme', 'batch', 'section', 'subject'];

export default function NoticesSupport() {
  const [tab, setTab] = useState('notices');
  const notices = useFetch('/api/announcements');
  const queue = useFetch('/api/support/queue');
  const mine = useFetch('/api/support/mine');
  const [notice, setNotice] = useState({
    title: '', content: '', audienceScope: 'all', schoolId: '', departmentId: '', batch: '',
    expiresAt: '', sender: ''
  });
  const [forward, setForward] = useState({ toOwner: 'Accounts', note: '' });
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  if (notices.loading || queue.loading || mine.loading) return <Loading />;

  const run = async (method, url, body, ok) => {
    setBusy(true); setMessage(''); setIssue('');
    try {
      const { data } = await api.request({ method, url, data: body });
      setMessage(ok || data.message || 'Saved');
      notices.reload(); queue.reload(); mine.reload();
      return data;
    } catch (err) { setIssue(apiMessage(err, 'Action failed')); return null; }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Notices & support requests" subtitle="Audience-scoped notices and a tracked, forwarded support queue" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

      <div className="action-tabs">
        {[['notices', 'Notices'], ['queue', 'Support queue'], ['mine', 'My support']].map(([key, label]) => (
          <button key={key} className={`pt-chip ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>

      {tab === 'notices' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Publish notice</h2><span>Publish date, expiry, sender and attachment</span></div>
            <div className="form-grid">
              <Field label="Title"><input value={notice.title} onChange={(e) => setNotice({ ...notice, title: e.target.value })} /></Field>
              <Field label="Content"><input value={notice.content} onChange={(e) => setNotice({ ...notice, content: e.target.value })} /></Field>
              <Field label="Audience">
                <select value={notice.audienceScope} onChange={(e) => setNotice({ ...notice, audienceScope: e.target.value })}>
                  {SCOPES.map((scope) => <option key={scope}>{scope}</option>)}
                </select>
              </Field>
              <Field label="School ID"><input value={notice.schoolId} onChange={(e) => setNotice({ ...notice, schoolId: e.target.value })} /></Field>
              <Field label="Department ID"><input value={notice.departmentId} onChange={(e) => setNotice({ ...notice, departmentId: e.target.value })} /></Field>
              <Field label="Batch"><input value={notice.batch} onChange={(e) => setNotice({ ...notice, batch: e.target.value })} /></Field>
              <Field label="Expires on"><input type="date" value={notice.expiresAt} onChange={(e) => setNotice({ ...notice, expiresAt: e.target.value })} /></Field>
              <Field label="Sender"><input value={notice.sender} onChange={(e) => setNotice({ ...notice, sender: e.target.value })} /></Field>
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', '/api/admin/notices', {
                  ...notice,
                  expiresAt: notice.expiresAt ? new Date(notice.expiresAt).toISOString() : undefined
                }, 'Notice published')}>Publish</button></div>
            </div>
          </Card>
          <DataTable columns={[
            { key: 'title', label: 'Title' }, { key: 'audienceScope', label: 'Audience' },
            { key: 'sender', label: 'Sender' },
            { key: 'publishDate', label: 'Published', render: (r) => r.publishDate ? new Date(r.publishDate).toLocaleDateString() : '—' },
            { key: 'expiresAt', label: 'Expires', render: (r) => r.expiresAt ? new Date(r.expiresAt).toLocaleDateString() : '—' }
          ]} rows={notices.data || []} empty="No notices for this audience" />
        </>
      )}

      {tab === 'queue' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Track / forward</h2><span>Forwarded requests stay open until the responsible office decides</span></div>
            <div className="form-grid">
              <Field label="Forward to">
                <select value={forward.toOwner} onChange={(e) => setForward({ ...forward, toOwner: e.target.value })}>
                  {['Accounts', 'Exam Cell', 'Department Office', 'Faculty/HOD'].map((o) => <option key={o}>{o}</option>)}
                </select>
              </Field>
              <Field label="Note"><input value={forward.note} onChange={(e) => setForward({ ...forward, note: e.target.value })} /></Field>
            </div>
          </Card>
          <DataTable columns={[
            { key: 'referenceNo', label: 'Reference' }, { key: 'requestType', label: 'Type' },
            { key: 'currentOwner', label: 'Current owner' }, { key: 'pendingDuration', label: 'Pending' },
            { key: 'status', label: 'Status' }, { key: 'decisionBy', label: 'Decided by', render: (r) => r.decisionBy || '—' },
            {
              key: 'actions', label: 'Actions', render: (r) => (
                <div className="row-actions">
                  <button className="btn small ghost" disabled={busy || !r.open}
                    onClick={() => run('post', `/api/support/${r._id}/assign`, { owner: forward.toOwner, note: forward.note }, 'Request assigned')}>Assign</button>
                  <button className="btn small primary" disabled={busy || !r.open}
                    onClick={() => run('post', `/api/support/${r._id}/forward`, forward, 'Request forwarded — still open')}>Forward</button>
                </div>
              )
            }
          ]} rows={queue.data || []} empty="No support requests yet" />
        </>
      )}

      {tab === 'mine' && (
        <DataTable columns={[
          { key: 'referenceNo', label: 'Reference' }, { key: 'title', label: 'Request' },
          { key: 'currentOwner', label: 'With' }, { key: 'status', label: 'Status' },
          { key: 'finalResponse', label: 'Final response', render: (r) => r.finalResponse || '—' }
        ]} rows={mine.data || []} empty="You have no support requests" />
      )}
    </>
  );
}

import { useState } from 'react';
import api from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';
import { fmtDate, fileUrl } from '../../utils/format';
import '../../styles/portal.css';

const SCOPE_LABEL = {
  all: 'Everyone', school: 'School', department: 'Department', programme: 'Programme',
  batch: 'Batch', section: 'Section', subject: 'Subject'
};

export default function StudentNotices() {
  const { data, loading, error, reload } = useFetch('/api/announcements');
  const [scope, setScope] = useState('all');
  const [message, setMessage] = useState('');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const rows = (data || []).filter((n) => scope === 'all' || n.audienceScope === scope);
  const expired = (data || []).filter((n) => n.expiresAt && new Date(n.expiresAt) < new Date()).length;

  return (
    <>
      <PageHeader
        title="Notices"
        subtitle={`${rows.length} published notice${rows.length === 1 ? '' : 's'} relevant to you`}
        action={<button className="btn ghost" onClick={() => { reload(); setMessage('Notices refreshed'); }}>↻ Refresh</button>}
      />
      <Alert type="success" message={message} onClose={() => setMessage('')} />

      <div className="tabs exam-tabs">
        {['all', 'school', 'department', 'programme', 'batch', 'section', 'subject'].map((s) => (
          <button key={s} className={scope === s ? 'active' : ''} onClick={() => setScope(s)}>
            {SCOPE_LABEL[s]}
          </button>
        ))}
      </div>

      {!rows.length ? (
        <Empty message="No notices in this category" />
      ) : (
        <div className="notice-list">
          {rows.map((n) => (
            <Card key={n._id} className="notice-card">
              <div className="notice-top">
                <strong>{n.title || n.content?.slice(0, 60)}</strong>
                <span className="badge primary">{SCOPE_LABEL[n.audienceScope] || n.audienceScope}</span>
              </div>
              <p className="notice-content">{n.content}</p>
              <div className="notice-meta">
                <span>From <strong>{n.sender || 'Department office'}</strong></span>
                <span>Published {fmtDate(n.publishDate || n.date)}</span>
                {n.expiresAt && (
                  <span className={new Date(n.expiresAt) < new Date() ? 'text-danger' : ''}>
                    Expires {fmtDate(n.expiresAt)}
                  </span>
                )}
              </div>
              {!!n.attachments?.length && (
                <div className="notice-attachments">
                  <small>Attachments</small>
                  {n.attachments.map((a, i) => (
                    <a key={i} href={fileUrl(a.file)} target="_blank" rel="noreferrer" className="btn small ghost">
                      📎 {a.name || `File ${i + 1}`}
                    </a>
                  ))}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      {expired > 0 && <p className="muted-sm" style={{ marginTop: 12 }}>{expired} expired notice(s) are hidden.</p>}
    </>
  );
}

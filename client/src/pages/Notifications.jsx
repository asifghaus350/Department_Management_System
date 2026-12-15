import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import { Alert, Card, ConfirmDialog, ErrorBox, Loading, PageHeader } from '../components/UI';

const CATEGORY_LABEL = {
  general: 'Update',
  'class-reschedule': 'Class reschedule',
  'fee-verification': 'Fee verification',
  'admit-card': 'Admit card',
  result: 'Result',
  request: 'Request decision',
  notice: 'Notice'
};

export default function Notifications() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data, setData, loading, error, reload } = useFetch('/api/notifications', {
    events: ['notification.created', 'notification.read', 'notification.deleted'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const [deleting, setDeleting] = useState(null);
  const [message, setMessage] = useState('');
  const canManage = ['admin', 'hod', 'dean'].includes(user.role);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const rows = data || [];

  const markAll = async () => {
    await Promise.all(rows.filter((n) => !n.read).map((n) => api.put(`/api/notifications/${n._id}/read`)));
    setData((current) => current.map((n) => ({ ...n, read: true })));
    setMessage('All notifications marked as read');
  };

  const open = async (item) => {
    if (!item.read) {
      try {
        await api.put(`/api/notifications/${item._id}/read`);
        setData((current) => current.map((n) => (n._id === item._id ? { ...n, read: true } : n)));
      } catch { /* ignore */ }
    }
    // Open the exact record the notification points to.
    if (item.link) navigate(item.link);
  };

  const remove = async () => {
    try {
      await api.delete(`/api/notifications/${deleting._id}`);
      setDeleting(null);
      reload();
    } catch {
      setMessage('Could not delete notification');
    }
  };

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle={`${rows.filter((n) => !n.read).length} unread · click a notification to open its record`}
        action={rows.some((n) => !n.read) && <button className="btn ghost" onClick={markAll}>Mark all as read</button>}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      {rows.length ? (
        <div className="notification-list">
          {rows.map((item) => (
            <button
              key={item._id}
              className={`notification-card notification-clickable ${item.read ? '' : 'unread'}`}
              onClick={() => open(item)}
            >
              <div className="notification-top">
                <span>
                  <strong>{item.title}</strong>
                  <span className="badge primary" style={{ marginLeft: 8 }}>{CATEGORY_LABEL[item.category] || 'Update'}</span>
                </span>
                <span className={`badge ${item.read ? '' : 'primary'}`}>{item.read ? 'Read' : 'New'}</span>
              </div>
              <p>{item.message}</p>
              <div className="notification-meta">
                <small>{new Date(item.createdAt).toLocaleString()}</small>
                {item.link && <small className="sp-link">Open record →</small>}
                {canManage && (
                  <span
                    role="button"
                    tabIndex={0}
                    className="btn small danger-ghost"
                    onClick={(e) => { e.stopPropagation(); setDeleting(item); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setDeleting(item); } }}
                  >Delete</span>
                )}
              </div>
            </button>
          ))}
        </div>
      ) : <Card><p className="muted">No notifications yet.</p></Card>}
      {deleting && (
        <ConfirmDialog message="Delete this notification for everyone?" onConfirm={remove} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}

import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { homeFor } from '../utils/roleHome';
import api from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';

export default function NotificationBell() {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, setData, reload } = useFetch('/api/notifications', {
    events: ['notification.created', 'notification.read', 'notification.deleted'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const buttonRef = useRef(null);
  const popoverId = useId();
  const rows = data || [];
  const unread = rows.filter((n) => !n.read).length;
  const onNotificationsPage = location.pathname.endsWith('/notifications');

  // Close on route change, outside click and Escape.
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setOpen(false);
        if (wrapRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const toggle = () => {
    // Already on the notifications page — no need for the pop-up.
    if (onNotificationsPage) {
      setOpen(false);
      return;
    }
    setOpen((value) => !value);
  };

  const markRead = async (item) => {
    buttonRef.current?.focus();
    setOpen(false);
    // An already-read notification still opens its record; only the
    // mark-as-read call is skipped.
    if (!item.read) {
      try {
        await api.put(`/api/notifications/${item._id}/read`);
        setData((current) => current.map((n) => (n._id === item._id ? { ...n, read: true } : n)));
      } catch {
        // ignore
      }
    }
    // Open the exact record linked from the notification.
    if (item.link) navigate(item.link);
  };

  return (
    <div className="notification-wrap" ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className="icon-btn"
        onClick={toggle}
        aria-label="Notifications"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
      >
        🔔{unread > 0 && <span className="notification-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notification-popover" id={popoverId}>
          <div className="popover-head">
            <strong>Notifications</strong>
            <button className="icon-btn small" onClick={reload} aria-label="Refresh">↻</button>
          </div>
          {rows.length ? rows.slice(0, 6).map((item) => (
            <button
              key={item._id}
              className={`notification-item ${item.read ? '' : 'unread'}`}
              onClick={() => markRead(item)}
            >
              <strong>{item.title}</strong>
              <span>{item.message}</span>
              <small>{new Date(item.createdAt).toLocaleDateString()}</small>
            </button>
          )) : <p className="muted popover-empty">No notifications</p>}
          <Link to={`${homeFor(user.role)}/notifications`} className="popover-link" onClick={() => setOpen(false)}>
            View all notifications
          </Link>
        </div>
      )}
    </div>
  );
}

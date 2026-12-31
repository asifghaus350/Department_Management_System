import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { homeFor } from '../utils/roleHome';
import { useAuth } from '../context/AuthContext';
import { useAuthority } from '../context/AuthorityContext.jsx';
import { useRealtime } from '../context/RealtimeContext';
import useServices from '../api/useServices';
import NotificationBell from './NotificationBell';
import ActingBanner from './ActingBanner.jsx';
import ActingAppointments from './ActingAppointments.jsx';

const NAVIGATION = {
  admin: [
    { links: [{ to: '/admin', label: 'Dashboard', icon: '▦', end: true }] },
    { label: 'College Setup', links: [
      { to: '/admin/college-setup', label: 'College & Academic Setup', icon: '⚙' },
      { to: '/admin/courses', label: 'Courses', icon: '▤' },
      { to: '/admin/academic', label: 'Academic Setup', icon: '▤' },
      { to: '/admin/services', label: 'Services Setup', icon: '⚙' }
    ] },
    { label: 'Users & Roles', links: [
      { to: '/admin/faculty', label: 'Faculty', icon: '◈' },
      { to: '/admin/management', label: 'Management', icon: '⚑' },
      { to: '/admin/user-accounts', label: 'User Accounts & Roles', icon: '⚿' },
      { to: '/admin/service-authority', label: 'Fees / Exams Authority', icon: '⚖' },
      { to: '/admin/invitations', label: 'Invitations', icon: '✉' },
      { to: '/admin/acting-assignments', label: 'Acting Assignments', icon: '⌛' }
    ] },
    { label: 'Students & Enrolments', links: [
      { to: '/admin/students', label: 'Students', icon: '◉' },
      { to: '/admin/enrolment', label: 'Enrolment & Records', icon: '▣' },
      { to: '/admin/profile-requests', label: 'Profile Corrections', icon: 'P' },
      { to: '/admin/certificates', label: 'Certificates', icon: '▣' }
    ] },
    { label: 'Academic Operations', links: [
      { to: '/admin/academic-operations', label: 'Academic Operations', icon: '▦' },
      { to: '/admin/timetable', label: 'Timetable', icon: '▦' },
      { to: '/admin/electives', label: 'Electives', icon: '◇' },
      { to: '/admin/exams', label: 'Exams', icon: '◷' },
      { to: '/admin/results', label: 'Results', icon: '★' },
      { to: '/admin/attendance-control', label: 'Attendance Control', icon: '✓' },
      { to: '/admin/fees', label: 'Fees', icon: '₹' },
      { to: '/admin/placements', label: 'Placements', icon: '◈' },
      { to: '/admin/projects', label: 'Projects', icon: '◇' },
      { to: '/admin/library', label: 'Library', icon: '▤' },
      { to: '/admin/hostel', label: 'Hostel', icon: '⌂' },
      { to: '/admin/transport', label: 'Transport', icon: '▣' }
    ] },
    { label: 'Notices & Requests', links: [
      { to: '/admin/notices-support', label: 'Notices & Support Queue', icon: '✦' },
      { to: '/admin/announcements', label: 'Announcements', icon: '✦' },
      { to: '/admin/events', label: 'Events', icon: '▣' },
      { to: '/admin/password-requests', label: 'Support / Password Resets', icon: '⚿' }
    ] },
    { label: 'Reports & Audit', links: [
      { to: '/admin/academic-reports', label: 'Academic Reports & Workload' },
      { to: '/admin/reports', label: 'Reports', icon: '◫' },
      { to: '/admin/reports-audit', label: 'Reports & Audit History', icon: '◫' },
      { to: '/admin/audit', label: 'Audit Trail', icon: '✓' }
    ] }
  ],
  // Student portal: one login, grouped by what the student wants to do.
  // Only modules that exist are listed, so there are no dead links.
  student: [
    { links: [{ to: '/student', label: 'Dashboard', icon: '▦', end: true }] },
    { label: 'My Academics', links: [
      { to: '/student/reports', label: 'Progress Reports', icon: '▥' },
      { to: '/student/subjects', label: 'Subjects & Faculty', icon: '▤' },
      { to: '/student/timetable', label: 'Timetable', icon: '▦' },
      { to: '/student/attendance', label: 'Attendance', icon: '✓' },
      { to: '/student/materials', label: 'Study Material', icon: '▤' },
      { to: '/student/assignments', label: 'Assignments', icon: '✎' }
    ] },
    { label: 'Exams & Results', links: [
      { to: '/student/exams', label: 'Exams & Admit Card', icon: '◷' },
      { to: '/student/results', label: 'Marks & Results', icon: '★' }
    ] },
    { label: 'My Fees', links: [
      { to: '/student/fees', label: 'Fees & Receipts', icon: '₹' }
    ] },
    { label: 'Notices & Requests', links: [
      { to: '/student/notifications', label: 'Notifications', icon: '✦' },
      { to: '/student/notices', label: 'Notices', icon: '▤' },
      { to: '/student/requests', label: 'My Requests', icon: '⇄' },
      { to: '/student/service-authority', label: 'Download Help', icon: '⚖' },
      { to: '/student/notices-support', label: 'Support Requests', icon: '⇄' },
      { to: '/student/leave', label: 'Leave / OD', icon: '✉' },
      { to: '/student/events', label: 'Events', icon: '▣' },
      { to: '/student/feedback', label: 'Feedback', icon: '☆' }
    ] },
    { label: 'My Profile', links: [
      { to: '/student/profile', label: 'Profile & Settings', icon: '☺' }
    ] },
    { label: 'Student Services', links: [
      { to: '/student/library', label: 'Library', icon: '▤' },
      { to: '/student/placements', label: 'Placements', icon: '◈' },
      { to: '/student/projects', label: 'Projects', icon: '◇' },
      { to: '/student/certificates', label: 'Certificates', icon: '▣' },
      { to: '/student/hostel', label: 'Hostel', icon: '⌂' },
      { to: '/student/transport', label: 'Transport', icon: '▣' }
    ] }
  ],
  faculty: [
    { to: '/faculty/reports', label: 'Reports & Workload' },
    { to: '/faculty', label: 'Dashboard', icon: '▦', end: true },
    { to: '/faculty/subjects', label: 'My Subjects', icon: '▤' },
    { to: '/faculty/attendance', label: 'Attendance', icon: '✓' },
    { to: '/faculty/workload', label: 'My Workload', icon: '◫' },
    { to: '/faculty/assignments', label: 'Assignments', icon: '▤' },
    { to: '/faculty/marks', label: 'Marks Entry', icon: '★' },
    { to: '/faculty/timetable', label: 'Time Table', icon: '▦' },
    { to: '/faculty/leave', label: 'Leave / OD', icon: '✉' },
    { to: '/faculty/events', label: 'Events', icon: '▣' },
    { to: '/faculty/materials', label: 'Notes / Material', icon: '▤' },
    { to: '/faculty/feedback', label: 'Feedback', icon: '★' },
    { to: '/faculty/transport', label: 'Transport', icon: '▣' }
  ],
  hod: [
    { to: '/hod/academic-reports', label: 'Academic Reports & Workload' },
    { to: '/hod', label: 'Dashboard', icon: '▦', end: true },
    { to: '/hod/overview', label: 'Department Overview', icon: '◫' },
    { to: '/hod/allocations', label: 'Teaching Allocation', icon: '◈' },
    { to: '/hod/timetable', label: 'Timetable & Labs', icon: '▦' },
    { to: '/hod/electives', label: 'Electives', icon: '◇' },
    { to: '/hod/attendance', label: 'Attendance & Registers', icon: '✓' },
    { to: '/hod/marks', label: 'Marks Review', icon: '★' },
    { to: '/hod/notices', label: 'Notices', icon: '✦' },
    { to: '/hod/shared-requests', label: 'Shared Faculty Requests', icon: '⇄' },
    { to: '/hod/resource-requests', label: 'Resource Requests', icon: '⚑' },
    { to: '/hod/results', label: 'Department Results', icon: '◫' },
    { to: '/hod/certificates', label: 'Certificates', icon: '▣' },
    { to: '/hod/people', label: 'People', icon: '◉' },
    { to: '/hod/leave', label: 'Approvals', icon: '✓' },
    { to: '/hod/profile-requests', label: 'Profile Corrections', icon: 'P' },
    { to: '/hod/reports', label: 'Reports', icon: '◫' },
    { to: '/hod/announcements', label: 'Announcements', icon: '✦' },
    { to: '/hod/events', label: 'Events', icon: '▣' }
  ],
  examCell: [
    { links: [
      { to: '/exam-cell', label: 'Examination Office', icon: '◷', end: true },
      { to: '/exam-cell/results', label: 'Marks & Results', icon: '▤' },
      { to: '/exam-cell/service-authority', label: 'Docs & Result Authority', icon: '⚖' }
    ] }
  ],
  dean: [
    { to: '/dean/academic-reports', label: 'Academic Reports & Workload' },
    { to: '/dean', label: 'Dashboard', icon: '▦', end: true },
    { to: '/dean/timetable-oversight', label: 'Timetable Oversight', icon: '▦' },
    { to: '/dean/departments', label: 'Departments', icon: '▤' },
    { to: '/dean/academics', label: 'Academics', icon: '★' },
    { to: '/dean/shared-requests', label: 'Shared Faculty', icon: '⇄' },
    { to: '/dean/requests', label: 'Dept Requests', icon: '⚑' },
    { to: '/dean/bookings', label: 'Labs & Rooms', icon: '⌂' },
    { to: '/dean/results', label: 'Result Approvals', icon: '✓' },
    { to: '/dean/notices', label: 'Notices', icon: '✦' },
    { to: '/dean/reports', label: 'Reports & Audit', icon: '◫' },
    { to: '/dean/leave', label: 'Approvals', icon: '✓' },
    { to: '/dean/profile-requests', label: 'Profile Corrections', icon: 'P' },
    { to: '/dean/announcements', label: 'Announcements', icon: '✦' },
    { to: '/dean/events', icon: '▣', label: 'Events' }
  ]
};

const TITLES = {
  admin: 'Admin Panel', student: 'Student Panel', faculty: 'Faculty Panel',
  hod: 'Head of Department', dean: 'Dean’s Office', examCell: 'Exam Cell'
};

const ROLE_BASE = {
  admin: '/admin', student: '/student', faculty: '/faculty',
  hod: '/hod', dean: '/dean', examCell: '/exam-cell'
};

export default function Layout({ role }) {
  const { user, logout } = useAuth();
  const { validRoles, actingBanner, permissions, switchRole } = useAuthority();
  const { token, status, lastSyncAt, error: syncError, resync } = useRealtime();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('dms_theme') === 'dark');
  const menuButton = useRef(null);
  const closeButton = useRef(null);
  const nav = NAVIGATION[role] || [];
  const { services } = useServices();
  // Map service nav paths to the service flag that controls them.
  const SERVICE_PATHS = {
    '/student/library': 'library',
    '/student/placements': 'placements',
    '/student/projects': 'projects',
    '/student/certificates': 'certificates',
    '/student/hostel': 'hostel',
    '/student/transport': 'transport'
  };
  const groups = (nav[0]?.links ? nav : [{ links: nav }])
    .map((group) => ({
      ...group,
      links: (group.links || []).filter((item) => {
        const key = SERVICE_PATHS[item.to];
        return !key || services[key] !== false;
      })
    }))
    .filter((group) => group.links.length > 0);

  useEffect(() => {
    document.body.classList.toggle('dark-theme', dark);
    localStorage.setItem('dms_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia('(min-width: 901px)');
    const closeOnDesktop = (event) => {
      if (event.matches) setOpen(false);
    };

    closeButton.current?.focus();
    desktop.addEventListener('change', closeOnDesktop);
    return () => {
      desktop.removeEventListener('change', closeOnDesktop);
      menuButton.current?.focus();
    };
  }, [open]);

  const closeMenu = () => setOpen(false);
  const syncLabel = {
    connected: 'Live sync',
    connecting: 'Connecting…',
    reconnecting: 'Reconnecting…',
    offline: 'Offline',
    expired: 'Session expired',
    idle: 'Sync paused'
  }[status] || 'Sync paused';
  const syncTitle = [
    status === 'connected' ? 'Real-time updates are active.' : 'Real-time updates are not connected; cached data stays visible and will refresh when the connection returns.',
    lastSyncAt ? `Last update: ${new Date(lastSyncAt).toLocaleTimeString()}` : '',
    syncError || '',
    'Click to revalidate now.'
  ].filter(Boolean).join(' ');

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className={`app-shell ${open ? 'sidebar-open' : ''}`}>
      <aside
        className="sidebar"
        id="portal-sidebar"
        role={open ? 'dialog' : undefined}
        aria-modal={open ? true : undefined}
        aria-label={open ? `${TITLES[role]} menu` : undefined}
        onKeyDown={(event) => {
          if (open && event.key === 'Escape') closeMenu();
        }}
      >
        <div className="brand">
          <div className="brand-mark">D</div>
          <div>
            <strong>DMS</strong>
            <small>Department Management</small>
          </div>
          {open && <button ref={closeButton} type="button" className="icon-btn sidebar-close" onClick={closeMenu} aria-label="Close menu">×</button>}
        </div>
        <p className="nav-caption">{TITLES[role]}</p>
        <nav aria-label={`${TITLES[role]} navigation`}>
          {groups.map(({ label, links }) => (
            <div className="nav-group" key={label || 'main'} role={label ? 'group' : undefined} aria-label={label}>
              {label && <p className="nav-group-label" aria-hidden="true">{label}</p>}
              {links.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                  onClick={closeMenu}
                >
                  <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                  {item.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          {role !== 'student' && role !== 'examCell' && (
            <NavLink to={`${ROLE_BASE[role] || `/${role}`}/profile`} className="nav-link" onClick={() => setOpen(false)}>
              <span className="nav-icon">☺</span>My Profile
            </NavLink>
          )}
          <NavLink to="/change-password" className="nav-link" onClick={() => setOpen(false)}>
            <span className="nav-icon">⚿</span>Change Password
          </NavLink>
          <button className="nav-link logout" onClick={handleLogout}>
            <span className="nav-icon">↪</span>Logout
          </button>
        </div>
      </aside>

      <div className="main-area" inert={open ? '' : undefined}>
        <header className="topbar">
          <button
            ref={menuButton}
            type="button"
            className="icon-btn menu-btn"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            aria-expanded={open}
            aria-controls="portal-sidebar"
          >
            ☰
          </button>
          <div className="topbar-right">
            {(validRoles.length > 1 || (Array.isArray(user?.roles) && user.roles.length > 1)) && (
              <label className="role-switch" title="Active role for this login">
                <span>Acting as</span>
                <select
                  value={user.activeRole || user.role}
                  onChange={async (event) => {
                    try {
                      const next = await switchRole(event.target.value);
                      if (next?.role) navigate(homeFor(next.role));
                    } catch { /* server already denied the expired role */ }
                  }}
                >
                  {(validRoles.length ? validRoles : user.roles).map((entry, index) => (
                    <option key={`${entry.role}-${index}`} value={entry.role}>
                      {entry.role}{entry.scopeId ? ` · ${entry.scopeId}` : ''}{entry.isActing ? ' (Acting)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {token && (
              <button
                type="button"
                className={`sync-status ${status}`}
                onClick={resync}
                title={syncTitle}
                aria-label={`${syncLabel}. ${syncTitle}`}
              >
                <span className="sync-dot" aria-hidden="true" />
                <span className="sync-label">{syncLabel}</span>
              </button>
            )}
            <NotificationBell />
            <button className="icon-btn" onClick={() => setDark((value) => !value)} aria-label="Toggle theme">
              {dark ? '☀' : '☾'}
            </button>
            <NavLink to={role === 'examCell' ? '/exam-cell' : `${ROLE_BASE[role] || `/${role}`}/profile`} className="user-chip">
              <span className="avatar">{(user?.name || '?').charAt(0).toUpperCase()}</span>
              <span className="user-text">
                <strong>{user?.name}</strong>
                <small>{user?.role}</small>
              </span>
            </NavLink>
          </div>
        </header>
        <main className="content">
          {(role === 'hod' || role === 'dean') && (
            <ActingBanner banner={actingBanner} permissions={permissions} />
          )}
          {['faculty', 'hod', 'dean', 'examCell'].includes(role) && <ActingAppointments />}
          <Outlet />
        </main>
      </div>
      {open && <div className="sidebar-overlay" onClick={closeMenu} aria-hidden="true" />}
    </div>
  );
}

import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { homeFor } from '../utils/roleHome';

export default function ProtectedRoute({ roles, children }) {
  const { user } = useAuth();
  const location = useLocation();
  // Remember the page that was asked for, so signing in returns to it.
  if (!user) {
    const from = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }
  // Step 04.5 — honor the active role selected from live server-side roles.
  const active = user.activeRole || user.role;
  if (roles && !roles.includes(active)) {
    const fallback = (user.roles || []).map((r) => r.role).find((r) => roles.includes(r)) || active;
    return <Navigate to={homeFor(fallback)} replace />;
  }
  return children;
}

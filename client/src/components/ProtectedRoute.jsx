import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function ProtectedRoute({ roles, children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  // Step 04.5 — honor the active role selected from live server-side roles.
  const active = user.activeRole || user.role;
  if (roles && !roles.includes(active)) {
    const fallback = (user.roles || []).map((r) => r.role).find((r) => roles.includes(r)) || active;
    return <Navigate to={`/${fallback}`} replace />;
  }
  return children;
}

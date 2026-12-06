import { useAuth } from '../context/AuthContext';
import useFetch from './useFetch';

// Services enabled for the college. Students never see a link to a disabled
// service. All services are considered enabled for staff.
const STAFF = ['admin', 'hod', 'dean', 'faculty', 'examCell'];
const ALL = {
  library: true, placements: true, projects: true,
  certificates: true, hostel: true, transport: true
};

export default function useServices() {
  const { user } = useAuth();
  const { data, loading } = useFetch('/api/services', Boolean(user) && !STAFF.includes(user.role));
  if (!user || STAFF.includes(user.role)) return { services: ALL, loading: false };
  return { services: { ...ALL, ...(data || {}) }, loading };
}

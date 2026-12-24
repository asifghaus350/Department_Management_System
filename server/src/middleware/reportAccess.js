import { requireHodPermission } from './hodAccess.js';
import { requireDeanPermission } from './deanAccess.js';

/**
 * Step 04.7 - apply the live HOD/Dean delegated permission check only when the
 * active role is HOD or Dean. Admin, faculty and student reporting scope is
 * enforced by the reporting service itself (including acting/delegated roles).
 */
export function requireReportAccess(action = 'view') {
  return (req, res, next) => {
    const role = req.actingRole || req.user?.activeRole || req.user?.role;
    if (role === 'hod') return requireHodPermission(action === 'export' ? 'export' : 'view')(req, res, next);
    if (role === 'dean') return requireDeanPermission(action === 'export' ? 'export' : 'view')(req, res, next);
    return next();
  };
}

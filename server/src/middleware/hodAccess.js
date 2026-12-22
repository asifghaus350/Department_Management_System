import HodPermission from '../models/HodPermission.js';
import { resolveEffectiveAuthority, ACADEMIC_PERMISSIONS as P } from '../services/effectiveAuthority.js';

// Configurable authority: view / assign / approve / publish / export.
// University final results, payroll, fee refunds and role management are
// always denied to HOD unless a separate college authority enables them,
// and this middleware never grants those by default.
const RESTRICTED = ['finalResult', 'payroll', 'feeRefund', 'roleManagement'];

const LEGACY_TO_GRANULAR = {
  view: [P.TIMETABLE_VIEW, P.ALLOCATION_VIEW, P.CHANGE_VIEW],
  assign: [P.TIMETABLE_CREATE_DRAFT, P.TIMETABLE_EDIT_DRAFT, P.ALLOCATION_CREATE, P.ALLOCATION_MODIFY],
  approve: [P.TIMETABLE_APPROVE, P.TIMETABLE_REVIEW, P.ALLOCATION_APPROVE, P.CHANGE_REVIEW],
  publish: [P.TIMETABLE_PUBLISH],
  export: [P.MONITORING_VIEW_AUDIT_HISTORY, P.MONITORING_VIEW_CONFLICT_REPORTS]
};

export function requireHodPermission(...actions) {
  return async (req, res, next) => {
    const acting = req.actingRole || req.user?.role;
    if (acting !== 'hod' && req.user?.role !== 'hod') {
      return res.status(403).json({ message: 'HOD access required' });
    }
    // Step 04.5 — resolve live acting/permanent authority from trusted records.
    // A stale JWT or expired/revoked/unaccepted acting grant cannot pass here.
    let resolved;
    try {
      resolved = await resolveEffectiveAuthority(req, { role: 'hod' });
    } catch (error) {
      return res.status(500).json({ message: 'Could not verify HOD authority' });
    }
    if (!resolved.ok) {
      return res.status(resolved.status || 403).json({
        message: resolved.message, code: resolved.code || 'AUTHORITY_DENIED'
      });
    }
    if (!resolved.authority.permissions.length) {
      return res.status(403).json({ message: 'No delegated HOD permissions are active' });
    }
    req.authority = resolved.authority;
    req.actingRole = 'hod';

    const doc = await HodPermission.findOne({ departmentId: resolved.authority.departmentId }).lean();
    const settings = doc || {};
    req.hodPermissions = settings;

    for (const action of actions) {
      if (RESTRICTED.includes(action)) {
        return res.status(403).json({ message: `${action} is under separate college authority` });
      }
      const delegatedGrant = LEGACY_TO_GRANULAR[action]
        ?.some((p) => resolved.authority.permissions.includes(p));
      if (settings[action] === false && !delegatedGrant) {
        return res.status(403).json({ message: `You do not have ${action} permission` });
      }
      // Acting authority is strictly limited to its delegated permission set.
      if (resolved.authority.isActing && LEGACY_TO_GRANULAR[action]) {
        if (action === 'publish' && !resolved.authority.permissions.includes(P.TIMETABLE_PUBLISH)) {
          return res.status(403).json({ message: 'You do not have timetable.publish permission' });
        }
        if (action !== 'publish' && !delegatedGrant) {
          return res.status(403).json({ message: `You do not have ${action} permission` });
        }
      }
    }
    next();
  };
}

export const inDepartment = (value, departmentId) =>
  Boolean(departmentId) && String(value || '') === String(departmentId);

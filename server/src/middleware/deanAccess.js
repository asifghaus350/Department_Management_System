import DeanPermission from '../models/DeanPermission.js';
import { resolveEffectiveAuthority, ACADEMIC_PERMISSIONS as P } from '../services/effectiveAuthority.js';

const RESTRICTED = ['finalResult'];

const LEGACY_TO_GRANULAR = {
  view: [P.TIMETABLE_VIEW, P.MONITORING_VIEW_DEPARTMENTAL_REPORTS],
  review: [P.ESCALATION_REVIEW, P.MONITORING_VIEW_AUDIT_HISTORY],
  approve: [P.ESCALATION_DECIDE],
  publish: [],
  export: [P.MONITORING_VIEW_AUDIT_HISTORY, P.MONITORING_VIEW_CONFLICT_REPORTS]
};

export function requireDeanPermission(...actions) {
  return async (req, res, next) => {
    const acting = req.actingRole || req.user?.role;
    if (acting !== 'dean' && req.user?.role !== 'dean') {
      return res.status(403).json({ message: 'Dean access required' });
    }
    let resolved;
    try {
      resolved = await resolveEffectiveAuthority(req, { role: 'dean' });
    } catch {
      return res.status(500).json({ message: 'Could not verify Dean authority' });
    }
    if (!resolved.ok) {
      return res.status(resolved.status || 403).json({
        message: resolved.message, code: resolved.code || 'AUTHORITY_DENIED'
      });
    }
    req.authority = resolved.authority;
    req.actingRole = 'dean';

    const doc = await DeanPermission.findOne({ schoolId: resolved.authority.schoolId }).lean();
    const settings = doc || {};
    req.deanPermissions = settings;

    for (const action of actions) {
      if (RESTRICTED.includes(action)) {
        return res.status(403).json({ message: `${action} is under separate college authority` });
      }
      const delegatedGrant = LEGACY_TO_GRANULAR[action]
        ?.some((p) => resolved.authority.permissions.includes(p));
      if (settings[action] === false && !delegatedGrant) {
        return res.status(403).json({ message: `You do not have ${action} permission` });
      }
      // Acting Dean never receives automatic escalation decision authority.
      if (resolved.authority.isActing && action === 'approve'
          && !resolved.authority.permissions.includes(P.ESCALATION_DECIDE)) {
        return res.status(403).json({ message: 'You do not have escalation.decide permission' });
      }
      if (resolved.authority.isActing && LEGACY_TO_GRANULAR[action]?.length && !delegatedGrant) {
        return res.status(403).json({ message: `You do not have ${action} permission` });
      }
    }
    next();
  };
}

export function inSchool(value, schoolId) {
  return Boolean(schoolId) && String(value || '') === String(schoolId);
}

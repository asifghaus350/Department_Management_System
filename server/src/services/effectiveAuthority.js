import ActingAssignment from '../models/ActingAssignment.js';
import RoleAssignment from '../models/RoleAssignment.js';
import HodPermission from '../models/HodPermission.js';
import DeanPermission from '../models/DeanPermission.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Faculty from '../models/Faculty.js';
import { ACCOUNT_MODELS } from '../middleware/auth.js';
import { collegeOwns, resolveCollegeId } from '../middleware/collegeScope.js';

/**
 * Step 04.5 — CENTRALIZED EFFECTIVE ACADEMIC AUTHORITY
 *
 * Single server-side resolver for Acting HOD, Acting Dean and permanent
 * academic authority. Every protected timetable / allocation / change /
 * escalation operation resolves authority from trusted DB records on each
 * request. Client-supplied role, collegeId, departmentId, permission arrays
 * and acting assignment ownership are never trusted; previously issued JWT
 * claims are only a starting hint revalidated against live records.
 */

export const ACADEMIC_PERMISSIONS = Object.freeze({
  // Timetable
  TIMETABLE_VIEW: 'timetable.view',
  TIMETABLE_VIEW_DRAFTS: 'timetable.viewDrafts',
  TIMETABLE_CREATE_DRAFT: 'timetable.createDraft',
  TIMETABLE_EDIT_DRAFT: 'timetable.editDraft',
  TIMETABLE_REVIEW: 'timetable.review',
  TIMETABLE_APPROVE: 'timetable.approve',
  TIMETABLE_REJECT: 'timetable.reject',
  TIMETABLE_RETURN: 'timetable.returnCorrection',
  TIMETABLE_PUBLISH: 'timetable.publish',
  TIMETABLE_VIEW_HISTORY: 'timetable.viewHistory',

  // Teaching allocation
  ALLOCATION_VIEW: 'allocation.view',
  ALLOCATION_CREATE: 'allocation.create',
  ALLOCATION_MODIFY: 'allocation.modify',
  ALLOCATION_APPROVE: 'allocation.approve',
  ALLOCATION_TRANSFER: 'allocation.transfer',
  ALLOCATION_REVOKE: 'allocation.revoke',
  ALLOCATION_VIEW_WORKLOAD: 'allocation.viewWorkload',

  // Timetable changes
  CHANGE_VIEW: 'change.view',
  CHANGE_REVIEW: 'change.review',
  CHANGE_APPROVE_CANCELLATION: 'change.approveCancellation',
  CHANGE_APPROVE_RESCHEDULING: 'change.approveRescheduling',
  CHANGE_APPROVE_ROOM_CHANGE: 'change.approveRoomChange',
  CHANGE_ASSIGN_SUBSTITUTE: 'change.assignSubstitute',
  CHANGE_REASSIGN_SUBSTITUTE: 'change.reassignSubstitute',
  CHANGE_APPROVE_MAKEUP: 'change.approveMakeup',
  CHANGE_REJECT: 'change.reject',
  CHANGE_REVERSE: 'change.reverse',

  // Monitoring
  MONITORING_VIEW_DEPARTMENTAL_REPORTS: 'monitoring.viewDepartmentalReports',
  MONITORING_VIEW_FACULTY_WORKLOAD: 'monitoring.viewFacultyWorkload',
  MONITORING_VIEW_CANCELLATION_REPORTS: 'monitoring.viewCancellationReports',
  MONITORING_VIEW_SUBSTITUTION_REPORTS: 'monitoring.viewSubstitutionReports',
  MONITORING_VIEW_CONFLICT_REPORTS: 'monitoring.viewConflictReports',
  MONITORING_VIEW_AUDIT_HISTORY: 'monitoring.viewAuthorizedAuditHistory',

  // Escalation
  ESCALATION_CREATE: 'escalation.create',
  ESCALATION_REVIEW: 'escalation.review',
  ESCALATION_DECIDE: 'escalation.decide',
  ESCALATION_RETURN: 'escalation.return'
});

const P = ACADEMIC_PERMISSIONS;

export const PERMISSION_GROUPS = Object.freeze({
  TIMETABLE: [
    P.TIMETABLE_VIEW, P.TIMETABLE_VIEW_DRAFTS, P.TIMETABLE_CREATE_DRAFT, P.TIMETABLE_EDIT_DRAFT,
    P.TIMETABLE_REVIEW, P.TIMETABLE_APPROVE, P.TIMETABLE_REJECT, P.TIMETABLE_RETURN,
    P.TIMETABLE_PUBLISH, P.TIMETABLE_VIEW_HISTORY
  ],
  ALLOCATION: [
    P.ALLOCATION_VIEW, P.ALLOCATION_CREATE, P.ALLOCATION_MODIFY, P.ALLOCATION_APPROVE,
    P.ALLOCATION_TRANSFER, P.ALLOCATION_REVOKE, P.ALLOCATION_VIEW_WORKLOAD
  ],
  CHANGE: [
    P.CHANGE_VIEW, P.CHANGE_REVIEW, P.CHANGE_APPROVE_CANCELLATION,
    P.CHANGE_APPROVE_RESCHEDULING, P.CHANGE_APPROVE_ROOM_CHANGE,
    P.CHANGE_ASSIGN_SUBSTITUTE, P.CHANGE_REASSIGN_SUBSTITUTE,
    P.CHANGE_APPROVE_MAKEUP, P.CHANGE_REJECT, P.CHANGE_REVERSE
  ],
  MONITORING: [
    P.MONITORING_VIEW_DEPARTMENTAL_REPORTS, P.MONITORING_VIEW_FACULTY_WORKLOAD,
    P.MONITORING_VIEW_CANCELLATION_REPORTS, P.MONITORING_VIEW_SUBSTITUTION_REPORTS,
    P.MONITORING_VIEW_CONFLICT_REPORTS, P.MONITORING_VIEW_AUDIT_HISTORY
  ],
  ESCALATION: [P.ESCALATION_CREATE, P.ESCALATION_REVIEW, P.ESCALATION_DECIDE, P.ESCALATION_RETURN]
});

export const ALL_ACADEMIC_PERMISSIONS = Object.freeze(
  Object.values(P)
);

// Baseline HOD permissions strictly separated by legacy flags.
// view  → read only (never edit/approve/publish)
// assign → draft/creation/transfer/revocation, never approval or publication
// approve → review/approval/rejection/decision, never publication
// publish → publication only
// export → reports/conflicts/audit read only
const HOD_VIEW = [
  P.TIMETABLE_VIEW, P.TIMETABLE_VIEW_DRAFTS, P.TIMETABLE_VIEW_HISTORY,
  P.ALLOCATION_VIEW, P.ALLOCATION_VIEW_WORKLOAD, P.CHANGE_VIEW,
  P.MONITORING_VIEW_DEPARTMENTAL_REPORTS, P.MONITORING_VIEW_FACULTY_WORKLOAD,
  P.MONITORING_VIEW_CANCELLATION_REPORTS, P.MONITORING_VIEW_SUBSTITUTION_REPORTS
];
const HOD_ASSIGN = [
  P.TIMETABLE_CREATE_DRAFT, P.TIMETABLE_EDIT_DRAFT, P.TIMETABLE_RETURN,
  P.ALLOCATION_CREATE, P.ALLOCATION_MODIFY, P.ALLOCATION_TRANSFER, P.ALLOCATION_REVOKE,
  P.ESCALATION_CREATE
];
const HOD_APPROVE = [
  P.TIMETABLE_REVIEW, P.TIMETABLE_APPROVE, P.TIMETABLE_REJECT,
  P.ALLOCATION_APPROVE, P.CHANGE_REVIEW,
  P.CHANGE_APPROVE_CANCELLATION, P.CHANGE_APPROVE_RESCHEDULING,
  P.CHANGE_APPROVE_ROOM_CHANGE, P.CHANGE_ASSIGN_SUBSTITUTE,
  P.CHANGE_REASSIGN_SUBSTITUTE, P.CHANGE_APPROVE_MAKEUP, P.CHANGE_REJECT,
  P.CHANGE_REVERSE, P.ESCALATION_REVIEW, P.ESCALATION_DECIDE, P.ESCALATION_RETURN
];
const HOD_PUBLISH = [P.TIMETABLE_PUBLISH];
const HOD_EXPORT = [P.MONITORING_VIEW_CONFLICT_REPORTS, P.MONITORING_VIEW_AUDIT_HISTORY];

const DEAN_OVERSIGHT = [
  P.TIMETABLE_VIEW, P.TIMETABLE_VIEW_HISTORY, P.ALLOCATION_VIEW,
  P.ALLOCATION_VIEW_WORKLOAD, P.CHANGE_VIEW,
  P.MONITORING_VIEW_DEPARTMENTAL_REPORTS, P.MONITORING_VIEW_FACULTY_WORKLOAD,
  P.MONITORING_VIEW_CANCELLATION_REPORTS, P.MONITORING_VIEW_SUBSTITUTION_REPORTS,
  P.MONITORING_VIEW_CONFLICT_REPORTS, P.MONITORING_VIEW_AUDIT_HISTORY,
  P.ESCALATION_CREATE, P.ESCALATION_REVIEW
];

// Acting Dean is strictly academic oversight + explicitly delegated escalation
// review/decision. Institution-wide admin, permanent appointment management,
// account management, finance, result publication and confidential employee
// data are never delegated to an Acting Dean.
export const ACTING_DEAN_DENIED = Object.freeze([
  ...PERMISSION_GROUPS.TIMETABLE.filter((p) => ![P.TIMETABLE_VIEW, P.TIMETABLE_VIEW_HISTORY].includes(p)),
  ...PERMISSION_GROUPS.ALLOCATION.filter((p) => ![P.ALLOCATION_VIEW, P.ALLOCATION_VIEW_WORKLOAD].includes(p)),
  ...PERMISSION_GROUPS.CHANGE.filter((p) => p !== P.CHANGE_VIEW)
]);

const grant = (set, ...keys) => keys.forEach((k) => set.add(k));
const granularGrants = (settings) => Array.isArray(settings?.granularPermissions)
  ? settings.granularPermissions.filter((p) => ALL_ACADEMIC_PERMISSIONS.includes(p))
  : [];
const granularDenials = (settings) => Array.isArray(settings?.granularDenials)
  ? settings.granularDenials.filter((p) => ALL_ACADEMIC_PERMISSIONS.includes(p))
  : [];

export function basePermissionsFor(role, settings = {}, { acting = false } = {}) {
  const out = new Set();
  const extraGrants = granularGrants(settings);
  const denials = granularDenials(settings);
  if (role === 'hod') {
    if (settings.view !== false) grant(out, ...HOD_VIEW);
    if (settings.assign !== false) grant(out, ...HOD_ASSIGN);
    if (settings.approve !== false) grant(out, ...HOD_APPROVE);
    if (acting ? settings.publish === true : settings.publish !== false) grant(out, ...HOD_PUBLISH);
    if (settings.export !== false) grant(out, ...HOD_EXPORT);
    grant(out, ...extraGrants);
  } else if (role === 'dean') {
    if (settings.view !== false) grant(out, ...DEAN_OVERSIGHT);
    // Dean decisions on escalations require EXPLICIT authorization.
    grant(out, ...extraGrants);
    if (settings.export !== false) out.add(P.MONITORING_VIEW_AUDIT_HISTORY);
  } else if (role === 'examCell' && acting) {
    grant(out, P.TIMETABLE_VIEW, P.TIMETABLE_VIEW_HISTORY, P.MONITORING_VIEW_CONFLICT_REPORTS);
  }
  denials.forEach((key) => out.delete(key));
  if (acting && role === 'dean') {
    ACTING_DEAN_DENIED.forEach((key) => out.delete(key));
    out.add(P.ESCALATION_REVIEW);
  }
  return out;
}

function fail(status, message, code = 'AUTHORITY_DENIED') {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

const authorizedAccount = async (identifier, collegeId) => {
  for (const [role, Model] of Object.entries(ACCOUNT_MODELS)) {
    if (role === 'student' || role === 'admin') continue;
    const key = role === 'faculty' ? 'facultyId' : role === 'hod' ? 'hodId' : role === 'dean' ? 'deanId' : 'examCellId';
    const account = await Model.findOne({ [key]: identifier, collegeId }).lean();
    if (account) return { role, account };
  }
  return null;
};

/**
 * Resolve the complete effective authority for the current request.
 * Returns { ok: true, authority } or { ok: false, status, message, code }.
 */
export async function resolveEffectiveAuthority(req, options = {}) {
  const user = req.user;
  if (!user) return { ok: false, status: 401, message: 'Authentication required', code: 'UNAUTHENTICATED' };

  const collegeId = resolveCollegeId(user.collegeId || req.collegeId);
  const activeRole = String(options.role || req.actingRole || user.activeRole || user.role || '');
  const roles = Array.isArray(user.roles) && user.roles.length ? user.roles : [{ role: user.role }];
  const actualRole = String(user.loginRole || roles[0]?.role || user.role || '');
  const identifier = String(user.identifier || '');
  const now = new Date();

  // Permanent role is the employee's own account role, independent of acting grants.
  const primary = await authorizedAccount(identifier, collegeId);
  const permanentRole = primary?.role || (['faculty', 'hod', 'dean', 'examCell'].includes(actualRole) ? actualRole : '');
  const employeeId = primary?.account?._id || user.id || null;

  // If the account itself is suspended / inactive, no authority of any kind.
  if (primary && (primary.account.accountStatus !== 'Active' || primary.account.active === false)) {
    return {
      ok: false, status: 403,
      message: 'This account has been deactivated or suspended',
      code: 'ACCOUNT_SUSPENDED'
    };
  }

  const authority = {
    userId: user.id || (employeeId ? String(employeeId) : ''),
    identifier,
    employeeId: employeeId ? String(employeeId) : '',
    permanentRole,
    selectedActiveRole: activeRole,
    effectiveAcademicRole: '',
    collegeId,
    departmentId: String(primary?.account?.departmentId || user.departmentId || ''),
    schoolId: String(primary?.account?.schoolId || user.schoolId || ''),
    actingAssignmentId: '',
    actingAssignmentRef: '',
    linkedRoleAssignmentId: '',
    delegatedPermissions: [],
    permissions: [],
    effectiveStart: null,
    effectiveEnd: null,
    acceptanceStatus: '',
    revocationStatus: '',
    isActing: false,
    isPermanentAcademicAuthority: false,
    scopeType: 'self',
    scopeId: ''
  };

  // Only academic roles are governed by the centralized academic authority.
  if (!['hod', 'dean', 'examCell'].includes(activeRole)) {
    return { ok: true, authority };
  }

  // Find the role assignment for this active role without leaking permissions
  // from any other linked assignment (match identifier + college + role + ref).
  const candidateAssignments = await RoleAssignment.find({
    identifier,
    role: activeRole,
    collegeId: resolveCollegeId(collegeId)
  }).sort({ startDate: -1 }).lean();

  const liveAssignment = candidateAssignments.find((row) =>
    row.status === 'Active'
    && (!row.startDate || new Date(row.startDate).getTime() <= now.getTime())
    && (!row.endDate || new Date(row.endDate).getTime() > now.getTime())
  );

  const acting = await ActingAssignment.findOne({
    identifier,
    role: activeRole,
    collegeId: resolveCollegeId(collegeId),
    ...(liveAssignment?.appointmentRef ? { reference: liveAssignment.appointmentRef } : {})
  }).sort({ from: -1 }).lean();

  // Determine whether this role comes from an acting appointment.
  const isActing = Boolean(acting && (
    acting.reference === liveAssignment?.appointmentRef
    || acting.status === 'Active'
    || ['Pending Approval', 'Approved', 'Scheduled', 'Active', 'Accepted', 'Revoked', 'Expired', 'Declined', 'Rejected'].includes(acting.status)
  )) && !(permanentRole === activeRole && !acting);

  // Validate acting appointments strictly.
  if (acting && (isActing || acting.reference === liveAssignment?.appointmentRef)) {
    authority.actingAssignmentId = String(acting._id);
    authority.actingAssignmentRef = String(acting.reference || '');
    authority.linkedRoleAssignmentId = liveAssignment ? String(liveAssignment._id) : '';
    authority.effectiveStart = acting.from || liveAssignment?.startDate || null;
    authority.effectiveEnd = acting.until || liveAssignment?.endDate || null;
    authority.acceptanceStatus = acting.acceptedAt ? 'Accepted' : String(acting.status || '');
    authority.revocationStatus = acting.revokedAt || acting.status === 'Revoked'
      ? 'Revoked' : acting.status === 'Expired' ? 'Expired' : '';
    authority.isActing = true;

    const blockedStatuses = ['Pending Approval', 'Approved', 'Scheduled', 'Accepted',
      'Rejected', 'Declined', 'Cancelled', 'Revoked', 'Expired'];
    if (blockedStatuses.includes(acting.status) || acting.status !== 'Active') {
      return { ok: false, status: 403, code: 'ACTING_AUTHORITY_INACTIVE',
        message: `Acting ${activeRole} appointment is not active (${acting.status})`, authority };
    }
    if (!acting.acceptedAt || !acting.acceptedBy) {
      return { ok: false, status: 403, code: 'ACTING_NOT_ACCEPTED',
        message: 'Acting appointment has not been accepted', authority };
    }
    if (acting.suspended) {
      return { ok: false, status: 403, code: 'ACTING_SUSPENDED',
        message: 'Acting appointment is suspended', authority };
    }
    if (acting.from && new Date(acting.from).getTime() > now.getTime()) {
      return { ok: false, status: 403, code: 'ACTING_NOT_STARTED',
        message: 'Acting appointment has not started yet', authority };
    }
    if (!acting.until || new Date(acting.until).getTime() <= now.getTime()) {
      return { ok: false, status: 403, code: 'ACTING_EXPIRED',
        message: 'Acting appointment has expired', authority };
    }
    if (!liveAssignment) {
      return { ok: false, status: 403, code: 'LINKED_ROLE_INACTIVE',
        message: 'Linked role assignment is not active', authority };
    }
    if (liveAssignment.appointmentRef && liveAssignment.appointmentRef !== acting.reference) {
      return { ok: false, status: 403, code: 'ROLE_ASSIGNMENT_MISMATCH',
        message: 'Role assignment does not match the acting appointment', authority };
    }
    if (liveAssignment.scopeId && activeRole === 'hod'
        && acting.departmentId && liveAssignment.scopeId !== acting.departmentId) {
      return { ok: false, status: 403, code: 'SCOPE_MISMATCH',
        message: 'Department scope does not match the acting appointment', authority };
    }
    if (liveAssignment.scopeId && activeRole === 'dean'
        && acting.schoolId && liveAssignment.scopeId !== acting.schoolId) {
      return { ok: false, status: 403, code: 'SCOPE_MISMATCH',
        message: 'School scope does not match the acting appointment', authority };
    }
    if (!collegeOwns(collegeId, acting.collegeId)) {
      return { ok: false, status: 403, code: 'COLLEGE_MISMATCH',
        message: 'Acting appointment belongs to another college', authority };
    }
    const targetScope = activeRole === 'hod' ? acting.departmentId : acting.schoolId;
    if (!targetScope) {
      return { ok: false, status: 403, code: 'INVALID_SCOPE',
        message: 'Acting appointment has no valid department or school scope', authority };
    }
    authority.departmentId = activeRole === 'hod' ? acting.departmentId : authority.departmentId;
    authority.schoolId = activeRole === 'dean' ? acting.schoolId : authority.schoolId;
    authority.scopeType = activeRole === 'hod' ? 'department' : 'school';
    authority.scopeId = targetScope;
    authority.effectiveAcademicRole = activeRole;

    const settings = activeRole === 'hod'
      ? await HodPermission.findOne({ departmentId: acting.departmentId }).lean()
      : await DeanPermission.findOne({ schoolId: acting.schoolId }).lean();
    // Role-level ceiling ignores department defaults so an explicit acting
    // delegation may grant publication even when the department's default
    // publish flag is false — but never beyond what the role may delegate.
    // Acting Dean escalation decisions remain explicit-only: they are in the
    // ceiling so an explicit delegation is honoured, never auto-granted.
    const ceiling = basePermissionsFor(activeRole, { publish: true }, { acting: true });
    if (activeRole === 'dean') {
      ceiling.add(P.ESCALATION_DECIDE);
      ceiling.add(P.ESCALATION_RETURN);
    }
    const departmentBaseline = basePermissionsFor(activeRole, settings || {}, { acting: true });

    // Delegated permissions are an explicit allow-list. Missing/undefined means
    // inherit the department baseline; an explicit array (including []) grants
    // only its intersection with the role ceiling (never unrestricted access).
    const delegated = acting.delegatedPermissions ?? liveAssignment.delegatedPermissions;
    if (Array.isArray(delegated)) {
      const allowed = new Set(delegated.filter((p) => ceiling.has(p)));
      authority.delegatedPermissions = [...allowed];
      authority.permissions = [...allowed];
    } else {
      authority.delegatedPermissions = [...departmentBaseline];
      authority.permissions = [...departmentBaseline];
    }
    if (activeRole === 'dean') {
      authority.permissions = authority.permissions.filter((p) => !ACTING_DEAN_DENIED.includes(p));
      authority.delegatedPermissions = authority.delegatedPermissions
        .filter((p) => !ACTING_DEAN_DENIED.includes(p));
    }
    return { ok: true, authority };
  }

  // Permanent academic authority (Faculties have no academic authority here).
  if (permanentRole !== activeRole && !(activeRole === 'hod' && roles.some((r) => r.role === 'hod'))) {
    return { ok: false, status: 403, code: 'NO_ACADEMIC_AUTHORITY',
      message: `You do not hold active ${activeRole} authority`, authority };
  }
  if (candidateAssignments.length && !liveAssignment
      && roles.some((r) => r.role === activeRole) === false) {
    return { ok: false, status: 403, code: 'ROLE_ASSIGNMENT_INACTIVE',
      message: `Your ${activeRole} role assignment is not active`, authority };
  }
  authority.linkedRoleAssignmentId = liveAssignment ? String(liveAssignment._id) : '';
  authority.effectiveStart = liveAssignment?.startDate || null;
  authority.effectiveEnd = liveAssignment?.endDate || null;
  authority.acceptanceStatus = 'Permanent';
  authority.isPermanentAcademicAuthority = true;
  authority.effectiveAcademicRole = activeRole;
  authority.scopeType = activeRole === 'hod' ? 'department' : activeRole === 'dean' ? 'school' : 'college';
  authority.scopeId = activeRole === 'hod'
    ? authority.departmentId : activeRole === 'dean' ? authority.schoolId : collegeId;

  const settings = activeRole === 'hod'
    ? await HodPermission.findOne({ departmentId: authority.departmentId }).lean()
    : activeRole === 'dean'
      ? await DeanPermission.findOne({ schoolId: authority.schoolId }).lean()
      : null;
  const base = basePermissionsFor(activeRole, settings || {}, { acting: false });
  authority.permissions = [...base];
  authority.delegatedPermissions = [...base];
  return { ok: true, authority };
}

/** Attach resolved authority to req; throws on failure. Used inside handlers. */
export async function assertAcademicAuthority(req, permission, options = {}) {
  const resolved = await resolveEffectiveAuthority(req, options);
  if (!resolved.ok) {
    throw fail(resolved.status, resolved.message, resolved.code);
  }
  req.authority = resolved.authority;
  if (permission) {
    if (!resolved.authority.permissions.includes(permission)) {
      throw fail(403, `You do not have ${permission} permission`, 'PERMISSION_DENIED');
    }
  }
  return resolved.authority;
}

/** Express middleware for granular academic permissions. */
export function requireAcademicAuthority(...spec) {
  const permissions = spec.filter((s) => typeof s === 'string');
  const options = spec.find((s) => s && typeof s === 'object') || {};
  return async (req, res, next) => {
    try {
      const authority = await assertAcademicAuthority(req, null, options);
      if (!authority.effectiveAcademicRole) {
        return res.status(403).json({ message: 'Academic authority required' });
      }
      for (const permission of permissions) {
        if (!authority.permissions.includes(permission)) {
          return res.status(403).json({ message: `You do not have ${permission} permission` });
        }
      }
      req.actingRole = authority.effectiveAcademicRole;
      next();
    } catch (error) {
      res.status(error.status || 500).json({ message: error.message || 'Could not verify academic authority' });
    }
  };
}

/** Audit fields attached to recordAuthority for complete Step 04.5 attribution. */
export function authorityAuditMeta(req) {
  const a = req.authority;
  return {
    effectiveRole: a?.effectiveAcademicRole || req.actingRole || req.user?.role || '',
    actingAssignmentId: a?.actingAssignmentId || '',
    actingAssignmentRef: a?.actingAssignmentRef || '',
    linkedRoleAssignmentId: a?.linkedRoleAssignmentId || '',
    employeeId: a?.employeeId || '',
    collegeId: a?.collegeId || req.collegeId || 'MAIN'
  };
}

/** Permission needed to approve a specific timetable change type. */
export function permissionForChangeType(type, action = 'approve') {
  if (action === 'reject') return P.CHANGE_REJECT;
  if (action === 'reverse') return P.CHANGE_REVERSE;
  if (action === 'assignSubstitute') return P.CHANGE_ASSIGN_SUBSTITUTE;
  if (action === 'reassignSubstitute') return P.CHANGE_REASSIGN_SUBSTITUTE;
  const key = String(type || '').toLowerCase();
  if (key === 'cancelled' || key === 'cancellation') return P.CHANGE_APPROVE_CANCELLATION;
  if (key === 'rescheduled' || key === 'rescheduling') return P.CHANGE_APPROVE_RESCHEDULING;
  if (key === 'roomchange' || key === 'changed') return P.CHANGE_APPROVE_ROOM_CHANGE;
  if (key === 'substitute' || key === 'substitution') return P.CHANGE_ASSIGN_SUBSTITUTE;
  if (key === 'makeup') return P.CHANGE_APPROVE_MAKEUP;
  return P.CHANGE_REVIEW;
}

/** Find an eligible alternative reviewer (never the requester or linked account). */
export async function findAlternativeReviewer({
  collegeId, departmentId, schoolId, excludeIdentifier, excludeEmployeeId, role = 'hod'
}) {
  const college = resolveCollegeId(collegeId);
  const employeeIds = new Set([String(excludeIdentifier || ''), excludeEmployeeId ? String(excludeEmployeeId) : '']);
  if (role === 'hod') {
    const rows = await Hod.find({
      departmentId,
      collegeId: resolveCollegeId(college)
    }).select('hodId name -_id').lean();
    return rows.find((r) => !employeeIds.has(String(r.hodId))) || null;
  }
  const rows = await Dean.find({
    schoolId,
    collegeId: resolveCollegeId(college)
  }).select('deanId name -_id').lean();
  return rows.find((r) => !employeeIds.has(String(r.deanId))) || null;
}

/**
 * True when candidate identity shares the actual employee account with the
 * requester. Blocks role-switching and linked-account self-approval bypass.
 */
export function isSameEmployee(req, identifier, employeeId) {
  const a = req.authority;
  const ids = [
    String(req.user?.identifier || ''),
    a?.identifier || '',
    a?.employeeId || '',
    req.user?.id || ''
  ].filter(Boolean);
  if (identifier && ids.includes(String(identifier))) return true;
  if (employeeId && a?.employeeId && String(employeeId) === String(a.employeeId)) return true;
  if (employeeId && req.user?.id && String(employeeId) === String(req.user.id)) return true;
  return false;
}

/** Compare a faculty identifier's real account _id against the actor's employee id. */
export async function isSameEmployeeFaculty(req, facultyId) {
  if (!facultyId) return false;
  if (isSameEmployee(req, facultyId)) return true;
  const account = await Faculty.findOne({ facultyId: String(facultyId) }).select('_id').lean();
  if (!account) return false;
  const employeeIds = [req.authority?.employeeId, req.user?.id].filter(Boolean).map(String);
  return employeeIds.includes(String(account._id));
}

export { Faculty };

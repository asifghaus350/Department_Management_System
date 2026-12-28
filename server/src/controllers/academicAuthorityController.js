import { resolveEffectiveAuthority, ACADEMIC_PERMISSIONS, PERMISSION_GROUPS, ALL_ACADEMIC_PERMISSIONS } from '../services/effectiveAuthority.js';
import { expireActingAssignments } from '../services/authorityLifecycle.js';
import AuthorityHandover from '../models/AuthorityHandover.js';
import AuditLog from '../models/AuditLog.js';
import { collegeIdQuery, resolveCollegeId } from '../middleware/collegeScope.js';
import { sendError } from '../utils/crud.js';

/** Trusted live authority snapshot for the acting banner, role switcher and UI permissions. */
export async function effectiveAuthority(req, res) {
  try {
    // Automatic expiry is enforced on every authority check without re-login.
    await expireActingAssignments({ collegeId: req.collegeId, req });
    const allRoles = [];
    const seen = new Set();
    for (const entry of req.user.roles || [{ role: req.user.role }]) {
      if (seen.has(entry.role)) continue;
      seen.add(entry.role);
      const resolved = await resolveEffectiveAuthority(req, { role: entry.role });
      if (resolved.ok) {
        allRoles.push({
          role: entry.role,
          scopeType: resolved.authority.scopeType,
          scopeId: resolved.authority.scopeId,
          isActing: resolved.authority.isActing,
          actingAssignmentId: resolved.authority.actingAssignmentId,
          actingAssignmentRef: resolved.authority.actingAssignmentRef,
          permissions: resolved.authority.permissions,
          effectiveStart: resolved.authority.effectiveStart,
          effectiveEnd: resolved.authority.effectiveEnd
        });
      }
    }
    const current = await resolveEffectiveAuthority(req);
    let authority = current.ok ? current.authority : null;
    if (!authority && req.user.loginRole && req.user.loginRole !== req.user.activeRole) {
      const fallback = await resolveEffectiveAuthority(req, { role: req.user.loginRole });
      if (fallback.ok) authority = fallback.authority;
    }
    const remainingMs = authority?.effectiveEnd
      ? Math.max(0, new Date(authority.effectiveEnd).getTime() - Date.now()) : null;
    res.json({
      authority,
      actingBanner: authority?.isActing ? {
        actingRole: authority.effectiveAcademicRole,
        departmentId: authority.departmentId,
        schoolId: authority.schoolId,
        collegeId: authority.collegeId,
        assignmentId: authority.actingAssignmentId,
        reference: authority.actingAssignmentRef,
        effectiveStart: authority.effectiveStart,
        effectiveEnd: authority.effectiveEnd,
        remainingMs,
        remainingDays: remainingMs == null ? null : Math.ceil(remainingMs / 864e5),
        acceptanceStatus: authority.acceptanceStatus,
        status: authority.revocationStatus || 'Active',
        delegatedPermissions: authority.delegatedPermissions
      } : null,
      roles: allRoles,
      permissions: authority?.permissions || []
    });
  } catch (error) {
    sendError(res, error, 'Could not resolve effective authority');
  }
}

export function permissionCatalog(req, res) {
  res.json({
    permissions: ALL_ACADEMIC_PERMISSIONS,
    groups: PERMISSION_GROUPS,
    effective: req.authority?.permissions || []
  });
}

// Base query for governance history. Admin: whole college. HOD/Dean: only
// their resolved department/school (permanent or acting). Fails closed when
// the scope cannot be resolved, instead of returning the whole college.
async function governanceScope(req) {
  const college = resolveCollegeId(req.collegeId);
  const query = { collegeId: collegeIdQuery(college) };
  const role = req.actingRole || req.user?.role;
  if (role === 'admin') return { query };
  if (role !== 'hod' && role !== 'dean') return { error: { status: 403, message: 'You do not have permission for this action' } };
  const resolved = await resolveEffectiveAuthority(req, { role });
  if (!resolved.ok) return { error: { status: resolved.status || 403, message: resolved.message } };
  req.authority = resolved.authority;
  const scopeId = role === 'hod' ? resolved.authority.departmentId : resolved.authority.schoolId;
  if (!scopeId) return { error: { status: 403, message: `${role === 'hod' ? 'Department' : 'School'} scope is required` } };
  query[role === 'hod' ? 'departmentId' : 'schoolId'] = scopeId;
  return { query };
}

export async function handoverHistory(req, res) {
  try {
    const scope = await governanceScope(req);
    if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });
    const { query } = scope;
    if (req.query.status) query.status = String(req.query.status);
    if (req.query.reference) query.actingReference = String(req.query.reference);
    const rows = await AuthorityHandover.find(query).sort({ createdAt: -1 })
      .limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load handover history');
  }
}

export async function authorityAuditHistory(req, res) {
  try {
    const scope = await governanceScope(req);
    if (scope.error) return res.status(scope.error.status).json({ message: scope.error.message });
    const { query } = scope;
    if (req.query.action) query.action = String(req.query.action);
    if (req.query.reference) query.actingAssignmentId = String(req.query.reference);
    const rows = await AuditLog.find(query).sort({ at: -1 })
      .limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load audit history');
  }
}

export { ACADEMIC_PERMISSIONS };

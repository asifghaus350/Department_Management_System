import AuditLog from '../models/AuditLog.js';

export const collegeOf = (req) => req.user?.collegeId || 'MAIN';

/**
 * Every privileged college-admin action records two separate people:
 *  - decisionBy: the authority that authorised the decision
 *  - enteredBy / actor: the login that actually made the system entry
 * Notification/audit failures must never roll back the business change.
 */
export async function recordAuthority(req, {
  action,
  entityType,
  entityId,
  decisionBy,
  fromStatus = '',
  toStatus = '',
  comment = '',
  departmentId = ''
}) {
  try {
    await AuditLog.create({
      collegeId: collegeOf(req),
      actor: req.user.identifier,
      role: req.user.role,
      decisionBy: decisionBy || req.user.identifier,
      enteredBy: req.user.identifier,
      action,
      entityType,
      entityId: String(entityId || ''),
      fromStatus,
      toStatus,
      comment,
      departmentId
    });
  } catch (error) {
    console.error('Audit entry could not be saved:', error.message);
  }
}

export const reference = (prefix) =>
  `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

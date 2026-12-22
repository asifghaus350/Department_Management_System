import AuditLog from '../models/AuditLog.js';
import Subject from '../models/Subject.js';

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
  departmentId = '',
  reference = '',
  requestId = '',
  timetableId = '',
  originalOccurrence = '',
  previousValues = null,
  updatedValues = null,
  reason = '',
  effectiveRole = ''
}) {
  try {
    await AuditLog.create({
      collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
      actor: req.user.identifier,
      role: req.user.role,
      actingRole: req.actingRole || req.user.role || '',
      effectiveRole: effectiveRole || req.actingRole || req.user.role || '',
      decisionBy: decisionBy || req.user.identifier,
      enteredBy: req.user.identifier,
      action,
      entityType,
      entityId: String(entityId || ''),
      fromStatus,
      toStatus,
      comment,
      departmentId,
      reference,
      requestId: String(requestId || ''),
      timetableId: String(timetableId || ''),
      originalOccurrence,
      previousValues,
      updatedValues,
      reason,
      // Step 04.5 — full acting authority attribution on every academic decision.
      actingAssignmentId: req.authority?.actingAssignmentId || '',
      linkedRoleAssignmentId: req.authority?.linkedRoleAssignmentId || '',
      employeeId: req.authority?.employeeId || ''
    });
  } catch (error) {
    console.error('Audit entry could not be saved:', error.message);
  }
}

// Snapshot of the approved setup that was in force for a subject. Stored on
// marks/attendance/publications so old batches keep their original context.
export async function setupSnapshotFor(subjectId) {
  const subject = await Subject.findOne({ subjectId })
    .select('batchId programmeApprovalId syllabusVersion -_id').lean();
  return {
    batchId: subject?.batchId || '',
    programmeApprovalId: subject?.programmeApprovalId || '',
    syllabusVersion: subject?.syllabusVersion || ''
  };
}

export const reference = (prefix) =>
  `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

/**
 * Step 04.7 — attendance register lifecycle and correction application.
 *
 * Lifecycle: Scheduled -> Draft -> Submitted -> Finalized -> Locked, with
 * controlled Reopened and Cancelled exceptions. Every mutation is versioned
 * (optimistic concurrency), recorded in session/revision history and audited
 * by the calling controller.
 */
import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import { isRegisterLocked } from '../utils/attendancePolicy.js';

export const LIFECYCLE_ACTIONS = ['open', 'draft', 'submit', 'finalize', 'lock', 'reopen', 'cancel'];
export const TRANSITIONS = {
  open: { from: ['Scheduled', 'Open'], to: 'Open' },
  draft: { from: ['Scheduled', 'Open', 'Draft', 'Reopened'], to: 'Draft' },
  submit: { from: ['Scheduled', 'Open', 'Draft', 'Reopened', 'Submitted'], to: 'Submitted' },
  finalize: { from: ['Submitted', 'Reopened'], to: 'Finalized' },
  lock: { from: ['Submitted', 'Finalized', 'Reopened'], to: 'Locked' },
  reopen: { from: ['Submitted', 'Finalized', 'Locked', 'Cancelled'], to: 'Reopened' },
  cancel: { from: ['Scheduled', 'Open', 'Draft', 'Submitted', 'Reopened'], to: 'Cancelled' }
};

export function canTransition(currentStatus, action) {
  const rule = TRANSITIONS[action];
  if (!rule) return false;
  return rule.from.includes(currentStatus || 'Scheduled');
}

export function transitionError(status, action) {
  if (!TRANSITIONS[action]) return { status: 400, code: 'INVALID_ACTION', message: 'Unknown lifecycle action' };
  return {
    status: 409,
    code: 'INVALID_TRANSITION',
    message: `Cannot ${action} an attendance session in status ${status || 'Scheduled'}`
  };
}

/**
 * Explicit and legacy lock checks. A reopened session is editable again even
 * if its date is older than the configured lock window; finalised/locked
 * sessions always need a reopened/correction workflow.
 */
export function sessionEditBlock(session, date, settings) {
  if (!session) {
    return isRegisterLocked(date, settings)
      ? { status: 403, code: 'REGISTER_LOCKED', message: 'This register is locked. Use a correction request (HOD approval) to change it.' }
      : null;
  }
  if (session.status === 'Cancelled') {
    return { status: 409, code: 'SESSION_CANCELLED', message: 'This attendance session was cancelled.' };
  }
  if (session.status === 'Locked') {
    return { status: 423, code: 'SESSION_LOCKED', message: 'This attendance session is locked. Reopen it or use a correction request.' };
  }
  if (session.status === 'Finalized') {
    return { status: 423, code: 'SESSION_FINALIZED', message: 'This attendance session is finalized. Reopen it or use a correction request.' };
  }
  if (session.status === 'Reopened') return null;
  return isRegisterLocked(date, settings)
    ? { status: 403, code: 'REGISTER_LOCKED', message: 'This register is locked. Use a correction request (HOD approval) to change it.' }
    : null;
}

/**
 * Atomic lifecycle transition with optional expectedVersion concurrency guard.
 * Returns { ok, status, code, message, session }.
 */
export async function transitionSession({
  sessionId, action, actor = '', actingRole = '', reason = '', expectedVersion, extra = {}
} = {}) {
  if (!sessionId) return { ok: false, status: 400, code: 'SESSION_REQUIRED', message: 'sessionId is required' };
  const existing = await AttendanceSession.findById(sessionId);
  if (!existing) return { ok: false, status: 404, code: 'SESSION_NOT_FOUND', message: 'Attendance session not found' };
  const toStatus = TRANSITIONS[action]?.to;
  if (!canTransition(existing.status, action)) {
    const err = transitionError(existing.status, action);
    return { ok: false, ...err };
  }
  if (action === 'reopen' && String(reason || '').trim().length < 3) {
    return { ok: false, status: 400, code: 'REASON_REQUIRED', message: 'A reopen reason is required' };
  }
  if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== ''
      && Number(expectedVersion) !== Number(existing.version || 0)) {
    return {
      ok: false, status: 409, code: 'STALE_VERSION',
      message: 'The attendance session was changed by another request. Reload and try again.',
      session: existing
    };
  }
  const now = new Date();
  const set = {
    status: toStatus,
    lastActionBy: actor,
    lastActionAt: now,
    ...extra
  };
  if (action === 'finalize') { set.finalizedBy = actor; set.finalizedAt = now; }
  if (action === 'lock') { set.lockedBy = actor; set.lockedAt = now; }
  if (action === 'reopen') {
    set.reopenedBy = actor; set.reopenedAt = now; set.reopenReason = reason;
    set.lockedBy = ''; set.lockedAt = null; set.finalizedBy = ''; set.finalizedAt = null;
  }
  if (action === 'cancel') { set.cancelledBy = actor; set.remark = reason || existing.remark || 'Cancelled'; }
  if (action === 'draft') {
    set.lastSavedBy = actor; set.lastSavedAt = now;
  }
  if (action === 'open') {
    set.openedBy = actor; set.openedAt = now;
  }
  if (action === 'submit') {
    set.submittedBy = actor; set.submittedAt = now;
    if (existing.status === 'Reopened') { set.reopenedBy = ''; set.reopenedAt = null; }
  }
  const versionFilter = expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== ''
    ? { version: Number(expectedVersion) }
    : { version: Number(existing.version || 0) };
  const updated = await AttendanceSession.findOneAndUpdate(
    { _id: existing._id, ...versionFilter },
    {
      $set: set,
      $inc: { version: 1 },
      $push: {
        lifecycleHistory: {
          action, fromStatus: existing.status || 'Scheduled', toStatus,
          reason: String(reason || ''), user: actor, actingRole, at: now
        }
      }
    },
    { new: true }
  ).lean();
  if (!updated) {
    const latest = await AttendanceSession.findById(existing._id).lean();
    return {
      ok: false, status: 409, code: 'STALE_VERSION',
      message: 'The attendance session was changed by another request. Reload and try again.',
      session: latest
    };
  }
  return { ok: true, status: 200, session: updated };
}

/** Recompute session present/absent counts from the authoritative rows. */
export async function refreshSessionCounts(sessionId) {
  if (!sessionId) return null;
  const session = await AttendanceSession.findById(sessionId).lean();
  if (!session) return null;
  const day = new Date(session.attendanceDate);
  const end = new Date(day.getTime() + 86400000);
  const query = {
    subjectId: session.subjectId,
    attendanceDate: { $gte: day, $lt: end }
  };
  if (session.facultyId) query.facultyId = session.facultyId;
  if (session.section) query.section = session.section;
  if (session.labGroup) query.labGroup = session.labGroup;
  if (session.occurrenceKey) query.occurrenceKey = session.occurrenceKey;
  const rows = await Attendance.find(query).select('status -_id').lean();
  const count = (status) => rows.filter((r) => r.status === status).length;
  const late = count('Late');
  // presentCount = attended (Present + Late); Excused is reported separately.
  return AttendanceSession.findByIdAndUpdate(sessionId, {
    $set: {
      studentCount: rows.length,
      presentCount: count('Present') + late,
      absentCount: count('Absent'),
      lateCount: late,
      excusedCount: count('Excused')
    }
  }, { new: true }).lean();
}

/**
 * Apply an approved correction atomically to the attendance row and, when
 * linked, recount the session. Returns the updated row (or null).
 */
export async function applyApprovedCorrection({ correction, actor = '', remark = '', source = 'correction' }) {
  // Only apply while the register still holds the value the request was raised
  // against, so an older request can never overwrite a newer correction.
  const filter = correction.attendanceId
    ? { _id: correction.attendanceId, rollno: correction.rollno, status: correction.oldStatus }
    : {
      rollno: correction.rollno, subjectId: correction.subjectId,
      attendanceDate: correction.attendanceDate, status: correction.oldStatus
    };
  const updated = await Attendance.findOneAndUpdate(
    filter,
    {
      $set: {
        status: correction.newStatus,
        source,
        markedBy: actor || correction.facultyId || '',
        markedAt: new Date(),
        locked: false
      },
      $inc: { version: 1 }
    },
    { new: true, sort: { createdAt: -1 } }
  ).lean();
  if (updated) {
    let sessionId = correction.sessionId || updated.sessionId;
    if (!sessionId && correctedOccurrenceKey(updated)) {
      const session = await AttendanceSession.findOne({ occurrenceKey: correctedOccurrenceKey(updated) }).select('_id').lean();
      sessionId = session?._id;
    }
    if (!sessionId) {
      const day = new Date(updated.attendanceDate);
      const next = new Date(day.getTime() + 86400000);
      const session = await AttendanceSession.findOne({
        subjectId: updated.subjectId,
        attendanceDate: { $gte: day, $lt: next },
        ...(updated.section ? { section: updated.section } : {}),
        ...(updated.labGroup ? { labGroup: updated.labGroup } : {})
      }).select('_id').lean();
      sessionId = session?._id;
    }
    if (sessionId) {
      await AttendanceSession.updateOne({ _id: sessionId }, { $set: { corrected: true, correctedAt: new Date() } });
      await refreshSessionCounts(sessionId);
    }
    if (correction._id) {
      await AttendanceCorrection.updateOne({ _id: correction._id }, {
        $set: {
          appliedAt: new Date(),
          appliedValues: { previousStatus: correction.oldStatus, updatedStatus: correction.newStatus, attendanceVersion: updated.version || 0 }
        }
      });
    }
  }
  return updated;
}

const correctedOccurrenceKey = (row) => row?.occurrenceKey || '';

export async function recordCorrectionHistory(correctionId, entry) {
  return AttendanceCorrection.findByIdAndUpdate(
    correctionId,
    { $push: { history: { ...entry, at: new Date() } }, $inc: { version: 1 } },
    { new: true }
  ).lean();
}

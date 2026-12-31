import mongoose from 'mongoose';
import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import { getSettings } from '../utils/settings.js';
import { isRegisterLocked, dateKey as policyDateKey } from '../utils/attendancePolicy.js';
import { sendError } from '../utils/crud.js';
import { sameCollege, resolveCollegeId } from '../middleware/collegeScope.js';
import { recordAuthority } from '../utils/authority.js';
import { notifyRecipient } from '../utils/notify.js';
import { emitSync } from '../realtime/index.js';
import { applyApprovedCorrection, refreshSessionCounts } from '../services/attendanceLifecycle.js';
import { academicDateKey } from '../services/academicOccurrence.js';
import { canTeach } from '../services/teachingScope.js';

// Returned requests stay active (they block duplicates) until resubmitted or withdrawn.
const OPEN = ['Pending', 'Returned'];

// Keep the session's open-correction counter equal to the authoritative count.
async function syncSessionCorrections(sessionId) {
  if (!sessionId) return;
  const pending = await AttendanceCorrection.countDocuments({ sessionId, status: { $in: OPEN } });
  await AttendanceSession.updateOne({ _id: sessionId }, { $set: { pendingCorrections: pending } });
}

// A correction may only be requested within the configured window after the class.
function outsideCorrectionWindow(attendanceDate, settings) {
  const days = settings?.attendanceCorrectionWindowDays;
  if (days === null || days === undefined || days === '') return false;
  const limit = new Date(`${academicDateKey(new Date(), settings.academicTimezone || '')}T00:00:00.000Z`);
  limit.setUTCDate(limit.getUTCDate() - Number(days));
  return new Date(`${policyDateKey(attendanceDate)}T00:00:00.000Z`) < limit;
}

// The register must still hold the value the request was raised against.
async function targetStillMatches(doc) {
  return Attendance.exists(doc.attendanceId
    ? { _id: doc.attendanceId, rollno: doc.rollno, status: doc.oldStatus }
    : { rollno: doc.rollno, subjectId: doc.subjectId, attendanceDate: doc.attendanceDate, status: doc.oldStatus });
}
const staleTarget = (res) => res.status(409).json({
  message: 'The attendance entry changed after this request was raised. Raise a new request against the current value.',
  code: 'CORRECTION_TARGET_CHANGED'
});
const effectiveRole = (req) => req.actingRole || req.user?.activeRole || req.user?.role || '';
const blank = (v) => !String(v ?? '').trim();

async function findSessionForRecord(record, settings) {
  if (record?.sessionId) {
    const byId = await AttendanceSession.findById(record.sessionId).lean();
    if (byId) return byId;
  }
  if (record?.occurrenceKey) {
    const byOcc = await AttendanceSession.findOne({ occurrenceKey: record.occurrenceKey }).lean();
    if (byOcc) return byOcc;
  }
  if (!record) return null;
  const day = new Date(`${policyDateKey(record.attendanceDate)}T00:00:00.000Z`);
  return AttendanceSession.findOne({
    subjectId: record.subjectId,
    attendanceDate: { $gte: day, $lt: new Date(day.getTime() + 86400000) },
    ...(record.section ? { section: record.section } : {}),
    ...(record.labGroup ? { labGroup: record.labGroup } : {}),
    ...(record.facultyId ? { facultyId: record.facultyId } : {})
  }).sort({ createdAt: -1 }).lean();
}

function sessionLocked(session) {
  return Boolean(session && ['Finalized', 'Locked'].includes(session.status));
}

async function lockState(record, settings, session = null) {
  const sess = session || await findSessionForRecord(record, settings);
  return {
    session: sess,
    locked: isRegisterLocked(record.attendanceDate, settings) || sessionLocked(sess)
  };
}

async function facultyName(facultyId) {
  const faculty = await Faculty.findOne({ facultyId }).select('name -_id').lean();
  return faculty?.name || facultyId;
}

async function idempotentReplay(req, res, { key, rollno, attendanceId, type }) {
  if (!key) return null;
  const existing = await AttendanceCorrection.findOne({ idempotencyKey: key }).lean();
  if (!existing) return null;
  const same = existing.rollno === rollno
    && String(existing.attendanceId || '') === String(attendanceId || '')
    && (!type || existing.correctionType === type || existing.raisedBy === type);
  if (!same) {
    res.status(409).json({
      message: 'This idempotency key was already used for a different correction request',
      code: 'IDEMPOTENCY_CONFLICT'
    });
    return false;
  }
  res.status(200).json({ ...existing, replayed: true });
  return true;
}

// POST /api/student/attendance/:id/correction { reason, idempotencyKey? }
// Raised from one specific register entry. The official figure is unchanged until approved.
export async function studentRequestCorrection(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Attendance entry not found' });
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 5) return res.status(400).json({ message: 'Explain the correction in at least a few words' });
    if (reason.length > 1000) return res.status(400).json({ message: 'Keep the reason under 1000 characters' });
    const idempotencyKey = String(req.body.idempotencyKey || '').trim();

    const record = await Attendance.findOne({ _id: req.params.id, rollno: req.user.identifier }).lean();
    if (!record) return res.status(404).json({ message: 'Attendance entry not found' });
    if (!sameCollege(req, record.collegeId)) {
      return res.status(404).json({ message: 'Attendance entry not found' });
    }
    const replay = await idempotentReplay(req, res, {
      key: idempotencyKey, rollno: req.user.identifier, attendanceId: record._id, type: 'student'
    });
    if (replay !== null) return;
    const policySettings = await getSettings();
    if (policySettings.attendanceStudentCorrections === false) {
      return res.status(403).json({ message: 'Student attendance correction requests are disabled by institution policy', code: 'STUDENT_CORRECTIONS_DISABLED' });
    }
    if (outsideCorrectionWindow(record.attendanceDate, policySettings)) {
      return res.status(403).json({ message: 'The correction request window for this class has closed', code: 'CORRECTION_WINDOW_CLOSED' });
    }
    const requestedStatus = req.body.newStatus;
    if (requestedStatus !== undefined && !['Present', 'Absent', 'Late', 'Excused'].includes(requestedStatus)) {
      return res.status(400).json({ message: 'Invalid requested status' });
    }
    // Late and Excused exist only when the institution has switched them on.
    if ((requestedStatus === 'Late' && policySettings.attendanceLateEnabled !== true)
      || (requestedStatus === 'Excused' && policySettings.attendanceExcusedEnabled !== true)) {
      return res.status(400).json({ message: `${requestedStatus} is not an attendance status at this institution` });
    }

    const open = await AttendanceCorrection.findOne({
      rollno: req.user.identifier, attendanceId: record._id, status: { $in: OPEN }
    }).lean();
    if (open) {
      return res.status(409).json({ message: 'A correction request for this class is already open', correction: open });
    }

    const [faculty, student, settings, subject, session] = await Promise.all([
      facultyName(record.facultyId),
      Student.findOne({ rollno: req.user.identifier }).select('section semesterId courseId collegeId -_id').lean(),
      getSettings(),
      Subject.findOne({ subjectId: record.subjectId }).select('courseId semesterId -_id').lean(),
      findSessionForRecord(record, null)
    ]);
    const lock = await lockState(record, settings, session);
    const collegeId = resolveCollegeId(record.collegeId || student?.collegeId || req.collegeId || req.user?.collegeId);
    const doc = await AttendanceCorrection.create({
      facultyId: record.facultyId,
      facultyName: faculty || record.facultyId,
      rollno: req.user.identifier,
      subjectId: record.subjectId,
      semesterId: record.semesterId || student?.semesterId || '',
      collegeId,
      section: record.section || student?.section || '',
      attendanceDate: record.attendanceDate,
      attendanceId: record._id,
      sessionId: lock.session?._id || record.sessionId || null,
      occurrenceKey: record.occurrenceKey || '',
      oldStatus: record.status,
      newStatus: requestedStatus && requestedStatus !== record.status
        ? requestedStatus : (record.status === 'Present' ? 'Absent' : 'Present'),
      evidence: String(req.body.evidence || '').trim().slice(0, 500),
      reason,
      raisedBy: 'student',
      correctionType: 'student',
      stage: 'Faculty',
      locked: lock.locked,
      requestedBy: req.user.identifier,
      idempotencyKey,
      history: [{ action: 'Raised by student', reason, user: req.user.identifier, at: new Date() }]
    });
    await syncSessionCorrections(doc.sessionId);

    await notifyRecipient({
      recipient: record.facultyId, audience: 'faculty', category: 'attendance',
      title: 'Attendance correction request',
      message: `${req.user.identifier} asked to correct ${record.subjectId} on ${policyDateKey(record.attendanceDate)}.`,
      link: '/faculty/attendance', recordId: String(doc._id),
      createdBy: req.user.identifier, collegeId,
      departmentId: subject?.courseId || ''
    }).catch((error) => console.error('Correction notification failed:', error.message));

    await recordAuthority(req, {
      action: 'attendance-correction-requested', entityType: 'AttendanceCorrection', entityId: doc._id,
      fromStatus: '', toStatus: 'Pending', comment: reason,
      departmentId: subject?.courseId || '',
      reference: record.occurrenceKey || String(record._id),
      updatedValues: { rollno: doc.rollno, subjectId: doc.subjectId, oldStatus: doc.oldStatus, newStatus: doc.newStatus }
    });
    emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod'] },
      { resourceId: String(doc._id), version: Date.now() });
    res.status(201).json(doc);
  } catch (error) {
    if (error?.code === 11000 && String(error.message).includes('one_pending_correction_per_class')) {
      return res.status(409).json({ message: 'A correction request for this class is already open' });
    }

    if (error?.code === 11000 && String(req.body.idempotencyKey || '').trim()) {
      const replay = await AttendanceCorrection.findOne({ idempotencyKey: String(req.body.idempotencyKey).trim() }).lean();
      if (replay) return res.status(200).json({ ...replay, replayed: true });
    }
    sendError(res, error, 'Could not raise correction request');
  }
}

// POST /api/faculty/corrections { rollno, subjectId, attendanceDate, newStatus?, reason, idempotencyKey? }
// Faculty raises a correction against an existing register entry; HOD decides.
export async function facultyRequestCorrection(req, res) {
  try {
    const { rollno, subjectId, attendanceDate, reason } = req.body;
    if (blank(rollno) || blank(subjectId) || blank(attendanceDate) || blank(reason)) {
      return res.status(400).json({ message: 'rollno, subjectId, attendanceDate and reason are required' });
    }
    if (String(reason).trim().length < 3) return res.status(400).json({ message: 'Give a reason for the correction' });
    const idempotencyKey = String(req.body.idempotencyKey || '').trim();
    const dateStr = String(attendanceDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return res.status(400).json({ message: 'Invalid attendance date' });
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const authority = await canTeach({ role: 'faculty', identifier: req.user.identifier, collegeId: req.collegeId }, subjectId, {
      semesterId: subject.semesterId, collegeId: req.collegeId
    });
    if (!authority.allowed) return res.status(403).json({ message: authority.reason || 'You are not assigned to this subject' });

    const day = new Date(`${dateStr}T00:00:00.000Z`);
    const record = await Attendance.findOne({
      rollno, subjectId, attendanceDate: day,
      facultyId: req.user.identifier
    }).sort({ updatedAt: -1 }).lean()
      || await Attendance.findOne({ rollno, subjectId, attendanceDate: day }).sort({ updatedAt: -1 }).lean()
      || null;
    if (!record) return res.status(404).json({ message: 'No attendance entry exists for this student, subject and date' });
    if (!sameCollege(req, record.collegeId)) {
      return res.status(404).json({ message: 'No attendance entry exists for this student, subject and date' });
    }
    const replay = await idempotentReplay(req, res, {
      key: idempotencyKey, rollno: record.rollno, attendanceId: record._id, type: 'faculty'
    });
    if (replay !== null) return;
    const oldStatus = record.status;
    const newStatus = req.body.newStatus || (oldStatus === 'Present' ? 'Absent' : 'Present');
    if (!['Present', 'Absent', 'Late', 'Excused'].includes(newStatus)) return res.status(400).json({ message: 'Invalid new status' });
    if (newStatus === oldStatus) return res.status(400).json({ message: 'The new status already matches the register' });
    const open = await AttendanceCorrection.findOne({
      rollno: record.rollno, attendanceId: record._id, status: { $in: OPEN }
    }).lean();
    if (open) {
      return res.status(409).json({ message: 'A correction request for this register entry is already open', correction: open });
    }
    const [settings, session] = await Promise.all([getSettings(), findSessionForRecord(record, null)]);
    if (outsideCorrectionWindow(record.attendanceDate, settings)) {
      return res.status(403).json({ message: 'The correction request window for this class has closed', code: 'CORRECTION_WINDOW_CLOSED' });
    }
    const lock = await lockState(record, settings, session);
    const collegeId = resolveCollegeId(record.collegeId || req.collegeId || req.user?.collegeId);
    const doc = await AttendanceCorrection.create({
      facultyId: req.user.identifier,
      facultyName: (await facultyName(req.user.identifier)) || req.user.name,
      rollno: record.rollno,
      subjectId,
      semesterId: record.semesterId || subject.semesterId || '',
      collegeId,
      section: record.section || req.body.section || '',
      attendanceDate: record.attendanceDate,
      attendanceId: record._id,
      sessionId: lock.session?._id || record.sessionId || null,
      occurrenceKey: record.occurrenceKey || '',
      oldStatus,
      newStatus,
      reason: String(reason).trim(),
      raisedBy: 'faculty',
      correctionType: 'faculty',
      stage: 'HOD',
      locked: lock.locked,
      requestedBy: req.user.identifier,
      idempotencyKey,
      evidence: String(req.body.evidence || '').trim().slice(0, 500),
      history: [{ action: 'Raised by faculty', reason: String(reason).trim(), user: req.user.identifier, at: new Date() }]
    });
    await syncSessionCorrections(doc.sessionId);
    await notifyRecipient({
      recipient: '', audience: 'hod', category: 'attendance',
      title: 'Faculty attendance correction request',
      message: `${req.user.identifier} requested a correction for ${record.rollno} in ${subjectId} on ${dateStr}.`,
      link: '/hod/attendance', recordId: String(doc._id),
      createdBy: req.user.identifier, collegeId,
      departmentId: subject.courseId || ''
    }).catch((error) => console.error('Correction notification failed:', error.message));
    await recordAuthority(req, {
      action: 'attendance-correction-requested', entityType: 'AttendanceCorrection', entityId: doc._id,
      toStatus: 'Pending', comment: doc.reason, departmentId: subject.courseId || '',
      reference: record.occurrenceKey || String(record._id),
      previousValues: { status: oldStatus },
      updatedValues: { rollno: doc.rollno, subjectId, requestedStatus: newStatus }
    });
    emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod'] },
      { resourceId: String(doc._id), version: Date.now() });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit correction request');
  }
}

// PUT /api/faculty/corrections/:id/verify { decision: 'Verified' | 'Rejected', remark, expectedVersion? }
// The faculty who marked the register verifies. An unlocked register is corrected
// at once; a locked/finalized one goes to the HOD.
export async function facultyVerifyCorrection(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const rawDecision = req.body.decision ?? req.body.status;
    const decision = ['Verified', 'Approve', 'Approved'].includes(rawDecision) ? 'Verified'
      : rawDecision === 'Rejected' ? 'Rejected' : '';
    const remark = String(req.body.remark || '').trim();
    if (!decision) return res.status(400).json({ message: 'Invalid decision' });
    if (decision === 'Rejected' && remark.length < 3) return res.status(400).json({ message: 'Give a reason for rejecting' });

    const doc = await AttendanceCorrection.findOne({ _id: req.params.id, facultyId: req.user.identifier });
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    if (!sameCollege(req, doc.collegeId)) {
      return res.status(404).json({ message: 'Request not found' });
    }
    if (doc.status !== 'Pending' || doc.stage !== 'Faculty') {
      return res.status(409).json({ message: 'This request is no longer waiting for you', code: 'INVALID_CORRECTION_STAGE' });
    }
    const expectedVersion = req.body.expectedVersion;
    if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== ''
        && Number(expectedVersion) !== Number(doc.version || 0)) {
      return res.status(409).json({
        message: 'The correction request was changed by another request. Reload and try again.',
        code: 'STALE_VERSION', correction: { _id: doc._id, version: doc.version || 0, status: doc.status }
      });
    }

    const settings = await getSettings();
    const session = await findSessionForRecord(doc, settings);
    const locked = isRegisterLocked(doc.attendanceDate, settings) || sessionLocked(session);
    const subject = await Subject.findOne({ subjectId: doc.subjectId }).select('courseId name -_id').lean();
    const collegeId = resolveCollegeId(doc.collegeId || req.collegeId || req.user?.collegeId);

    if (decision === 'Rejected') {
      const now = new Date();
      const updated = await AttendanceCorrection.findOneAndUpdate(
        { _id: doc._id, status: 'Pending', stage: 'Faculty', version: Number(doc.version || 0) },
        {
          $set: {
            locked, facultyRemark: remark, facultyVerifiedAt: now,
            status: 'Rejected', stage: 'Closed', remark, resolution: remark,
            reviewedBy: req.user.identifier, reviewedAt: now
          },
          $inc: { version: 1 },
          $push: { history: { action: 'Rejected by faculty', remark, user: req.user.identifier, at: now } }
        },
        { new: true }
      ).lean();
      if (!updated) {
        return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
      }
      await notifyRecipient({
        recipient: doc.rollno, audience: 'student', category: 'attendance',
        title: 'Attendance correction update',
        message: `Your correction for ${doc.subjectId} on ${policyDateKey(doc.attendanceDate)} was rejected by faculty.${remark ? ` ${remark}` : ''}`,
        link: '/student/attendance', recordId: String(doc._id),
        createdBy: req.user.identifier, collegeId, departmentId: subject?.courseId || ''
      }).catch((error) => console.error('Correction notification failed:', error.message));
      await recordAuthority(req, {
        action: 'attendance-correction-rejected', entityType: 'AttendanceCorrection', entityId: doc._id,
        fromStatus: 'Pending', toStatus: 'Rejected', comment: remark,
        departmentId: subject?.courseId || '', reference: doc.occurrenceKey || ''
      });
      await syncSessionCorrections(updated.sessionId);
      emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod'] },
        { resourceId: String(doc._id), version: Date.now() });
      return res.json(updated);
    }

    const now = new Date();
    if (locked) {
      const updated = await AttendanceCorrection.findOneAndUpdate(
        { _id: doc._id, status: 'Pending', stage: 'Faculty', version: Number(doc.version || 0) },
        {
          $set: {
            locked, facultyRemark: remark, facultyVerifiedAt: now, stage: 'HOD',
            escalatedBy: req.user.identifier, escalatedAt: now,
            ...(session ? { sessionId: doc.sessionId || session._id } : {})
          },
          $inc: { version: 1 },
          $push: { history: { action: 'Verified by faculty, sent to HOD (register locked)', remark, user: req.user.identifier, at: now } }
        },
        { new: true }
      ).lean();
      if (!updated) {
        return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
      }
      await notifyRecipient({
        recipient: doc.rollno, audience: 'student', category: 'attendance',
        title: 'Attendance correction update',
        message: `Your correction for ${doc.subjectId} on ${policyDateKey(doc.attendanceDate)} was verified by faculty and sent to the HOD.`,
        link: '/student/attendance', recordId: String(doc._id),
        createdBy: req.user.identifier, collegeId, departmentId: subject?.courseId || ''
      }).catch((error) => console.error('Correction notification failed:', error.message));
      await recordAuthority(req, {
        action: 'attendance-correction-escalated', entityType: 'AttendanceCorrection', entityId: doc._id,
        fromStatus: 'Pending', toStatus: 'Pending', comment: `Sent to HOD: ${remark}`,
        departmentId: subject?.courseId || '', reference: doc.occurrenceKey || '',
        updatedValues: { stage: 'HOD', locked: true }
      });
      emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod'] },
        { resourceId: String(doc._id), version: Date.now() });
      return res.json(updated);
    }

    // Target record must still exist before we claim/approve the request.
    const targetExists = await Attendance.exists(doc.attendanceId
      ? { _id: doc.attendanceId, rollno: doc.rollno }
      : { rollno: doc.rollno, subjectId: doc.subjectId, attendanceDate: doc.attendanceDate });
    if (!targetExists) return res.status(404).json({ message: 'The attendance entry no longer exists' });
    if (!await targetStillMatches(doc)) return staleTarget(res);

    const updated = await AttendanceCorrection.findOneAndUpdate(
      { _id: doc._id, status: 'Pending', stage: 'Faculty', version: Number(doc.version || 0) },
      {
        $set: {
          locked: false, facultyRemark: remark, facultyVerifiedAt: now,
          status: 'Approved', stage: 'Closed', remark, resolution: remark || 'Verified and corrected by faculty',
          reviewedBy: req.user.identifier, reviewedAt: now
        },
        $inc: { version: 1 },
        $push: { history: { action: 'Verified and corrected by faculty', remark, user: req.user.identifier, at: now } }
      },
      { new: true }
    ).lean();
    if (!updated) {
      return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
    }
    await applyApprovedCorrection({ correction: updated, actor: req.user.identifier, remark, source: 'correction' });
    if (session) await refreshSessionCounts(session._id);
    await syncSessionCorrections(updated.sessionId);
    await notifyRecipient({
      recipient: doc.rollno, audience: 'student', category: 'attendance',
      title: 'Attendance correction update',
      message: `Your correction for ${doc.subjectId} on ${policyDateKey(doc.attendanceDate)} was approved by faculty.`,
      link: '/student/attendance', recordId: String(doc._id),
      createdBy: req.user.identifier, collegeId, departmentId: subject?.courseId || ''
    }).catch((error) => console.error('Correction notification failed:', error.message));
    await recordAuthority(req, {
      action: 'attendance-correction-approved', entityType: 'AttendanceCorrection', entityId: doc._id,
      fromStatus: 'Pending', toStatus: 'Approved', comment: remark,
      departmentId: subject?.courseId || '', reference: doc.occurrenceKey || '',
      previousValues: { status: doc.oldStatus },
      updatedValues: { attendanceId: String(doc.attendanceId || ''), status: doc.newStatus }
    });
    emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod'] },
      { resourceId: String(doc._id), version: Date.now() });
    res.json(updated);
  } catch (error) {
    sendError(res, error, 'Could not update request');
  }
}

// POST /api/student/corrections/:id/withdraw OR /api/faculty/corrections/:id/withdraw
export async function withdrawCorrection(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const doc = await AttendanceCorrection.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    if (!sameCollege(req, doc.collegeId)) {
      return res.status(404).json({ message: 'Request not found' });
    }
    const role = effectiveRole(req);
    const owner = role === 'student'
      ? (doc.raisedBy === 'student' && doc.rollno === req.user.identifier)
      : role === 'faculty'
        ? (doc.facultyId === req.user.identifier || doc.requestedBy === req.user.identifier)
        : false;
    // Someone else's request looks the same as a missing one: a 403 would
    // confirm that the record exists (L7, Student_Portal_Issue_List.md).
    if (!owner) return res.status(404).json({ message: 'Request not found' });
    if (!OPEN.includes(doc.status)) {
      return res.status(409).json({ message: 'Only a pending or returned correction request can be withdrawn', code: 'INVALID_CORRECTION_STATUS' });
    }
    const reason = String(req.body.reason || 'Withdrawn by requester').trim();
    const now = new Date();
    const updated = await AttendanceCorrection.findOneAndUpdate(
      { _id: doc._id, status: doc.status, version: Number(doc.version || 0) },
      {
        $set: {
          status: 'Withdrawn', stage: 'Closed', remark: reason, resolution: 'Withdrawn',
          reviewedBy: req.user.identifier, reviewedAt: now
        },
        $inc: { version: 1 },
        $push: { history: { action: 'Withdrawn', reason, user: req.user.identifier, at: now } }
      },
      { new: true }
    ).lean();
    if (!updated) return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
    const notifyTarget = role === 'student' ? doc.facultyId : doc.rollno;
    await notifyRecipient({
      recipient: notifyTarget, audience: role === 'student' ? 'faculty' : 'student',
      category: 'attendance', title: 'Attendance correction withdrawn',
      message: `The correction request for ${doc.subjectId} on ${policyDateKey(doc.attendanceDate)} was withdrawn.`,
      link: role === 'student' ? '/faculty/attendance' : '/student/attendance',
      recordId: String(doc._id), createdBy: req.user.identifier,
      collegeId: resolveCollegeId(doc.collegeId || req.collegeId || req.user?.collegeId)
    }).catch((error) => console.error('Correction notification failed:', error.message));
    await recordAuthority(req, {
      action: 'attendance-correction-withdrawn', entityType: 'AttendanceCorrection', entityId: doc._id,
      fromStatus: doc.status, toStatus: 'Withdrawn', comment: reason, reference: doc.occurrenceKey || ''
    });
    await syncSessionCorrections(updated.sessionId);
    emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod'] },
      { resourceId: String(doc._id), version: Date.now() });
    res.json(updated);
  } catch (error) {
    sendError(res, error, 'Could not withdraw correction request');
  }
}

async function subjectInDepartment(doc, departmentId) {
  if (!departmentId) return false;
  const subject = await Subject.findOne({ subjectId: doc.subjectId }).select('semesterId -_id').lean();
  if (!subject?.semesterId) return false;
  const semester = await Semester.findOne({ semesterId: subject.semesterId }).select('courseId -_id').lean();
  return String(semester?.courseId || '') === String(departmentId);
}

// Shared HOD/Admin review implementation. Supports approve, reject and HOD→Admin escalation.
async function reviewScopedCorrection(req, res, { roleLabel, allowedStages, notifyPath, stageForRole }) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Correction request not found' });
    const rawStatus = req.body.status ?? req.body.decision;
    const escalate = rawStatus === 'Escalated' || rawStatus === 'Escalate' || req.body.escalate === true;
    const status = ['Approved', 'Approve'].includes(rawStatus) ? 'Approved'
      : ['Rejected', 'Reject'].includes(rawStatus) ? 'Rejected'
        : ['Returned', 'Return'].includes(rawStatus) ? 'Returned' : escalate ? 'Escalated' : '';
    const remark = String(req.body.remark || '').trim();
    if (!status) return res.status(400).json({ message: 'Invalid status' });
    if (status === 'Rejected' && remark.length < 3) return res.status(400).json({ message: 'Give a reason for rejecting' });
    if (status === 'Returned' && remark.length < 3) return res.status(400).json({ message: 'Explain what the requester must clarify' });

    const doc = await AttendanceCorrection.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Correction request not found' });
    if (!sameCollege(req, doc.collegeId)) {
      return res.status(403).json({ message: 'Correction belongs to another college' });
    }
    if (roleLabel === 'HOD') {
      const departmentId = req.user.departmentId || req.authority?.departmentId || '';
      const inDept = await subjectInDepartment(doc, departmentId);
      const faculty = inDept ? null : await Faculty.findOne({ facultyId: doc.facultyId, departmentId }).select('_id -_id').lean();
      if (!inDept && !faculty) return res.status(403).json({ message: 'Correction is outside your department' });
    }
    if (doc.status !== 'Pending') {
      return res.status(400).json({ message: 'This request is already reviewed' });
    }
    // Nobody decides a request they raised themselves (e.g. an acting HOD
    // reviewing their own faculty correction request).
    if (doc.requestedBy && doc.requestedBy === req.user.identifier) {
      return res.status(403).json({ message: 'You cannot decide a correction request you raised', code: 'SELF_APPROVAL' });
    }
    if (doc.stage === 'Faculty') {
      return res.status(409).json({ message: 'The faculty has not verified this request yet' });
    }
    const roleStage = stageForRole || (roleLabel === 'HOD' ? 'HOD' : 'Admin');
    if (!allowedStages.includes(doc.stage) || (roleLabel === 'HOD' && doc.stage === 'Admin')) {
      return res.status(403).json({
        message: `This correction is assigned to ${doc.stage} authority, not ${roleLabel}`,
        code: 'CORRECTION_STAGE_MISMATCH'
      });
    }
    const expectedVersion = req.body.expectedVersion;
    if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== ''
        && Number(expectedVersion) !== Number(doc.version || 0)) {
      return res.status(409).json({
        message: 'The correction request was changed by another request. Reload and try again.',
        code: 'STALE_VERSION', correction: { _id: doc._id, version: doc.version || 0, status: doc.status }
      });
    }

    const now = new Date();
    const collegeId = resolveCollegeId(doc.collegeId || req.collegeId || req.user?.collegeId);
    const subject = await Subject.findOne({ subjectId: doc.subjectId }).select('courseId name -_id').lean();

    if (escalate) {
      if (roleLabel !== 'HOD') return res.status(400).json({ message: 'Only the HOD can escalate a correction to Admin' });
      const updated = await AttendanceCorrection.findOneAndUpdate(
        { _id: doc._id, status: 'Pending', stage: doc.stage, version: Number(doc.version || 0) },
        {
          $set: { stage: 'Admin', escalatedBy: req.user.identifier, escalatedAt: now },
          $inc: { version: 1 },
          $push: { history: { action: 'Escalated to Admin by HOD', remark, user: req.user.identifier, at: now } }
        },
        { new: true }
      ).lean();
      if (!updated) return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
      await notifyRecipient({
        recipient: '', audience: 'admin', category: 'attendance', title: 'Attendance correction escalated',
        message: `${req.user.identifier} escalated a correction for ${doc.rollno} (${doc.subjectId}) to Admin.`,
        link: '/admin/reports', recordId: String(doc._id), createdBy: req.user.identifier,
        collegeId, departmentId: subject?.courseId || ''
      }).catch((error) => console.error('Correction notification failed:', error.message));
      await recordAuthority(req, {
        action: 'attendance-correction-escalated', entityType: 'AttendanceCorrection', entityId: doc._id,
        fromStatus: doc.stage, toStatus: 'Admin', comment: remark,
        departmentId: subject?.courseId || '', reference: doc.occurrenceKey || ''
      });
      emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod', 'admin'] },
        { resourceId: String(doc._id), version: Date.now() });
      return res.json(updated);
    }

    if (status === 'Returned') {
      const returned = await AttendanceCorrection.findOneAndUpdate(
        { _id: doc._id, status: 'Pending', stage: doc.stage, version: Number(doc.version || 0) },
        {
          $set: { status: 'Returned', returnedBy: req.user.identifier, returnedAt: now, returnReason: remark, remark },
          $inc: { version: 1 },
          $push: { history: { action: `Returned by ${roleLabel}`, remark, user: req.user.identifier, at: now } }
        },
        { new: true }
      ).lean();
      if (!returned) return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
      const requester = doc.raisedBy === 'student' ? doc.rollno : (doc.requestedBy || doc.facultyId);
      await notifyRecipient({
        recipient: requester, audience: doc.raisedBy === 'student' ? 'student' : 'faculty', category: 'attendance',
        title: 'Attendance correction returned',
        message: `Your correction for ${doc.subjectId} on ${policyDateKey(doc.attendanceDate)} was returned by the ${roleLabel}: ${remark}`,
        link: doc.raisedBy === 'student' ? '/student/attendance' : '/faculty/attendance',
        recordId: String(doc._id), createdBy: req.user.identifier, collegeId, departmentId: subject?.courseId || ''
      }).catch((error) => console.error('Correction notification failed:', error.message));
      await recordAuthority(req, {
        action: 'attendance-correction-returned', entityType: 'AttendanceCorrection', entityId: doc._id,
        fromStatus: 'Pending', toStatus: 'Returned', comment: remark,
        departmentId: subject?.courseId || '', reference: doc.occurrenceKey || ''
      });
      emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod', 'admin'] },
        { resourceId: String(doc._id), version: Date.now() });
      return res.json(returned);
    }

    let updated;
    if (status === 'Approved') {
      const targetExists = await Attendance.exists(doc.attendanceId
        ? { _id: doc.attendanceId, rollno: doc.rollno }
        : { rollno: doc.rollno, subjectId: doc.subjectId, attendanceDate: doc.attendanceDate });
      if (!targetExists) return res.status(404).json({ message: 'The attendance entry no longer exists' });
      if (!await targetStillMatches(doc)) return staleTarget(res);
      updated = await AttendanceCorrection.findOneAndUpdate(
        { _id: doc._id, status: 'Pending', stage: doc.stage, version: Number(doc.version || 0) },
        {
          $set: {
            stage: 'Closed', status: 'Approved', remark, resolution: remark || `Approved by ${roleLabel}`,
            reviewedBy: req.user.identifier, reviewedAt: now
          },
          $inc: { version: 1 },
          $push: { history: { action: `Approved by ${roleLabel}`, reason: doc.reason, user: req.user.identifier, remark, at: now } }
        },
        { new: true }
      ).lean();
      if (!updated) return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
      await applyApprovedCorrection({ correction: updated, actor: req.user.identifier, remark, source: 'correction' });
      if (updated.sessionId) await refreshSessionCounts(updated.sessionId);
    } else {
      updated = await AttendanceCorrection.findOneAndUpdate(
        { _id: doc._id, status: 'Pending', stage: doc.stage, version: Number(doc.version || 0) },
        {
          $set: {
            stage: 'Closed', status: 'Rejected', remark, resolution: remark,
            reviewedBy: req.user.identifier, reviewedAt: now
          },
          $inc: { version: 1 },
          $push: { history: { action: `Rejected by ${roleLabel}`, reason: doc.reason, user: req.user.identifier, remark, at: now } }
        },
        { new: true }
      ).lean();
      if (!updated) return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
    }

    if (doc.raisedBy === 'student') {
      await notifyRecipient({
        recipient: doc.rollno, audience: 'student', category: 'attendance',
        title: 'Attendance correction update',
        message: `Your correction for ${doc.subjectId} on ${policyDateKey(doc.attendanceDate)} was ${status.toLowerCase()} by the ${roleLabel}.${remark ? ` ${remark}` : ''}`,
        link: '/student/attendance', recordId: String(doc._id),
        createdBy: req.user.identifier, collegeId, departmentId: subject?.courseId || ''
      }).catch((error) => console.error('Correction notification failed:', error.message));
    }
    await notifyRecipient({
      recipient: doc.facultyId, audience: 'faculty', category: 'attendance',
      title: 'Attendance correction decision',
      message: `Correction for ${doc.rollno} in ${doc.subjectId} on ${policyDateKey(doc.attendanceDate)} was ${status.toLowerCase()} by the ${roleLabel}.`,
      link: '/faculty/attendance', recordId: String(doc._id),
      createdBy: req.user.identifier, collegeId, departmentId: subject?.courseId || ''
    }).catch((error) => console.error('Correction notification failed:', error.message));

    await recordAuthority(req, {
      action: `attendance-correction-${status.toLowerCase()}`, entityType: 'AttendanceCorrection', entityId: doc._id,
      fromStatus: 'Pending', toStatus: status, comment: remark,
      departmentId: subject?.courseId || '', reference: doc.occurrenceKey || '',
      previousValues: { status: doc.oldStatus },
      updatedValues: { stage: 'Closed', status: status === 'Approved' ? doc.newStatus : doc.oldStatus, reviewedBy: req.user.identifier }
    });
    await syncSessionCorrections(updated.sessionId);
    emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod', 'admin'] },
      { resourceId: String(doc._id), version: Date.now() });
    res.json(updated);
  } catch (error) {
    sendError(res, error, 'Could not review correction');
  }
}

// PUT /api/hod/corrections/:id/review
export async function hodReviewCorrection(req, res) {
  return reviewScopedCorrection(req, res, {
    roleLabel: 'HOD', allowedStages: ['HOD'], stageForRole: 'HOD'
  });
}

// PUT /api/admin/corrections/:id/review
export async function adminReviewCorrection(req, res) {
  return reviewScopedCorrection(req, res, {
    // Admin decides only corrections the HOD escalated; HOD-stage academic
    // decisions stay with the department authority.
    roleLabel: 'Admin', allowedStages: ['Admin'], stageForRole: 'Admin'
  });
}

// GET /api/admin/corrections?status=&stage=&subjectId=&rollno=&page=&limit=
export async function listAdminCorrections(req, res) {
  try {
    if (effectiveRole(req) !== 'admin') return res.status(403).json({ message: 'Admin access required' });
    const query = { collegeId: { $in: [resolveCollegeId(req.collegeId ?? req.user?.collegeId), 'MAIN', ''].filter((v, i, a) => a.indexOf(v) === i) } };
    // MAIN is isolated: legacy '' rows belong to MAIN only, never to other colleges.
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    query.collegeId = college === 'MAIN' ? { $in: ['MAIN', '', null] } : college;
    if (req.query.status) query.status = String(req.query.status);
    if (req.query.stage) query.stage = String(req.query.stage);
    if (req.query.subjectId) query.subjectId = String(req.query.subjectId);
    if (req.query.rollno) query.rollno = String(req.query.rollno);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const [total, rows] = await Promise.all([
      AttendanceCorrection.countDocuments(query),
      AttendanceCorrection.find(query).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()
    ]);
    res.json({ rows, total, page, limit });
  } catch (error) {
    sendError(res, error, 'Could not fetch corrections');
  }
}


// POST /api/{student|faculty}/corrections/:id/resubmit { reason, evidence? }
// A returned request goes back to the stage that returned it.
export async function resubmitCorrection(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const doc = await AttendanceCorrection.findById(req.params.id);
    if (!doc || !sameCollege(req, doc.collegeId)) {
      return res.status(404).json({ message: 'Request not found' });
    }
    const role = effectiveRole(req);
    const owner = role === 'student'
      ? (doc.raisedBy === 'student' && doc.rollno === req.user.identifier)
      : (doc.raisedBy === 'faculty' && (doc.requestedBy === req.user.identifier || doc.facultyId === req.user.identifier));
    if (!owner) return res.status(404).json({ message: 'Request not found' });
    if (doc.status !== 'Returned') {
      return res.status(409).json({ message: 'Only a returned request can be resubmitted', code: 'INVALID_CORRECTION_STATUS' });
    }
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 3) return res.status(400).json({ message: 'Add the clarification requested by the reviewer' });
    const now = new Date();
    const updated = await AttendanceCorrection.findOneAndUpdate(
      { _id: doc._id, status: 'Returned', version: Number(doc.version || 0) },
      {
        $set: {
          status: 'Pending', reason, ...(req.body.evidence ? { evidence: String(req.body.evidence).trim().slice(0, 500) } : {})
        },
        $inc: { version: 1 },
        $push: { history: { action: 'Resubmitted', reason, user: req.user.identifier, at: now } }
      },
      { new: true }
    ).lean();
    if (!updated) return res.status(409).json({ message: 'The correction request was changed concurrently. Reload and try again.', code: 'CONCURRENT_CORRECTION' });
    await recordAuthority(req, {
      action: 'attendance-correction-resubmitted', entityType: 'AttendanceCorrection', entityId: doc._id,
      fromStatus: 'Returned', toStatus: 'Pending', comment: reason, reference: doc.occurrenceKey || ''
    });
    emitSync('attendance.corrected', { users: [doc.rollno], roles: ['faculty', 'hod', 'admin'] },
      { resourceId: String(doc._id), version: Date.now() });
    res.json(updated);
  } catch (error) {
    sendError(res, error, 'Could not resubmit correction request');
  }
}

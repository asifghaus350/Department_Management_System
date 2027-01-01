/**
 * Step 04.4 — timetable change request lifecycle.
 *
 * Backend-controlled states:
 *   Draft, Pending, Returned, AwaitingSubstituteAcceptance, Approved,
 *   Rejected, Withdrawn, Expired, Reversed, Completed.
 *
 * Every write validates college/department ownership, reuses the Step 04.3
 * conflict engine, records audit entries and notifies only authorized people.
 * The permanent weekly Timetable slot and permanent teaching allocation are
 * never mutated.
 */
import mongoose from 'mongoose';
import Timetable from '../models/Timetable.js';
import TimetableChange, { CHANGE_TYPES, EFFECTIVE_CHANGE_STATUSES } from '../models/TimetableChange.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import AcademicRoom from '../models/AcademicRoom.js';
import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import LeaveRequest from '../models/LeaveRequest.js';
import Notification from '../models/Notification.js';
import AuditLog from '../models/AuditLog.js';
import Course from '../models/Course.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { collegeIdQuery, collegeOwns, resolveCollegeId } from '../middleware/collegeScope.js';
import { recordAuthority } from '../utils/authority.js';
import {
  DAY_KEYS, isPublished, isYmd, parseYmd, ymd, isEffectiveChange, effectiveChangeFilter,
  occurrenceKeyFor, slotAppliesTo
} from '../services/effectiveTimetable.js';
import {
  validateSchedule, previewSchedule, conflictResponse, normalizeSlot, toInterval, overlaps,
  audienceOverlap, parseTime
} from '../services/timetableConflictService.js';
import {
  assertAcademicAuthority, isSameEmployee, isSameEmployeeFaculty,
  permissionForChangeType, ACADEMIC_PERMISSIONS as P
} from './effectiveAuthority.js';
import { routeToAlternativeReviewer } from './authorityLifecycle.js';

export const TRANSITIONS = {
  Draft: ['Pending', 'Withdrawn', 'Rejected'],
  Pending: ['Returned', 'AwaitingSubstituteAcceptance', 'Approved', 'Rejected', 'Withdrawn'],
  Returned: ['Pending', 'Withdrawn', 'Rejected'],
  AwaitingSubstituteAcceptance: ['Approved', 'Returned', 'Rejected', 'Withdrawn', 'Expired'],
  Approved: ['Reversed', 'Completed'],
  Rejected: [],
  Withdrawn: [],
  Expired: [],
  Reversed: [],
  Completed: []
};

const TERMINAL = new Set(['Rejected', 'Withdrawn', 'Expired', 'Reversed']);
const TYPE_ALIASES = {
  cancel: 'Cancelled', cancellation: 'Cancelled', cancelled: 'Cancelled',
  reschedule: 'Rescheduled', rescheduled: 'Rescheduled', move: 'Rescheduled',
  substitute: 'Substitute', substitution: 'Substitute',
  room: 'RoomChange', 'room-change': 'RoomChange', roomchange: 'RoomChange', changed: 'Changed',
  makeup: 'Makeup', 'make-up': 'Makeup'
};

const text = (value) => String(value ?? '').trim();
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (value) => new RegExp(`^${escapeRegex(value)}$`, 'i');
const dateOnly = (value) => {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
};
const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const canTransition = (from, to) => (TRANSITIONS[from] || []).includes(to);
const effectiveRoleOf = (req) => req.actingRole || req.user?.role || '';
const callerCollege = (req) => resolveCollegeId(req.collegeId ?? req.user?.collegeId);

function fail(status, message, code = '', extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.extra = extra;
  return error;
}

export function normalizeType(value) {
  const raw = text(value);
  if (CHANGE_TYPES.includes(raw)) return raw;
  return TYPE_ALIASES[raw.toLowerCase()] || '';
}

export function activeKeyFor({ type, slotId, date, makeupForDate }) {
  if (type === 'Makeup') return `makeup:${String(slotId)}|${makeupForDate || date}`;
  return `occ:${String(slotId)}|${date}`;
}

export function sanitizeChangeValues(change = {}) {
  return {
    type: change.type || '',
    status: change.status || '',
    date: change.date || '',
    roomno: change.roomno || '',
    substituteFacultyId: change.substituteFacultyId || '',
    newDate: change.newDate || '',
    newStartTime: change.newStartTime || '',
    newEndTime: change.newEndTime || '',
    makeupForDate: change.makeupForDate || '',
    reason: change.reason || ''
  };
}

async function auditChange(req, {
  action, change, fromStatus = '', toStatus = '', previousValues = null,
  updatedValues = null, comment = '', reason = ''
}) {
  await recordAuthority(req, {
    action,
    entityType: 'TimetableChange',
    entityId: String(change._id || ''),
    decisionBy: req.user?.identifier || 'system',
    fromStatus,
    toStatus,
    comment,
    departmentId: change.courseId || req.user?.departmentId || '',
    reference: String(change._id || ''),
    requestId: String(change._id || ''),
    timetableId: String(change.slotId || ''),
    originalOccurrence: change.occurrenceKey || occurrenceKeyFor(change.slotId, change.date),
    previousValues,
    updatedValues,
    reason: reason || change.reason || '',
    effectiveRole: effectiveRoleOf(req)
  });
}

/* ---------------- notifications (deduplicated, authorized) ---------------- */

async function notifyOnce({
  recipient = '', audience = 'student', title, message, category = 'general',
  link = '', recordId = '', createdBy = 'system', collegeId = 'MAIN', departmentId = ''
}) {
  if (!recipient && audience === 'student') return null;
  const existing = await Notification.findOne({
    recipient: recipient || '', audience, title, category,
    recordId: String(recordId || ''), collegeId
  }).select('_id').lean();
  if (existing) return existing;
  return Notification.create({
    recipient: recipient || '', audience, title, message, category, link,
    recordId: String(recordId || ''), createdBy, collegeId, departmentId
  });
}

async function notifyHods({ change, slot, title, message, link, createdBy }) {
  const hods = await Hod.find({
    departmentId: change.courseId || slot.courseId || '',
    collegeId: collegeIdQuery(change.collegeId || 'MAIN')
  }).select('hodId -_id').lean();
  await Promise.all(hods.map((hod) => notifyOnce({
    recipient: hod.hodId,
    audience: 'hod',
    title,
    message,
    category: 'request',
    link: link || `/hod/timetable?change=${encodeURIComponent(String(change._id))}`,
    recordId: String(change._id),
    createdBy,
    collegeId: change.collegeId || 'MAIN',
    departmentId: change.courseId || slot?.courseId || ''
  })));
}

async function notifyFacultyMember({ facultyId, change, title, message, category = 'class-reschedule', link, createdBy }) {
  if (!facultyId) return;
  await notifyOnce({
    recipient: facultyId,
    audience: 'faculty',
    title,
    message,
    category,
    link: link || `/faculty/timetable?change=${encodeURIComponent(String(change._id))}`,
    recordId: String(change._id),
    createdBy,
    collegeId: change.collegeId || 'MAIN',
    departmentId: change.courseId || ''
  });
}

/**
 * The students a class slot is for (X11): the same rule as the student's own
 * timetable view — section, lab group, batch and programme (slotAppliesTo) —
 * and, for an elective, only students with an approved registration.
 */
export async function cohortStudents(slot, collegeId = 'MAIN') {
  if (!slot?.semesterId) return [];
  const students = await Student.find({ semesterId: slot.semesterId, collegeId: collegeIdQuery(collegeId) })
    .select('rollno section labGroup batchId programmeApprovalId -_id').lean();
  let mine = students.filter((student) => slotAppliesTo(slot, student));
  if (!mine.length) return [];
  const subject = slot.subjectId ? await Subject.findOne({ subjectId: slot.subjectId }).select('type -_id').lean() : null;
  if (subject?.type === 'Elective') {
    const approved = new Set(await ElectiveRegistration.distinct('rollno', {
      subjectId: slot.subjectId, status: 'Approved', rollno: { $in: mine.map((s) => s.rollno) }
    }));
    mine = mine.filter((s) => approved.has(s.rollno));
  }
  return mine.map((s) => ({ rollno: s.rollno }));
}

export async function notifyCohort({ slot, change, title, message, createdBy }) {
  if (!slot) return 0;
  const students = await cohortStudents(slot, change.collegeId || slot.collegeId || 'MAIN');
  if (!students.length) return 0;
  // The same text is never sent twice; an edited change has a new message and
  // is announced again (X10).
  const existing = await Notification.find({
    recordId: String(change._id),
    category: 'class-reschedule',
    title,
    message,
    recipient: { $in: students.map((s) => s.rollno) }
  }).select('recipient -_id').lean();
  const seen = new Set(existing.map((n) => n.recipient));
  const docs = students.filter((s) => !seen.has(s.rollno)).map((s) => ({
    title,
    message,
    audience: 'student',
    recipient: s.rollno,
    departmentId: change.courseId || slot.courseId || '',
    collegeId: change.collegeId || slot.collegeId || 'MAIN',
    category: 'class-reschedule',
    link: `/student/timetable?change=${encodeURIComponent(String(change._id))}`,
    recordId: String(change._id),
    createdBy
  }));
  if (docs.length) await Notification.insertMany(docs);
  return docs.length;
}

function changeSummary(slot, subjectName, change) {
  const label = `${subjectName || slot.subjectId || 'Class'} on ${change.date} (${slot.time || slot.startTime || ''})`;
  if (change.type === 'Cancelled') return `${label} is cancelled.`;
  if (change.type === 'Rescheduled') {
    return `${label} is moved to ${change.newDate} ${change.newStartTime}${change.newEndTime ? ` - ${change.newEndTime}` : ''}.`;
  }
  if (change.type === 'Makeup') {
    return `${label} makeup class is scheduled on ${change.newDate} ${change.newStartTime}${change.newEndTime ? ` - ${change.newEndTime}` : ''} (for ${change.makeupForDate || change.date}).`;
  }
  const parts = [];
  if (change.roomno) parts.push(`room ${change.roomno}`);
  if (change.substituteFacultyId) parts.push(`substitute ${change.substituteFacultyName || change.substituteFacultyId}`);
  return `${label} ${parts.length ? `will have ${parts.join(' and ')}` : 'has an approved change'}.`;
}

/* ---------------- lookups and scope ---------------- */

async function loadSlot(slotId, college) {
  if (!mongoose.isValidObjectId(slotId)) throw fail(404, 'Timetable slot not found');
  const slot = await Timetable.findById(slotId).lean();
  if (!slot || !collegeOwns(college, slot.collegeId)) throw fail(404, 'Timetable slot not found');
  return slot;
}

async function loadChange(id, college) {
  if (!mongoose.isValidObjectId(id)) throw fail(404, 'Timetable change not found');
  const change = await TimetableChange.findById(id).lean();
  if (!change || !collegeOwns(college, change.collegeId)) throw fail(404, 'Timetable change not found');
  return change;
}

// True when a register has already been finalized for the exact occurrence
// (change-linked, occurrence-keyed, or a legacy row with no occurrence data).
async function finalizedAttendanceExists({ slot, change, dateKey }) {
  if (!isYmd(dateKey)) return false;
  const day = new Date(`${dateKey}T00:00:00.000Z`);
  const scope = { subjectId: slot.subjectId, attendanceDate: day };
  if (slot.section) scope.section = slot.section;
  if (slot.labGroup) scope.labGroup = slot.labGroup;
  const keys = [...new Set([
    occurrenceKeyFor(slot._id, dateKey),
    change.occurrenceKey || '',
    change.type === 'Rescheduled' && change.newDate === dateKey
      ? `${String(slot._id)}|${dateKey}|rescheduled:${String(change._id)}` : '',
    change.type === 'Makeup' && change.newDate === dateKey
      ? `${String(slot._id)}|${dateKey}|makeup:${String(change._id)}` : ''
  ].filter(Boolean))];
  const occurrenceMatch = [
    { changeId: String(change._id) },
    { occurrenceKey: { $in: keys } },
    { $and: [{ changeId: { $in: ['', null] } }, { occurrenceKey: { $in: ['', null] } }] }
  ];
  if (await Attendance.exists({ ...scope, $or: occurrenceMatch })) return true;
  return Boolean(await AttendanceSession.exists({
    ...scope,
    status: 'Submitted',
    $or: occurrenceMatch
  }));
}

export async function deanCourseIds(req, college) {
  const schoolId = req.user?.schoolId || '';
  if (!schoolId) return [];
  const courses = await Course.find({
    schoolId,
    collegeId: collegeIdQuery(college)
  }).select('courseId -_id').lean();
  return courses.map((c) => c.courseId).filter(Boolean);
}

function assertHodScope(req, slot, change = {}) {
  const role = effectiveRoleOf(req);
  if (role !== 'hod') throw fail(403, 'HOD authority is required');
  const departmentId = req.authority?.departmentId || req.user?.departmentId || '';
  if (!departmentId) throw fail(403, 'HOD department context is required');
  if (String(slot?.courseId || change.courseId || '') !== String(departmentId)) {
    throw fail(404, 'Timetable slot not found');
  }
}

/** Step 04.5 — revalidate live acting/permanent authority + granular permission. */
async function assertChangeAuthority(req, permission) {
  const authority = await assertAcademicAuthority(req, permission, { role: 'hod' });
  req.authority = authority;
  req.actingRole = 'hod';
  return authority;
}

async function isFacultyOfSlot(slot, facultyId, college, date) {
  if (!facultyId) return false;
  if (slot.facultyId && String(slot.facultyId) === String(facultyId)) return true;
  const day = date instanceof Date ? date : new Date();
  const allocations = await TeachingAllocation.find({
    facultyId,
    subjectId: slot.subjectId,
    status: 'Approved',
    collegeId: collegeIdQuery(college)
  }).lean();
  const active = allocations.filter((a) => (!a.startDate || new Date(a.startDate) <= day)
    && (!a.endDate || new Date(a.endDate) >= day));
  if (active.length) {
    return active.some((a) => {
      if (a.semesterId && slot.semesterId && String(a.semesterId) !== String(slot.semesterId)) return false;
      if (a.section && slot.section && String(a.section).toUpperCase() !== String(slot.section).toUpperCase()) return false;
      if (a.labGroup && slot.labGroup && String(a.labGroup).toUpperCase() !== String(slot.labGroup).toUpperCase()) return false;
      if (a.batch && slot.batch && String(a.batch) !== String(slot.batch)) return false;
      return true;
    });
  }
  const legacy = await FacultySubject.exists({
    facultyId, subjectId: slot.subjectId,
    ...(slot.semesterId ? { $or: [{ semesterId: '' }, { semesterId: null }, { semesterId: { $exists: false } }, { semesterId: slot.semesterId }] } : {})
  });
  return Boolean(legacy);
}

async function originalFacultyFor(slot, college, date) {
  if (slot.facultyId) {
    const faculty = await Faculty.findOne({
      facultyId: slot.facultyId,
      collegeId: collegeIdQuery(college)
    }).select('facultyId name -_id').lean();
    return { id: slot.facultyId, name: faculty?.name || slot.facultyId };
  }
  const allocations = await TeachingAllocation.find({
    subjectId: slot.subjectId,
    status: 'Approved',
    collegeId: collegeIdQuery(college),
    ...(slot.semesterId ? { semesterId: slot.semesterId } : {})
  }).lean();
  const active = allocations.filter((a) => (!a.startDate || new Date(a.startDate) <= date)
    && (!a.endDate || new Date(a.endDate) >= date));
  const match = active.find((a) => (!a.section || !slot.section || String(a.section).toUpperCase() === String(slot.section).toUpperCase())
    && (!a.labGroup || !slot.labGroup || String(a.labGroup).toUpperCase() === String(slot.labGroup).toUpperCase())) || active[0];
  if (!match) return { id: '', name: '' };
  const faculty = await Faculty.findOne({
    facultyId: match.facultyId,
    collegeId: collegeIdQuery(college)
  }).select('facultyId name -_id').lean();
  return { id: match.facultyId, name: faculty?.name || match.facultyName || match.facultyId };
}

async function originalSnapshot(slot, college, date) {
  const original = await originalFacultyFor(slot, college, date);
  return {
    day: slot.day,
    time: slot.time || '',
    startTime: slot.startTime || '',
    endTime: slot.endTime || '',
    roomno: slot.roomno || '',
    facultyId: original.id,
    facultyName: original.name,
    subjectId: slot.subjectId || '',
    section: slot.section || '',
    labGroup: slot.labGroup || '',
    batch: slot.batch || '',
    classType: slot.classType || 'Lecture'
  };
}

/* ---------------- field + conflict validation ---------------- */

function validateRoomStrict(room, { slot, occurrenceDate, eligibleStudents }) {
  if (!room) throw fail(409, 'The selected room is not available in this college', 'ROOM_UNAVAILABLE');
  if (room.status !== 'Active') {
    throw fail(409, 'The selected room is not active', 'ROOM_UNAVAILABLE');
  }
  if (room.maintenance && (!room.maintenanceUntil
      || !occurrenceDate || dateOnly(room.maintenanceUntil) >= occurrenceDate)) {
    throw fail(409, 'The selected room is under maintenance for this period', 'ROOM_UNAVAILABLE');
  }
  if (Number(room.capacity) > 0 && Number(eligibleStudents) > Number(room.capacity)) {
    throw fail(409,
      `Eligible students (${eligibleStudents}) exceed the room capacity (${room.capacity})`,
      'ROOM_CAPACITY_EXCEEDED');
  }
  if (String(slot.classType || '') === 'Lab' && String(room.type || '') !== 'Lab') {
    throw fail(409, 'A laboratory class needs a laboratory room', 'ROOM_UNAVAILABLE');
  }
}

async function validateSubstitute({ substituteFacultyId, slot, college, occurrenceDate, excludeFacultyId }) {
  const faculty = await Faculty.findOne({
    facultyId: substituteFacultyId,
    collegeId: collegeIdQuery(college)
  }).lean();
  if (!faculty) throw fail(400, 'Substitute faculty not found in this college', 'SUBSTITUTE_NOT_FOUND');
  if (faculty.accountStatus !== 'Active') {
    throw fail(409, 'Substitute faculty account is not active', 'SUBSTITUTE_NOT_ELIGIBLE');
  }
  if (excludeFacultyId && String(faculty.facultyId) === String(excludeFacultyId)) {
    throw fail(409, 'The original faculty cannot be their own substitute', 'SUBSTITUTE_NOT_ELIGIBLE');
  }
  const day = occurrenceDate ? new Date(`${occurrenceDate}T00:00:00.000Z`) : new Date();
  const allocations = await TeachingAllocation.find({
    facultyId: substituteFacultyId,
    subjectId: slot.subjectId,
    status: 'Approved',
    collegeId: collegeIdQuery(college)
  }).lean();
  const eligible = allocations.some((a) => {
    if (a.startDate && new Date(a.startDate) > day) return false;
    if (a.endDate && new Date(a.endDate) < day) return false;
    if (a.semesterId && slot.semesterId && String(a.semesterId) !== String(slot.semesterId)) return false;
    if (a.courseId && slot.courseId && String(a.courseId) !== String(slot.courseId)) return false;
    if (a.section && slot.section && String(a.section).toUpperCase() !== String(slot.section).toUpperCase()) return false;
    if (a.labGroup && slot.labGroup && String(a.labGroup).toUpperCase() !== String(slot.labGroup).toUpperCase()) return false;
    if (a.batch && slot.batch && String(a.batch) !== String(slot.batch)) return false;
    return true;
  });
  if (!eligible) {
    throw fail(409, 'Substitute faculty is not eligible for this class scope', 'SUBSTITUTE_NOT_ELIGIBLE');
  }
  const leaveDay = new Date(`${occurrenceDate}T00:00:00.000Z`);
  if (!Number.isNaN(leaveDay.getTime())) {
    const leave = await LeaveRequest.exists({
      applicantId: substituteFacultyId,
      status: 'Approved',
      fromDate: { $lte: leaveDay },
      toDate: { $gte: leaveDay }
    });
    if (leave) {
      throw fail(409, 'Substitute faculty has an approved leave or duty on this date', 'FACULTY_UNAVAILABLE');
    }
  }
  // Workload guard: count the substitute's other sessions that day; the
  // conflict engine separately blocks overlapping time windows.
  const dayKey = occurrenceDate || ymd(new Date());
  const [substituteChanges, sessions] = await Promise.all([
    TimetableChange.countDocuments({
      substituteFacultyId,
      date: dayKey,
      collegeId: collegeIdQuery(college),
      $and: [effectiveChangeFilter(), { status: { $in: EFFECTIVE_CHANGE_STATUSES } }]
    }),
    AttendanceSession.countDocuments({
      facultyId: substituteFacultyId,
      attendanceDate: new Date(`${dayKey}T00:00:00.000Z`),
      status: 'Submitted'
    })
  ]);
  return {
    faculty,
    dailyLoad: { day: dayKey, effectiveSubstitutions: substituteChanges, submittedSessions: sessions }
  };
}

async function ignoredSlotIdsOnDate({ college, targetDate, excludeSlotId }) {
  const rows = await TimetableChange.find({
    collegeId: collegeIdQuery(college),
    date: targetDate,
    type: { $in: ['Cancelled', 'Rescheduled'] },
    $and: [effectiveChangeFilter()],
    ...(excludeSlotId ? { slotId: { $ne: excludeSlotId } } : {})
  }).select('slotId -_id').lean();
  return rows.map((r) => r.slotId);
}

function buildCandidate({ slot, data, type, targetDate }) {
  const candidate = {
    ...slot,
    collegeId: slot.collegeId,
    roomno: data.roomno || slot.roomno || '',
    facultyId: data.substituteFacultyId || slot.facultyId || ''
  };
  if (type === 'Rescheduled' || type === 'Makeup') {
    const date = parseYmd(targetDate);
    if (date) candidate.day = DAY_KEYS[date.getDay()];
    candidate.startTime = data.newStartTime;
    candidate.endTime = data.newEndTime || slot.endTime || '';
    candidate.time = `${data.newStartTime}${candidate.endTime ? ` - ${candidate.endTime}` : ''}`;
  } else {
    candidate.startTime = slot.startTime || '';
    candidate.endTime = slot.endTime || '';
    candidate.time = slot.time || '';
  }
  if (type === 'Substitute') {
    candidate.facultyId = data.substituteFacultyId || '';
  }
  return candidate;
}

async function validateEffectiveChangeConflicts({
  candidate, slot, college, targetDate, excludeChangeId
}) {
  const changes = await TimetableChange.find({
    collegeId: collegeIdQuery(college),
    _id: excludeChangeId ? { $ne: excludeChangeId } : { $ne: null },
    $and: [
      effectiveChangeFilter(),
      {
        $or: [
          { date: targetDate, type: { $in: ['Changed', 'Substitute', 'RoomChange'] } },
          { newDate: targetDate, type: { $in: ['Rescheduled', 'Makeup'] } }
        ]
      }
    ]
  }).lean();
  if (!changes.length) return [];
  const slotIds = [...new Set(changes.map((c) => String(c.slotId)))];
  const slots = await Timetable.find({
    _id: { $in: slotIds.filter((id) => mongoose.isValidObjectId(id)) },
    collegeId: collegeIdQuery(college)
  }).lean();
  const slotMap = Object.fromEntries(slots.map((s) => [String(s._id), s]));
  const mine = normalizeSlot(candidate);
  const conflicts = [];
  for (const change of changes) {
    const otherSlot = slotMap[String(change.slotId)];
    if (!otherSlot) continue;
    const moved = change.type === 'Rescheduled' || change.type === 'Makeup';
    const other = normalizeSlot({
      ...otherSlot,
      day: DAY_KEYS[parseYmd(targetDate)?.getDay() ?? new Date(`${targetDate}T00:00:00.000Z`).getUTCDay()],
      startTime: moved ? change.newStartTime : otherSlot.startTime,
      endTime: moved ? (change.newEndTime || otherSlot.endTime) : otherSlot.endTime,
      time: moved ? `${change.newStartTime}${change.newEndTime ? ` - ${change.newEndTime}` : ''}` : otherSlot.time,
      roomno: change.roomno || otherSlot.roomno,
      facultyId: change.substituteFacultyId || otherSlot.facultyId
    });
    if (!overlaps(mine.interval, other.interval)) continue;
    if (mine.roomno && other.roomno && text(mine.roomno).toUpperCase() === text(other.roomno).toUpperCase()) {
      conflicts.push({
        type: 'ROOM_CONFLICT', severity: 'BLOCKING', field: 'roomno',
        message: 'The selected room is already used by another effective change on this date.',
        peerChangeId: String(change._id)
      });
    }
    if (mine.facultyId && other.facultyId && text(mine.facultyId) === text(other.facultyId)) {
      conflicts.push({
        type: 'FACULTY_CONFLICT', severity: 'BLOCKING', field: 'facultyId',
        message: 'The selected faculty is already assigned by another effective change on this date.',
        peerChangeId: String(change._id)
      });
    }
    if (audienceOverlap(mine, other)) {
      const type = (mine.labGroup || other.labGroup) ? 'LAB_GROUP_CONFLICT' : 'SECTION_CONFLICT';
      conflicts.push({
        type, severity: 'BLOCKING', field: mine.labGroup || other.labGroup ? 'labGroup' : 'section',
        message: 'The student cohort already has a class from another effective change on this date.',
        peerChangeId: String(change._id)
      });
    }
  }
  return conflicts;
}

/**
 * Reuses the Step 04.3 conflict engine for every change path: submit, edit,
 * substitute selection/acceptance, HOD approval, reversal check and makeup.
 */
export async function validateChangeRequest({
  slot, data, type, college, excludeChangeId = null, strictRoom = true,
  preview = false
}) {
  if (type === 'Cancelled') {
    return {
      ok: true, conflicts: [], warnings: [],
      alternatives: { rooms: [], times: [], faculty: [] },
      configuration: null, eligibleStudents: 0, facultyIds: [], normalized: normalizeSlot(slot)
    };
  }
  const targetDate = (type === 'Rescheduled' || type === 'Makeup') ? data.newDate : data.date;
  const candidate = buildCandidate({ slot, data, type, targetDate });
  const ignoredSlotIds = await ignoredSlotIdsOnDate({
    college, targetDate, excludeSlotId: slot._id
  });
  const check = preview
    ? await previewSchedule(candidate, {
      collegeId: college, excludeId: slot._id, stage: 'change',
      occurrenceDate: targetDate, ignoredSlotIds
    })
    : await validateSchedule(candidate, {
      collegeId: college, excludeId: slot._id, stage: 'change',
      occurrenceDate: targetDate, ignoredSlotIds
    });
  const conflicts = [...check.conflicts];
  const warnings = [...check.warnings];

  const effectiveConflicts = await validateEffectiveChangeConflicts({
    candidate, slot, college, targetDate, excludeChangeId
  });
  for (const conflict of effectiveConflicts) conflicts.push(conflict);

  if (data.substituteFacultyId) {
    try {
      await validateSubstitute({
        substituteFacultyId: data.substituteFacultyId,
        slot,
        college,
        occurrenceDate: targetDate,
        excludeFacultyId: (await originalFacultyFor(slot, college, new Date(`${data.date}T00:00:00.000Z`))).id
      });
    } catch (error) {
      if (!preview) throw error;
      conflicts.push({
        type: error.code || 'SUBSTITUTE_NOT_ELIGIBLE', severity: 'BLOCKING', field: 'substituteFacultyId',
        message: error.message
      });
    }
  }

  // Strict room catalogue validation when a room is explicitly requested.
  const explicitRoom = (type === 'RoomChange' || type === 'Changed' || type === 'Rescheduled' || type === 'Makeup' || type === 'Substitute')
    ? text(data.roomno)
    : '';
  if (strictRoom && explicitRoom) {
    const room = await AcademicRoom.findOne({
      roomNo: exact(explicitRoom),
      collegeId: collegeIdQuery(college)
    }).lean();
    try {
      validateRoomStrict(room, { slot, occurrenceDate: targetDate, eligibleStudents: check.eligibleStudents });
    } catch (error) {
      if (!preview) throw fail(409, error.message, error.code || 'ROOM_UNAVAILABLE');
      conflicts.push({
        type: error.code || 'ROOM_UNAVAILABLE', severity: 'BLOCKING', field: 'roomno', message: error.message
      });
    }
  }

  const ok = conflicts.length === 0;
  const result = {
    ok,
    conflicts,
    warnings,
    alternatives: check.alternatives || { rooms: [], times: [], faculty: [] },
    configuration: check.configuration,
    eligibleStudents: check.eligibleStudents,
    facultyIds: check.facultyIds,
    normalized: check.normalized
  };
  if (!preview && !ok) {
    throw fail(409, 'Cannot apply change: scheduling conflict detected', 'TIMETABLE_CONFLICT', {
      conflicts: result.conflicts.map(({ peerId, peerChangeId, ...safe }) => safe),
      warnings: result.warnings.map(({ peerId, ...safe }) => safe),
      configuration: result.configuration,
      date: targetDate
    });
  }
  return result;
}

async function validateMakeupLink({ slot, data, college, excludeChangeId }) {
  const missedDate = data.makeupForDate || data.date;
  if (!isYmd(missedDate) || !parseYmd(missedDate)) {
    throw fail(400, 'Choose the missed class date for this makeup class');
  }
  const missedDay = DAY_KEYS[parseYmd(missedDate).getDay()];
  if (missedDay !== slot.day) {
    throw fail(400, `This class runs on ${slot.day}. Pick a ${slot.day.toLowerCase()} missed date.`);
  }
  const source = await TimetableChange.findOne({
    slotId: slot._id,
    date: missedDate,
    type: { $in: ['Cancelled', 'Rescheduled'] },
    collegeId: collegeIdQuery(college),
    $and: [effectiveChangeFilter()],
    ...(excludeChangeId ? { _id: { $ne: excludeChangeId } } : {})
  }).lean();
  if (!source) {
    throw fail(409, 'A makeup class must link to a cancelled or rescheduled occurrence', 'MAKEUP_SOURCE_NOT_FOUND');
  }
  const duplicate = await TimetableChange.findOne({
    slotId: slot._id,
    type: 'Makeup',
    makeupForDate: missedDate,
    active: { $ne: false },
    collegeId: collegeIdQuery(college),
    ...(excludeChangeId ? { _id: { $ne: excludeChangeId } } : {})
  }).select('_id status').lean();
  if (duplicate) {
    throw fail(409, 'A makeup class already exists for this missed occurrence', 'DUPLICATE_MAKEUP');
  }
  return { missedDate, source };
}

function validateFields({ slot, type, body, date }) {
  const data = {
    type,
    date: body.date,
    roomno: text(body.roomno),
    substituteFacultyId: text(body.substituteFacultyId),
    substituteFacultyName: '',
    newDate: text(body.newDate),
    newStartTime: text(body.newStartTime),
    newEndTime: text(body.newEndTime),
    makeupForDate: text(body.makeupForDate) || (type === 'Makeup' ? body.date : ''),
    reason: text(body.reason)
  };
  if (data.reason.length < 3) throw fail(400, 'Please give a reason for the change');
  if (!date) throw fail(400, 'Choose the date of the class');
  if (DAY_KEYS[date.getDay()] !== slot.day) {
    throw fail(400, `This class runs on ${slot.day}. Pick a ${slot.day.toLowerCase()} date.`);
  }
  if (type === 'Cancelled') {
    data.roomno = ''; data.substituteFacultyId = ''; data.newDate = '';
    data.newStartTime = ''; data.newEndTime = ''; data.makeupForDate = '';
  } else if (type === 'Rescheduled' || type === 'Makeup') {
    if (!isYmd(data.newDate) || !parseYmd(data.newDate)) {
      throw fail(400, 'Choose a valid new date for this class');
    }
    if (parseTime(data.newStartTime) === null) {
      throw fail(400, 'A valid new start time is required');
    }
    if (data.newEndTime && parseTime(data.newEndTime) === null) {
      throw fail(400, 'A valid new end time is required');
    }
    if (parseTime(data.newStartTime) !== null && data.newEndTime
        && parseTime(data.newEndTime) <= parseTime(data.newStartTime)) {
      throw fail(400, 'New end time must be later than the new start time');
    }
    if (!data.newEndTime) data.newEndTime = slot.endTime || '';
    if (type === 'Makeup') data.makeupForDate = data.makeupForDate || data.date;
  } else if (type === 'Substitute') {
    if (!data.substituteFacultyId) throw fail(400, 'Choose a substitute faculty');
    data.newDate = ''; data.newStartTime = ''; data.newEndTime = ''; data.makeupForDate = '';
  } else if (type === 'RoomChange' || type === 'Changed') {
    if (!data.roomno && !data.substituteFacultyId) {
      throw fail(400, 'Give a new room or a substitute faculty');
    }
    data.newDate = ''; data.newStartTime = ''; data.newEndTime = ''; data.makeupForDate = '';
  }
  if (type !== 'Makeup' && type !== 'Rescheduled' && type !== 'Makeup') {
    // Rescheduled/Makeup keep newDate; other types never move the occurrence.
  }
  if (type === 'Substitute' && data.roomno === '') data.roomno = '';
  return data;
}

/* ---------------- create / correct ---------------- */

export async function createChangeRequest(req, body = {}) {
  // Populate real employee identity for audit and self-approval comparisons.
  const identity = await assertAcademicAuthority(req, null);
  req.authority = identity;
  const college = callerCollege(req);
  const role = effectiveRoleOf(req);
  const slot = await loadSlot(body.slotId, college);
  if (!isPublished(slot)) throw fail(400, 'Only published classes can be changed for a date');

  const type = normalizeType(body.type || body.changeType);
  if (!type) throw fail(400, 'Invalid change type');
  const date = parseYmd(body.date);
  if (!date) throw fail(400, 'Choose the date of the class');
  const dateKey = body.date;

  // Scope: faculty request only their own classes; HOD only their department.
  if (role === 'faculty') {
    const owns = await isFacultyOfSlot(slot, req.user.identifier, college, date);
    if (!owns) throw fail(403, 'You can only request changes for classes you teach');
  } else if (role === 'hod') {
    const authority = await assertChangeAuthority(req, P.CHANGE_REVIEW);
    assertHodScope(req, slot);
    req.authority = authority;
  } else if (role === 'admin') {
    // Admin may enter a request, but it still needs HOD approval.
  } else {
    throw fail(403, 'You do not have permission to request timetable changes');
  }

  const data = validateFields({ slot, type, body, date });
  if (type !== 'Makeup' && dateKey < todayYmd()) {
    throw fail(400, 'Changes cannot be requested for a class date in the past');
  }
  if ((type === 'Rescheduled' || type === 'Makeup') && data.newDate < todayYmd()) {
    throw fail(400, 'The new class date cannot be in the past');
  }

  if (type === 'Makeup') {
    await validateMakeupLink({ slot, data, college });
  }

  if (data.substituteFacultyId) {
    const sub = await Faculty.findOne({
      facultyId: data.substituteFacultyId,
      collegeId: collegeIdQuery(college)
    }).select('facultyId name -_id').lean();
    if (!sub) throw fail(400, 'Substitute faculty not found');
    data.substituteFacultyName = sub.name;
  }

  const original = await originalSnapshot(slot, college, date);
  if (data.substituteFacultyId && original.id && data.substituteFacultyId === original.id) {
    throw fail(409, 'The original faculty cannot be their own substitute', 'SUBSTITUTE_NOT_ELIGIBLE');
  }

  await validateChangeRequest({ slot, data, type, college });

  const status = body.draft === true ? 'Draft' : 'Pending';
  const activeKey = activeKeyFor({
    type, slotId: slot._id, date: data.date, makeupForDate: data.makeupForDate
  });
  const duplicate = await TimetableChange.findOne({
    activeKey, active: { $ne: false }
  }).select('_id status').lean();
  if (duplicate) {
    throw fail(409, 'An active change request already exists for this class occurrence', 'DUPLICATE_REQUEST');
  }

  let doc;
  try {
    doc = await TimetableChange.create({
      slotId: slot._id,
      occurrenceKey: occurrenceKeyFor(slot._id, data.date),
      collegeId: college,
      courseId: slot.courseId || '',
      semesterId: slot.semesterId || '',
      date: data.date,
      type,
      status,
      active: true,
      activeKey,
      original,
      roomno: data.roomno,
      substituteFacultyId: data.substituteFacultyId,
      substituteFacultyName: data.substituteFacultyName,
      newDate: data.newDate,
      newStartTime: data.newStartTime,
      newEndTime: data.newEndTime,
      makeupForDate: data.makeupForDate,
      reason: data.reason,
      requestedBy: req.user.identifier,
      requestedByRole: role,
      createdBy: req.user.identifier,
      createdByEmployeeId: req.authority?.employeeId || null,
      updatedBy: req.user.identifier
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw fail(409, 'An active change request already exists for this class occurrence', 'DUPLICATE_REQUEST');
    }
    throw error;
  }
  const created = doc.toObject();
  await auditChange(req, {
    action: 'timetable-change-requested',
    change: created,
    fromStatus: '',
    toStatus: status,
    previousValues: null,
    updatedValues: sanitizeChangeValues(created),
    comment: `Timetable change request created (${type})`,
    reason: created.reason
  });

  if (status === 'Pending' && role !== 'hod') {
    const subject = await Subject.findOne({ subjectId: slot.subjectId }).select('name -_id').lean();
    await notifyHods({
      change: created,
      slot,
      title: `Timetable change awaiting review: ${subject?.name || slot.subjectId || 'class'}`,
      message: `${req.user.name || req.user.identifier} requested a ${type} for ${slot.subjectId} on ${created.date}. ${created.reason}`,
      createdBy: req.user.identifier
    });
  }
  return created;
}

export async function correctChangeRequest(req, id, body = {}) {
  const college = callerCollege(req);
  const change = await loadChange(id, college);
  const role = effectiveRoleOf(req);
  const isOwner = change.requestedBy === req.user.identifier;
  const slot = await loadSlot(change.slotId, college);

  if (role === 'hod') {
    assertHodScope(req, slot, change);
  } else if (role === 'faculty') {
    if (!isOwner) throw fail(403, 'You can only correct your own request');
  } else {
    throw fail(403, 'You do not have permission to correct this request');
  }
  if (!['Draft', 'Returned'].includes(change.status)) {
    throw fail(409, `Cannot correct a request in ${change.status} state`, 'INVALID_TRANSITION');
  }
  const nextType = body.type !== undefined || body.changeType !== undefined
    ? normalizeType(body.type || body.changeType)
    : change.type;
  if (!nextType) throw fail(400, 'Invalid change type');
  const merged = {
    date: body.date !== undefined ? body.date : change.date,
    type: nextType,
    roomno: body.roomno !== undefined ? body.roomno : change.roomno,
    substituteFacultyId: body.substituteFacultyId !== undefined ? body.substituteFacultyId : change.substituteFacultyId,
    newDate: body.newDate !== undefined ? body.newDate : change.newDate,
    newStartTime: body.newStartTime !== undefined ? body.newStartTime : change.newStartTime,
    newEndTime: body.newEndTime !== undefined ? body.newEndTime : change.newEndTime,
    makeupForDate: body.makeupForDate !== undefined ? body.makeupForDate : change.makeupForDate,
    reason: body.reason !== undefined ? body.reason : change.reason
  };
  const date = parseYmd(merged.date);
  if (!date) throw fail(400, 'Choose the date of the class');
  const data = validateFields({ slot, type: nextType, body: merged, date });
  if (nextType === 'Makeup') {
    await validateMakeupLink({ slot, data, college, excludeChangeId: change._id });
  }
  if (data.substituteFacultyId) {
    const sub = await Faculty.findOne({
      facultyId: data.substituteFacultyId,
      collegeId: collegeIdQuery(college)
    }).select('facultyId name -_id').lean();
    if (!sub) throw fail(400, 'Substitute faculty not found');
    data.substituteFacultyName = sub.name;
  }
  await validateChangeRequest({ slot, data, type: nextType, college, excludeChangeId: change._id });
  const activeKey = activeKeyFor({
    type: nextType, slotId: slot._id, date: data.date, makeupForDate: data.makeupForDate
  });
  const conflict = await TimetableChange.findOne({
    activeKey, active: { $ne: false }, _id: { $ne: change._id }
  }).select('_id').lean();
  if (conflict) throw fail(409, 'Another active request exists for this occurrence', 'DUPLICATE_REQUEST');
  const nextStatus = body.submit === false && change.status === 'Draft' ? 'Draft' : 'Pending';
  const update = {
    ...data,
    occurrenceKey: occurrenceKeyFor(slot._id, data.date),
    activeKey,
    active: true,
    status: nextStatus,
    updatedBy: req.user.identifier,
    reviewedBy: '',
    reviewedAt: null,
    reviewNote: ''
  };
  let doc;
  try {
    doc = await TimetableChange.findOneAndUpdate(
      { _id: change._id, status: { $in: ['Draft', 'Returned'] } },
      { $set: update },
      { new: true, runValidators: true }
    ).lean();
  } catch (error) {
    if (error?.code === 11000) {
      throw fail(409, 'Another active request exists for this occurrence', 'DUPLICATE_REQUEST');
    }
    throw error;
  }
  if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');
  await auditChange(req, {
    action: 'timetable-change-corrected',
    change: doc,
    fromStatus: change.status,
    toStatus: nextStatus,
    previousValues: sanitizeChangeValues(change),
    updatedValues: sanitizeChangeValues(doc),
    comment: 'Timetable change request corrected',
    reason: doc.reason
  });
  if (nextStatus === 'Pending' && role !== 'hod') {
    await notifyHods({
      change: doc,
      slot,
      title: 'Timetable change resubmitted for review',
      message: `${req.user.name || req.user.identifier} resubmitted a ${doc.type} request for ${slot.subjectId} on ${doc.date}.`,
      createdBy: req.user.identifier
    });
  }
  return doc;
}

export async function submitChangeRequest(req, id) {
  const college = callerCollege(req);
  const change = await loadChange(id, college);
  if (change.status !== 'Draft') {
    throw fail(409, `Cannot submit a request in ${change.status} state`, 'INVALID_TRANSITION');
  }
  const role = effectiveRoleOf(req);
  if (change.requestedBy !== req.user.identifier && role !== 'hod') {
    throw fail(403, 'You can only submit your own request');
  }
  const slot = await loadSlot(change.slotId, college);
  if (role === 'hod') assertHodScope(req, slot, change);
  await validateChangeRequest({ slot, data: change, type: change.type, college, excludeChangeId: change._id });
  const doc = await TimetableChange.findOneAndUpdate(
    { _id: change._id, status: 'Draft' },
    { $set: { status: 'Pending', updatedBy: req.user.identifier } },
    { new: true }
  ).lean();
  if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');
  await auditChange(req, {
    action: 'timetable-change-submitted',
    change: doc,
    fromStatus: 'Draft',
    toStatus: 'Pending',
    previousValues: { status: 'Draft' },
    updatedValues: { status: 'Pending' },
    comment: 'Draft submitted for HOD review'
  });
  await notifyHods({
    change: doc,
    slot,
    title: 'Timetable change submitted for review',
    message: `${req.user.name || req.user.identifier} submitted a ${doc.type} request for ${slot.subjectId} on ${doc.date}.`,
    createdBy: req.user.identifier
  });
  return doc;
}

/* ---------------- HOD review / assignment ---------------- */

export async function reviewChangeRequest(req, id, body = {}) {
  const college = callerCollege(req);
  const change = await loadChange(id, college);
  const slot = await loadSlot(change.slotId, college);
  const action = text(body.action || body.decision).toLowerCase();
  if (!['approve', 'reject', 'return'].includes(action)) {
    throw fail(400, 'Review action must be approve, reject or return');
  }
  // Step 04.5 — exact delegated permission for this change type / action.
  const permission = permissionForChangeType(change.type, action === 'approve' ? 'approve' : action);
  const authority = await assertChangeAuthority(req, permission);
  if (action === 'approve' && !authority.permissions.includes(P.CHANGE_REVIEW)) {
    // change-type approval permission is sufficient; review is not required to approve.
  }
  assertHodScope(req, slot, change);
  // Step 04.5 — self-approval prevention compares actual employee identity.
  // Role switching or a linked account cannot bypass this restriction.
  if (isSameEmployee(req, change.requestedBy, change.createdByEmployeeId)
      || (change.substituteFacultyId && isSameEmployee(req, change.substituteFacultyId))) {
    let routed = null;
    try {
      routed = await routeToAlternativeReviewer({
        req, change, slot,
        reason: `Self-approval blocked for ${action} by ${req.user.identifier}`
      });
    } catch { /* routing must not mask the restriction */ }
    throw fail(403, 'You cannot review your own timetable change request',
      'SELF_APPROVAL_BLOCKED', { routedTo: routed?.hodId || '' });
  }
  // Acting HOD assigning themselves as their own substitute.
  if (change.substituteFacultyId && await isSameEmployeeFaculty(req, change.substituteFacultyId)) {
    throw fail(403, 'You cannot assign yourself as a substitute', 'SELF_APPROVAL_BLOCKED');
  }
  const note = text(body.note || body.comment || body.reason);
  const fromStatus = change.status;
  let nextStatus;
  if (action === 'approve') {
    if (!canTransition(fromStatus, 'Approved') || fromStatus !== 'Pending') {
      throw fail(409, `Cannot approve a request in ${fromStatus} state`, 'INVALID_TRANSITION');
    }
    // Revalidate against live state at approval time.
    await validateChangeRequest({
      slot, data: change, type: change.type, college, excludeChangeId: change._id
    });
    if ((change.type === 'Cancelled' || change.type === 'Rescheduled')
        && await finalizedAttendanceExists({ slot, change, dateKey: change.date })) {
      throw fail(409, 'Attendance is already finalized for this occurrence',
        'ATTENDANCE_FINALIZED');
    }
    nextStatus = change.substituteFacultyId ? 'AwaitingSubstituteAcceptance' : 'Approved';
    if (nextStatus === 'Approved') {
      if (!canTransition(fromStatus, 'Approved')) {
        throw fail(409, `Invalid transition ${fromStatus} -> Approved`, 'INVALID_TRANSITION');
      }
    } else if (!canTransition(fromStatus, 'AwaitingSubstituteAcceptance')) {
      throw fail(409, `Invalid transition ${fromStatus} -> AwaitingSubstituteAcceptance`, 'INVALID_TRANSITION');
    }
  } else if (action === 'reject') {
    if (!canTransition(fromStatus, 'Rejected')) {
      throw fail(409, `Cannot reject a request in ${fromStatus} state`, 'INVALID_TRANSITION');
    }
    nextStatus = 'Rejected';
  } else {
    if (!canTransition(fromStatus, 'Returned')) {
      throw fail(409, `Cannot return a request in ${fromStatus} state`, 'INVALID_TRANSITION');
    }
    nextStatus = 'Returned';
  }

  const update = {
    status: nextStatus,
    reviewedBy: req.user.identifier,
    reviewedByEmployeeId: authority.employeeId || null,
    reviewedAt: new Date(),
    decisionBy: req.user.identifier,
    decisionRole: effectiveRoleOf(req),
    reviewNote: note,
    updatedBy: req.user.identifier
  };
  if (nextStatus === 'Approved') update.activatedAt = new Date();
  if (TERMINAL.has(nextStatus)) {
    update.active = false;
    update.activeKey = '';
  }
  const doc = await TimetableChange.findOneAndUpdate(
    { _id: change._id, status: fromStatus, active: { $ne: false } },
    { $set: update },
    { new: true, runValidators: true }
  ).lean();
  if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');

  await auditChange(req, {
    action: `timetable-change-${action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'returned'}`,
    change: doc,
    fromStatus,
    toStatus: nextStatus,
    previousValues: sanitizeChangeValues(change),
    updatedValues: sanitizeChangeValues(doc),
    comment: note || `HOD ${action}ed timetable change request`,
    reason: doc.reason
  });

  const subject = await Subject.findOne({ subjectId: slot.subjectId }).select('name -_id').lean();
  const subjectName = subject?.name || slot.subjectId || 'Class';
  if (nextStatus === 'AwaitingSubstituteAcceptance') {
    await notifyFacultyMember({
      facultyId: doc.substituteFacultyId,
      change: doc,
      title: `Substitution invitation: ${subjectName}`,
      message: `You are invited to take ${subjectName} on ${doc.date} (${slot.time || ''}) for ${doc.original?.facultyName || 'the original faculty'}. Please accept or decline.`,
      category: 'request',
      createdBy: req.user.identifier
    });
    await notifyFacultyMember({
      facultyId: doc.requestedBy,
      change: doc,
      title: `Substitute invited: ${subjectName}`,
      message: `${doc.substituteFacultyName || doc.substituteFacultyId} has been invited to take your class on ${doc.date}.`,
      createdBy: req.user.identifier
    });
  } else if (nextStatus === 'Approved') {
    await notifyFacultyMember({
      facultyId: doc.requestedBy,
      change: doc,
      title: `Timetable change approved: ${subjectName}`,
      message: changeSummary(slot, subjectName, doc),
      createdBy: req.user.identifier
    });
    if (doc.original?.facultyId && doc.original.facultyId !== doc.requestedBy) {
      await notifyFacultyMember({
        facultyId: doc.original.facultyId,
        change: doc,
        title: `Timetable change approved: ${subjectName}`,
        message: changeSummary(slot, subjectName, doc),
        createdBy: req.user.identifier
      });
    }
    if (doc.substituteFacultyId) {
      await notifyFacultyMember({
        facultyId: doc.substituteFacultyId,
        change: doc,
        title: `Timetable change approved: ${subjectName}`,
        message: changeSummary(slot, subjectName, doc),
        createdBy: req.user.identifier
      });
    }
    await notifyCohort({
      slot,
      change: doc,
      title: `Timetable change: ${subjectName}`,
      message: `${changeSummary(slot, subjectName, doc)} ${doc.reason}`.trim(),
      createdBy: req.user.identifier
    });
  } else {
    await notifyFacultyMember({
      facultyId: doc.requestedBy,
      change: doc,
      title: `Timetable change ${nextStatus.toLowerCase()}: ${subjectName}`,
      message: `${changeSummary(slot, subjectName, doc)} ${note}`.trim(),
      category: 'request',
      createdBy: req.user.identifier
    });
  }
  return doc;
}

export async function assignSubstitute(req, id, body = {}) {
  const college = callerCollege(req);
  const change = await loadChange(id, college);
  const slot = await loadSlot(change.slotId, college);
  const permission = change.substituteFacultyId
    ? P.CHANGE_REASSIGN_SUBSTITUTE : P.CHANGE_ASSIGN_SUBSTITUTE;
  const authority = await assertChangeAuthority(req, permission);
  assertHodScope(req, slot, change);
  if (change.status === 'Cancelled' || change.type === 'Cancelled') {
    throw fail(409, 'A cancelled class does not need a substitute', 'INVALID_TRANSITION');
  }
  if (!['Pending', 'Returned', 'AwaitingSubstituteAcceptance'].includes(change.status)) {
    throw fail(409, `Cannot assign a substitute in ${change.status} state`, 'INVALID_TRANSITION');
  }
  const substituteFacultyId = text(body.substituteFacultyId);
  if (!substituteFacultyId) throw fail(400, 'substituteFacultyId is required');
  const sub = await Faculty.findOne({
    facultyId: substituteFacultyId,
    collegeId: collegeIdQuery(college)
  }).select('facultyId name -_id').lean();
  if (!sub) throw fail(400, 'Substitute faculty not found');
  // Self-substitution prevention compares actual employee identity.
  if (await isSameEmployeeFaculty(req, substituteFacultyId)) {
    throw fail(403, 'You cannot assign yourself as your own substitute', 'SELF_APPROVAL_BLOCKED');
  }
  const nextData = {
    ...change,
    substituteFacultyId,
    substituteFacultyName: sub.name
  };
  await validateChangeRequest({
    slot, data: nextData, type: change.type === 'RoomChange' || change.type === 'Changed' ? change.type : change.type,
    college, excludeChangeId: change._id
  });
  const nextStatus = 'AwaitingSubstituteAcceptance';
  if (!canTransition(change.status, nextStatus) && change.status !== 'AwaitingSubstituteAcceptance') {
    throw fail(409, `Invalid transition ${change.status} -> ${nextStatus}`, 'INVALID_TRANSITION');
  }
  const doc = await TimetableChange.findOneAndUpdate(
    { _id: change._id, status: change.status },
    {
      $set: {
        substituteFacultyId,
        substituteFacultyName: sub.name,
        status: nextStatus,
        active: true,
        activeKey: change.activeKey || activeKeyFor({
          type: change.type, slotId: change.slotId, date: change.date, makeupForDate: change.makeupForDate
        }),
        substituteAcceptedAt: null,
        substituteRespondedAt: null,
        substituteDeclinedReason: '',
        reviewedBy: req.user.identifier,
        reviewedByEmployeeId: authority.employeeId || null,
        reviewedAt: new Date(),
        decisionBy: req.user.identifier,
        decisionRole: effectiveRoleOf(req),
        reviewNote: text(body.note || body.reason),
        updatedBy: req.user.identifier
      }
    },
    { new: true, runValidators: true }
  ).lean();
  if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');
  await auditChange(req, {
    action: 'timetable-change-substitute-assigned',
    change: doc,
    fromStatus: change.status,
    toStatus: nextStatus,
    previousValues: sanitizeChangeValues(change),
    updatedValues: sanitizeChangeValues(doc),
    comment: `Substitute assigned: ${sub.name}`,
    reason: doc.reason
  });
  const subject = await Subject.findOne({ subjectId: slot.subjectId }).select('name -_id').lean();
  await notifyFacultyMember({
    facultyId: substituteFacultyId,
    change: doc,
    title: `Substitution invitation: ${subject?.name || slot.subjectId || 'Class'}`,
    message: `You are invited to take ${subject?.name || slot.subjectId || 'this class'} on ${doc.date} (${slot.time || ''}). Please accept or decline.`,
    category: 'request',
    createdBy: req.user.identifier
  });
  return doc;
}

export async function substituteRespond(req, id, body = {}) {
  const college = callerCollege(req);
  const change = await loadChange(id, college);
  if (String(change.substituteFacultyId || '') !== String(req.user.identifier)) {
    throw fail(403, 'Only the invited substitute faculty can respond');
  }
  const decision = text(body.decision || body.action).toLowerCase();
  if (!['accept', 'decline'].includes(decision)) {
    throw fail(400, 'Decision must be accept or decline');
  }
  if (change.status !== 'AwaitingSubstituteAcceptance') {
    throw fail(409, `Cannot respond to a request in ${change.status} state`, 'INVALID_TRANSITION');
  }
  const slot = await loadSlot(change.slotId, college);
  const reason = text(body.reason || body.note);
  const now = new Date();
  if (decision === 'accept') {
    await validateChangeRequest({
      slot, data: change, type: change.type, college, excludeChangeId: change._id
    });
    const doc = await TimetableChange.findOneAndUpdate(
      { _id: change._id, status: 'AwaitingSubstituteAcceptance', substituteFacultyId: req.user.identifier },
      {
        $set: {
          status: 'Approved',
          substituteAcceptedAt: now,
          substituteRespondedAt: now,
          substituteDeclinedReason: '',
          decisionBy: req.user.identifier,
          decisionRole: 'faculty',
          activatedAt: now,
          updatedBy: req.user.identifier
        }
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');
    await auditChange(req, {
      action: 'timetable-change-substitute-accepted',
      change: doc,
      fromStatus: 'AwaitingSubstituteAcceptance',
      toStatus: 'Approved',
      previousValues: { status: 'AwaitingSubstituteAcceptance' },
      updatedValues: sanitizeChangeValues(doc),
      comment: reason || 'Substitute accepted the class',
      reason: doc.reason
    });
    const subject = await Subject.findOne({ subjectId: slot.subjectId }).select('name -_id').lean();
    const subjectName = subject?.name || slot.subjectId || 'Class';
    await notifyFacultyMember({
      facultyId: doc.requestedBy,
      change: doc,
      title: `Substitute accepted: ${subjectName}`,
      message: `${req.user.name || req.user.identifier} accepted the substitution for ${subjectName} on ${doc.date}.`,
      createdBy: req.user.identifier
    });
    if (doc.original?.facultyId) {
      await notifyFacultyMember({
        facultyId: doc.original.facultyId,
        change: doc,
        title: `Substitute accepted: ${subjectName}`,
        message: `${req.user.name || req.user.identifier} accepted the substitution for ${subjectName} on ${doc.date}.`,
        createdBy: req.user.identifier
      });
    }
    await notifyCohort({
      slot,
      change: doc,
      title: `Timetable change: ${subjectName}`,
      message: `${changeSummary(slot, subjectName, doc)} ${doc.reason}`.trim(),
      createdBy: req.user.identifier
    });
    return doc;
  }
  const doc = await TimetableChange.findOneAndUpdate(
    { _id: change._id, status: 'AwaitingSubstituteAcceptance', substituteFacultyId: req.user.identifier },
    {
      $set: {
        status: 'Returned',
        substituteRespondedAt: now,
        substituteDeclinedReason: reason || 'Declined by substitute',
        decisionBy: req.user.identifier,
        decisionRole: 'faculty',
        reviewNote: reason || 'Substitute declined',
        updatedBy: req.user.identifier
      }
    },
    { new: true, runValidators: true }
  ).lean();
  if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');
  await auditChange(req, {
    action: 'timetable-change-substitute-declined',
    change: doc,
    fromStatus: 'AwaitingSubstituteAcceptance',
    toStatus: 'Returned',
    previousValues: { status: 'AwaitingSubstituteAcceptance' },
    updatedValues: sanitizeChangeValues(doc),
    comment: reason || 'Substitute declined the class',
    reason: doc.reason
  });
  await notifyHods({
    change: doc,
    slot,
    title: 'Substitute declined timetable change',
    message: `${req.user.name || req.user.identifier} declined the substitution for ${slot.subjectId} on ${doc.date}. ${reason}`,
    createdBy: req.user.identifier
  });
  await notifyFacultyMember({
    facultyId: doc.requestedBy,
    change: doc,
    title: 'Substitute declined your class',
    message: `${req.user.name || req.user.identifier} declined the substitution for ${slot.subjectId} on ${doc.date}.`,
    category: 'request',
    createdBy: req.user.identifier
  });
  return doc;
}

/* ---------------- withdraw / reverse ---------------- */

export async function withdrawChangeRequest(req, id, body = {}) {
  const college = callerCollege(req);
  const change = await loadChange(id, college);
  const role = effectiveRoleOf(req);
  const slot = await loadSlot(change.slotId, college);
  if (role === 'hod') {
    assertHodScope(req, slot, change);
  } else if (change.requestedBy !== req.user.identifier) {
    throw fail(403, 'You can only withdraw your own request');
  }
  if (!['Draft', 'Pending', 'Returned', 'AwaitingSubstituteAcceptance'].includes(change.status)) {
    throw fail(409, `Cannot withdraw a request in ${change.status} state`, 'INVALID_TRANSITION');
  }
  const reason = text(body.reason || body.note);
  const doc = await TimetableChange.findOneAndUpdate(
    { _id: change._id, status: change.status },
    {
      $set: {
        status: 'Withdrawn',
        active: false,
        activeKey: '',
        withdrawnBy: req.user.identifier,
        withdrawnAt: new Date(),
        reviewNote: reason || change.reviewNote,
        updatedBy: req.user.identifier
      }
    },
    { new: true, runValidators: true }
  ).lean();
  if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');
  await auditChange(req, {
    action: 'timetable-change-withdrawn',
    change: doc,
    fromStatus: change.status,
    toStatus: 'Withdrawn',
    previousValues: sanitizeChangeValues(change),
    updatedValues: sanitizeChangeValues(doc),
    comment: reason || 'Request withdrawn',
    reason: doc.reason
  });
  if (change.status === 'AwaitingSubstituteAcceptance' && doc.substituteFacultyId) {
    await notifyFacultyMember({
      facultyId: doc.substituteFacultyId,
      change: doc,
      title: 'Substitution invitation withdrawn',
      message: `The substitution request for ${slot.subjectId} on ${doc.date} was withdrawn.`,
      category: 'request',
      createdBy: req.user.identifier
    });
  }
  await notifyHods({
    change: doc,
    slot,
    title: 'Timetable change withdrawn',
    message: `${req.user.name || req.user.identifier} withdrew the ${doc.type} request for ${slot.subjectId} on ${doc.date}.`,
    createdBy: req.user.identifier
  });
  return doc;
}

export async function reverseChangeRequest(req, id, body = {}) {
  const college = callerCollege(req);
  const change = await loadChange(id, college);
  const slot = await loadSlot(change.slotId, college);
  await assertChangeAuthority(req, P.CHANGE_REVERSE);
  assertHodScope(req, slot, change);
  if (isSameEmployee(req, change.requestedBy, change.createdByEmployeeId)) {
    throw fail(403, 'You cannot reverse your own change request', 'SELF_APPROVAL_BLOCKED');
  }
  if (change.status !== 'Approved') {
    throw fail(409, `Only an approved change can be reversed (current: ${change.status})`, 'INVALID_TRANSITION');
  }
  if (change.type === 'Cancelled' || change.type === 'Rescheduled') {
    const linkedMakeup = await TimetableChange.exists({
      slotId: change.slotId,
      type: 'Makeup',
      makeupForDate: change.date,
      collegeId: collegeIdQuery(college),
      $and: [effectiveChangeFilter()]
    });
    if (linkedMakeup) {
      throw fail(409, 'Reverse the linked makeup class before reversing this occurrence',
        'MAKEUP_LINKED');
    }
  }
  const reason = text(body.reason || body.note);
  if (reason.length < 3) throw fail(400, 'Please give a reason for reversing this change');
  // Protect finalized attendance: never reverse a change whose occurrence
  // already has a submitted attendance register.
  const dates = [change.date];
  if (change.newDate) dates.push(change.newDate);
  for (const dateKey of [...new Set(dates)]) {
    if (await finalizedAttendanceExists({ slot, change, dateKey })) {
      throw fail(409, 'Attendance is already finalized for this occurrence and cannot be reversed',
        'ATTENDANCE_FINALIZED');
    }
  }
  const doc = await TimetableChange.findOneAndUpdate(
    { _id: change._id, status: 'Approved' },
    {
      $set: {
        status: 'Reversed',
        active: false,
        activeKey: '',
        reversedBy: req.user.identifier,
        reversedAt: new Date(),
        reverseReason: reason,
        reviewNote: reason,
        updatedBy: req.user.identifier
      }
    },
    { new: true, runValidators: true }
  ).lean();
  if (!doc) throw fail(409, 'Request changed concurrently; please reload', 'CONCURRENT_UPDATE');
  await auditChange(req, {
    action: 'timetable-change-reversed',
    change: doc,
    fromStatus: 'Approved',
    toStatus: 'Reversed',
    previousValues: sanitizeChangeValues(change),
    updatedValues: sanitizeChangeValues(doc),
    comment: reason,
    reason
  });
  const subject = await Subject.findOne({ subjectId: slot.subjectId }).select('name -_id').lean();
  const subjectName = subject?.name || slot.subjectId || 'Class';
  await notifyFacultyMember({
    facultyId: doc.requestedBy,
    change: doc,
    title: `Timetable change reversed: ${subjectName}`,
    message: `The approved ${doc.type.toLowerCase()} for ${subjectName} on ${doc.date} was reversed. The regular class applies again. ${reason}`,
    createdBy: req.user.identifier
  });
  if (doc.original?.facultyId) {
    await notifyFacultyMember({
      facultyId: doc.original.facultyId,
      change: doc,
      title: `Timetable change reversed: ${subjectName}`,
      message: `The approved ${doc.type.toLowerCase()} for ${subjectName} on ${doc.date} was reversed. ${reason}`,
      createdBy: req.user.identifier
    });
  }
  if (doc.substituteFacultyId) {
    await notifyFacultyMember({
      facultyId: doc.substituteFacultyId,
      change: doc,
      title: `Timetable change reversed: ${subjectName}`,
      message: `The approved substitution for ${subjectName} on ${doc.date} was reversed. ${reason}`,
      createdBy: req.user.identifier
    });
  }
  await notifyCohort({
    slot,
    change: doc,
    title: `Timetable change reversed: ${subjectName}`,
    message: `The earlier change for ${subjectName} on ${doc.date} was reversed. The regular timetable applies again. ${reason}`,
    createdBy: req.user.identifier
  });
  return doc;
}

/* ---------------- preview / expiry / listing ---------------- */

export async function previewChangeRequest(req, body = {}) {
  const college = callerCollege(req);
  const role = effectiveRoleOf(req);
  const slot = await loadSlot(body.slotId, college);
  const type = normalizeType(body.type || body.changeType);
  if (!type) throw fail(400, 'Invalid change type');
  const date = parseYmd(body.date);
  if (!date) throw fail(400, 'Choose the date of the class');
  if (role === 'faculty') {
    const owns = await isFacultyOfSlot(slot, req.user.identifier, college, date);
    if (!owns) throw fail(403, 'You can only preview changes for classes you teach');
  } else if (role === 'hod') {
    assertHodScope(req, slot);
  }
  const data = validateFields({ slot, type, body, date });
  if (type === 'Makeup') {
    await validateMakeupLink({ slot, data, college });
  }
  if (data.substituteFacultyId) {
    const sub = await Faculty.findOne({
      facultyId: data.substituteFacultyId,
      collegeId: collegeIdQuery(college)
    }).select('facultyId name -_id').lean();
    if (sub) data.substituteFacultyName = sub.name;
  }
  return validateChangeRequest({ slot, data, type, college, preview: true, strictRoom: true });
}

export async function expireStaleChanges({ college = 'MAIN' } = {}) {
  const today = todayYmd();
  const stale = await TimetableChange.find({
    collegeId: collegeIdQuery(college),
    status: { $in: ['Pending', 'Returned', 'AwaitingSubstituteAcceptance'] }
  }).lean();
  const due = stale.filter((row) => {
    const effectiveDate = row.type === 'Makeup' ? (row.newDate || row.date) : row.date;
    return isYmd(effectiveDate) && effectiveDate < today;
  });
  if (!due.length) return 0;
  let expired = 0;
  for (const before of due) {
    const doc = await TimetableChange.findOneAndUpdate(
      { _id: before._id, status: before.status, active: { $ne: false } },
      { $set: { status: 'Expired', active: false, activeKey: '', expiredAt: new Date() } },
      { new: true }
    ).lean();
    if (!doc) continue;
    expired += 1;
    try {
      await AuditLog.create({
        collegeId: doc.collegeId || college || 'MAIN',
        actor: 'system', role: 'system', actingRole: 'system', effectiveRole: 'system',
        decisionBy: 'system', enteredBy: 'system',
        action: 'timetable-change-expired',
        entityType: 'TimetableChange',
        entityId: String(doc._id),
        fromStatus: before.status,
        toStatus: 'Expired',
        comment: 'Request expired after the class date passed',
        departmentId: doc.courseId || '',
        reference: String(doc._id),
        requestId: String(doc._id),
        timetableId: String(doc.slotId || ''),
        originalOccurrence: doc.occurrenceKey || occurrenceKeyFor(doc.slotId, doc.date),
        previousValues: { status: before.status, type: before.type, date: before.date },
        updatedValues: { status: 'Expired' },
        reason: doc.reason || ''
      });
    } catch (error) {
      console.error('Audit entry could not be saved:', error.message);
    }
  }
  return expired;
}

export async function enrichChanges(rows, college) {
  if (!rows.length) return [];
  const [slots] = await Promise.all([
    Timetable.find({
      _id: { $in: rows.map((r) => r.slotId).filter((id) => mongoose.isValidObjectId(id)) },
      collegeId: collegeIdQuery(college)
    }).lean()
  ]);
  const slotMap = Object.fromEntries(slots.map((s) => [String(s._id), s]));
  const subjectIds = [...new Set(slots.map((s) => s.subjectId).filter(Boolean))];
  const subjectRows = subjectIds.length
    ? await Subject.find({ subjectId: { $in: subjectIds } }).select('subjectId name -_id').lean()
    : [];
  const sMap = Object.fromEntries(subjectRows.map((s) => [s.subjectId, s.name]));
  return rows.map((r) => {
    const slot = slotMap[String(r.slotId)] || {};
    const original = r.original || {};
    return {
      ...r,
      subjectName: sMap[slot.subjectId] || slot.subjectId || '—',
      day: slot.day || original.day || '',
      time: slot.time || original.time || '',
      section: slot.section || original.section || '',
      labGroup: slot.labGroup || original.labGroup || '',
      originalRoom: slot.roomno || original.roomno || '',
      originalFacultyName: original.facultyName || '',
      originalFacultyId: original.facultyId || slot.facultyId || '',
      effective: isEffectiveChange(r)
    };
  });
}

export async function listChanges(req, query = {}, { mode = 'staff' } = {}) {
  const college = callerCollege(req);
  const role = effectiveRoleOf(req);
  await expireStaleChanges({ college });
  const filter = { collegeId: collegeIdQuery(college) };
  if (role === 'hod' && mode !== 'admin') {
    if (!req.user?.departmentId) return { rows: [], total: 0 };
    filter.courseId = req.user.departmentId;
  } else if (role === 'faculty') {
    const scope = text(query.scope);
    if (scope === 'invitations') filter.substituteFacultyId = req.user.identifier;
    else if (scope === 'mine') filter.requestedBy = req.user.identifier;
    else filter.$or = [{ requestedBy: req.user.identifier }, { substituteFacultyId: req.user.identifier }];
  } else if (role === 'admin' && mode !== 'admin') {
    // Admin read-only college view.
  } else if (role === 'dean') {
    // Dean read-only within the departments of their authorized school.
    const allowedDepartments = await deanCourseIds(req, college);
    const wanted = text(query.departmentId);
    filter.courseId = { $in: wanted
      ? allowedDepartments.filter((id) => id === wanted)
      : allowedDepartments };
  }
  if (query.status) {
    const statuses = text(query.status).split(',').map((s) => s.trim()).filter(Boolean);
    filter.status = statuses.length > 1 ? { $in: statuses } : statuses[0];
  }
  if (query.type) {
    const types = text(query.type).split(',').map((s) => s.trim()).filter(Boolean);
    filter.type = types.length > 1 ? { $in: types } : types[0];
  }
  if (query.slotId && mongoose.isValidObjectId(query.slotId)) filter.slotId = query.slotId;
  if (query.requestedBy) filter.requestedBy = text(query.requestedBy);
  if (query.substituteFacultyId) filter.substituteFacultyId = text(query.substituteFacultyId);
  if (query.departmentId && role === 'admin') filter.courseId = text(query.departmentId);
  if (isYmd(query.from) || isYmd(query.to)) {
    filter.date = {};
    if (isYmd(query.from)) filter.date.$gte = query.from;
    if (isYmd(query.to)) filter.date.$lte = query.to;
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(text(query.search)), 'i');
    filter.$and = [...(filter.$and || []), {
      $or: [{ reason: rx }, { substituteFacultyName: rx }, { type: rx }, { status: rx }]
    }];
  }
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 100));
  const [rows, total] = await Promise.all([
    TimetableChange.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    TimetableChange.countDocuments(filter)
  ]);
  return { rows: await enrichChanges(rows, college), total, page, limit };
}

export async function studentVisibleChanges(req, query = {}) {
  const college = callerCollege(req);
  const student = await Student.findOne({
    rollno: req.user.identifier,
    collegeId: collegeIdQuery(college)
  }).select('semesterId section labGroup batchId programmeApprovalId -_id').lean();
  if (!student) return [];
  const from = isYmd(query.from) ? query.from : todayYmd();
  const to = isYmd(query.to) ? query.to : '';
  const slots = await Timetable.find({
    semesterId: student.semesterId,
    status: 'Approved',
    publishedAt: { $ne: null },
    collegeId: collegeIdQuery(college)
  }).lean();
  const { slotAppliesTo } = await import('../services/effectiveTimetable.js');
  let mine = slots.filter((slot) => slotAppliesTo(slot, student));
  if (!mine.length) return [];
  // Electives are only visible to students with an approved registration.
  const subjects = await Subject.find({ semesterId: student.semesterId })
    .select('subjectId type -_id').lean();
  const electiveIds = new Set(subjects.filter((s) => s.type === 'Elective').map((s) => s.subjectId));
  if (electiveIds.size && mine.some((s) => electiveIds.has(s.subjectId))) {
    const approved = await ElectiveRegistration.find({
      rollno: req.user.identifier,
      semesterId: student.semesterId,
      status: 'Approved'
    }).select('subjectId -_id').lean();
    const allowed = new Set(approved.map((r) => r.subjectId));
    mine = mine.filter((slot) => !electiveIds.has(slot.subjectId) || allowed.has(slot.subjectId));
  }
  if (!mine.length) return [];
  const slotIds = mine.map((s) => s._id);
  const filter = {
    slotId: { $in: slotIds },
    collegeId: collegeIdQuery(college),
    $and: [effectiveChangeFilter()]
  };
  // ?id= opens one change from a notification, whatever its date: a link to a
  // change that has already happened must still show it.
  const byId = query.id && mongoose.isValidObjectId(String(query.id)) ? String(query.id) : '';
  if (byId) filter._id = byId;
  const range = {};
  if (from && !byId) range.$gte = from;
  if (to && !byId) range.$lte = to;
  if (Object.keys(range).length) {
    // A rescheduled/makeup occurrence belongs to the window by its new date.
    filter.$or = [{ date: range }, { newDate: range }];
  }
  const rows = await TimetableChange.find(filter).sort({ date: 1 }).limit(200).lean();
  const enriched = await enrichChanges(rows, college);
  // Only effective published changes and public-safe fields; no internal
  // requester/reviewer notes or private workflow data.
  return enriched.map((r) => ({
    _id: r._id,
    slotId: r.slotId,
    type: r.type,
    status: r.status,
    date: r.date,
    subjectId: r.original?.subjectId || '',
    subjectName: r.subjectName,
    day: r.day,
    time: r.time,
    section: r.section,
    labGroup: r.labGroup,
    roomno: r.roomno,
    substituteFacultyName: r.substituteFacultyName,
    newDate: r.newDate,
    newStartTime: r.newStartTime,
    newEndTime: r.newEndTime,
    makeupForDate: r.makeupForDate,
    reason: r.reason,
    originalRoom: r.originalRoom,
    originalFacultyName: r.originalFacultyName,
    occurrenceKey: r.occurrenceKey,
    activatedAt: r.activatedAt,
    createdAt: r.createdAt
  }));
}

export { fail };

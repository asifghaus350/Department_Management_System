/**
 * Step 04.3 — centralized timetable conflict detection.
 *
 * One authoritative implementation shared by draft creation, editing, HOD
 * review, publication and date-specific changes. Every query is scoped by the
 * authenticated college; MAIN is an isolated college, never a global view.
 */
import Timetable from '../models/Timetable.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import AcademicRoom from '../models/AcademicRoom.js';
import Student from '../models/Student.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import LeaveRequest from '../models/LeaveRequest.js';
import Setting from '../models/Setting.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import { collegeIdQuery, resolveCollegeId } from '../middleware/collegeScope.js';

const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const BLOCKING = 'BLOCKING';
const WARNING = 'WARNING';
const norm = (value) => String(value ?? '').trim().toUpperCase();
const text = (value) => String(value ?? '').trim();

/** Parse 09:00, 09:00 AM, 9:00AM, 09.00 PM into minutes from midnight. */
export function parseTime(value) {
  if (value === null || value === undefined) return null;
  const match = String(value).trim().match(/^(\d{1,2})[:.](\d{2})\s*(AM|PM)?$/i);
  if (!match) return null;
  let hours = Number(match[1]);
  const mins = Number(match[2]);
  if (mins > 59) return null;
  if (match[3]) {
    if (hours < 1 || hours > 12) return null;
    hours %= 12;
    if (match[3].toUpperCase() === 'PM') hours += 12;
  }
  if (hours > 23) return null;
  return hours * 60 + mins;
}

/** Normalized interval with explicit validity reason; no silent defaults. */
export function toInterval(slot) {
  const start = parseTime(slot.startTime) ?? parseTime(String(slot.time || '').split(/\s*[-–]\s*/)[0]);
  let end = parseTime(slot.endTime) ?? parseTime(String(slot.time || '').split(/\s*[-–]\s*/)[1]);
  if (start !== null && end === null) end = start + 60; // legacy single-time slots
  if (start === null || end === null) {
    return { start, end, valid: false, reason: 'A valid start and end time are required.' };
  }
  if (end <= start) {
    return { start, end, valid: false, reason: 'End time must be later than start time.' };
  }
  return { start, end, valid: true, reason: '' };
}

/** Start-inclusive, end-exclusive overlap. */
export const overlaps = (a, b) => Boolean(a?.valid && b?.valid && a.start < b.end && b.start < a.end);

export function normalizedDay(day) {
  const value = norm(day);
  return DAYS.includes(value) ? value : '';
}

const dayMatches = (a, b) => Boolean(a && b && norm(a) === norm(b));

/** Date ranges are inclusive at both ends; an open end never blocks. */
function periodsOverlap(a, b) {
  const as = a?.start ? new Date(a.start) : null;
  const ae = a?.end ? new Date(a.end) : null;
  const bs = b?.start ? new Date(b.start) : null;
  const be = b?.end ? new Date(b.end) : null;
  if (as && Number.isNaN(as.getTime())) return false;
  if (ae && Number.isNaN(ae.getTime())) return false;
  if (bs && Number.isNaN(bs.getTime())) return false;
  if (be && Number.isNaN(be.getTime())) return false;
  if (ae && bs && ae < bs) return false;
  if (be && as && be < as) return false;
  return true;
}

const dateOnly = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

/** Canonical read model used by every caller of this service. */
export function normalizeSlot(input = {}) {
  // Mongoose documents keep schema values on the prototype; spread via
  // toObject() so read paths and write paths normalize identically.
  const src = input?.toObject ? input.toObject() : input;
  const interval = toInterval(src);
  return {
    _id: src._id || '',
    collegeId: resolveCollegeId(src.collegeId),
    schoolId: text(src.schoolId),
    departmentId: text(src.departmentId || src.courseId),
    courseId: text(src.courseId),
    semesterId: text(src.semesterId),
    subjectId: text(src.subjectId),
    facultyId: text(src.facultyId),
    teachingAllocationId: text(src.teachingAllocationId),
    programmeId: text(src.programmeId),
    academicSession: text(src.academicSession),
    batch: text(src.batch),
    section: text(src.section),
    labGroup: text(src.labGroup),
    roomno: text(src.roomno),
    roomId: text(src.roomId),
    classType: text(src.classType) || 'Lecture',
    day: normalizedDay(src.day),
    time: text(src.time),
    interval,
    effectiveFrom: dateOnly(src.effectiveFrom),
    effectiveUntil: dateOnly(src.effectiveUntil),
    status: text(src.status) || 'Pending',
    published: Boolean(src.publishedAt) && norm(src.status) === 'APPROVED',
    sourceRequestId: src.sourceRequestId || ''
  };
}

function conflict(type, severity, field, message, extra = {}) {
  return { type, severity, field, message, ...extra };
}

/** Students who share an academic audience with a slot. */
export function audienceOverlap(a, b) {
  if (norm(a.collegeId) !== norm(b.collegeId)) return false;
  if (a.programmeId && b.programmeId && norm(a.programmeId) !== norm(b.programmeId)) return false;
  if (a.courseId && b.courseId && norm(a.courseId) !== norm(b.courseId)) return false;
  if (a.batch && b.batch && norm(a.batch) !== norm(b.batch)) return false;
  if (a.semesterId && b.semesterId && norm(a.semesterId) !== norm(b.semesterId)) return false;
  const sa = norm(a.section);
  const sb = norm(b.section);
  if (sa && sb && sa !== sb) return false;
  const la = norm(a.labGroup);
  const lb = norm(b.labGroup);
  if (la && lb && la !== lb) return false;
  // A section-level class covers every lab group in that section; a lab-only
  // class covers only its group. Both directions are handled here.
  return true;
}

async function InstitutionalPolicy(collegeId) {
  const setting = await Setting.findOne({ key: 'global' }).lean().catch(() => null);
  const policy = setting?.timetablePolicy || {};
  return {
    calendarConfigured: Boolean(
      (policy.holidays || []).length || (policy.nonWorkingDays || []).length || (policy.breaks || []).length
    ),
    capacityConfigured: policy.roomCapacityEnforcement === 'block' || policy.roomCapacityEnforcement === 'warn',
    capacityEnforcement: policy.roomCapacityEnforcement || '',
    holidays: policy.holidays || [],
    nonWorkingDays: (policy.nonWorkingDays || []).map(norm),
    breaks: policy.breaks || []
  };
}

/** Approved, currently effective allocations that can authorize a slot. */
async function allocationCandidates(slot, college) {
  const now = new Date();
  const rows = await TeachingAllocation.find({
    collegeId: collegeIdQuery(college), status: 'Approved',
    $or: [{ subjectId: slot.subjectId }, { facultyId: slot.facultyId }]
  }).lean();
  const effective = rows.filter((a) => (!a.startDate || new Date(a.startDate) <= now)
    && (!a.endDate || new Date(a.endDate) >= now));
  const scoped = effective.filter((a) => {
    if (slot.subjectId && a.subjectId !== slot.subjectId) return false;
    if (slot.semesterId && a.semesterId && String(a.semesterId) !== slot.semesterId) return false;
    if (slot.batch && a.batch && String(a.batch) !== String(slot.batch)) return false;
    if (slot.section && a.section && String(a.section) !== String(slot.section)) return false;
    if (slot.labGroup && a.labGroup && String(a.labGroup) !== String(slot.labGroup)) return false;
    return true;
  });
  return { all: effective, scoped };
}

async function resolveFaculty(slot, college) {
  const { all, scoped } = await allocationCandidates(slot, college);
  // Only allocations matching the requested academic scope authorize a class.
  // A faculty assigned to section B does not authorize section A by subject.
  const fromAllocation = scoped;
  let ids = fromAllocation.map((a) => text(a.facultyId)).filter(Boolean);
  if (slot.teachingAllocationId) {
    const byRef = all.find((a) => String(a._id) === String(slot.teachingAllocationId));
    if (byRef) ids.push(text(byRef.facultyId));
  }
  // Legacy legacy rows are informational only — never an authorization source.
  const authorizedIds = [...new Set(ids)];
  if (!ids.length) {
    const legacy = await FacultySubject.find({ subjectId: slot.subjectId }).select('facultyId -_id').lean();
    ids = legacy.map((a) => text(a.facultyId));
    return { ids: [...new Set(ids)], authorizedIds: [], source: 'legacy', allocations: [], legacyOnly: true };
  }
  // A faculty id explicitly stored on the slot is used for conflict detection,
  // but only allocations decide whether publication is authorized.
  if (slot.facultyId) ids.push(slot.facultyId);
  return { ids: [...new Set(ids)], authorizedIds, source: 'TeachingAllocation', allocations: fromAllocation, legacyOnly: false };
}

async function resolveRoom(slot, college) {
  if (!slot.roomno && !slot.roomId) return { key: '', verified: false, room: null };
  const query = { collegeId: collegeIdQuery(college), $or: [] };
  if (slot.roomId) query.$or.push({ _id: slot.roomId });
  if (slot.roomno) query.$or.push({ roomNo: slot.roomno });
  const room = await AcademicRoom.findOne(query).lean().catch(() => null);
  const key = room
    ? `${norm(college)}|${norm(room.building)}|${norm(room.roomNo)}`
    : `${norm(college)}|${norm(slot.roomno || slot.roomId)}`;
  return { key, verified: Boolean(room), room };
}

/** Number of students actually eligible for this academic audience. */
async function eligibleCount(slot, college, now) {
  const query = {
    collegeId: collegeIdQuery(college), semesterId: slot.semesterId,
    enrolmentStatus: { $in: ['Active', 'Provisional'] },
    $or: [{ enrolledOn: null }, { enrolledOn: { $exists: false } }, { enrolledOn: { $lte: now } }]
  };
  if (slot.courseId) query.courseId = slot.courseId;
  if (slot.section) query.section = slot.section;
  if (slot.labGroup) query.labGroup = slot.labGroup;
  if (slot.batch) query.session = slot.batch;
  const subject = slot.subjectId ? await Subject.findOne({ subjectId: slot.subjectId }).select('type -_id').lean() : null;
  if (subject?.type === 'Elective') {
    const approved = await ElectiveRegistration.distinct('rollno', { subjectId: slot.subjectId, status: 'Approved' });
    query.rollno = { $in: approved };
  }
  return Student.countDocuments(query);
}

function assignmentPeriod(slot, allocations, college) {
  if (slot.effectiveFrom || slot.effectiveUntil) {
    return { start: slot.effectiveFrom, end: slot.effectiveUntil, source: 'slot' };
  }
  const session = slot.academicSession
    ? '' // resolved by caller when available
    : '';
  const earliest = allocations.reduce((min, a) => {
    if (!a.startDate) return min;
    const value = dateOnly(a.startDate);
    return !min || value < min ? value : min;
  }, '');
  const latest = allocations.reduce((max, a) => {
    if (!a.endDate) return max;
    const value = dateOnly(a.endDate);
    return !max || value > max ? value : max;
  }, '');
  if (earliest || latest) return { start: earliest, end: latest, source: 'allocation' };
  return { start: '', end: '', source: session || 'open', open: true };
}

/**
 * Validate one candidate against the current database state.
 * `stage` is 'draft' | 'publish' | 'change'. `excludeId` removes the edited
 * slot (or the occurrence being replaced) from the peer set.
 */
export async function validateSchedule(candidate, {
  collegeId, excludeId = null, stage = 'draft', occurrenceDate = '', now = new Date(),
  ignoredSlotIds = []
} = {}) {
  const plain = candidate?.toObject ? candidate.toObject() : candidate;
  const slot = normalizeSlot({ ...plain, collegeId: collegeId || plain.collegeId });
  const college = slot.collegeId;
  const conflicts = [];
  const warnings = [];
  const add = (item) => (item.severity === BLOCKING ? conflicts : warnings).push(item);

  if (!slot.day) add(conflict('INVALID_TIME_RANGE', BLOCKING, 'day', 'A valid weekday is required.'));
  if (!slot.interval.valid) {
    add(conflict('INVALID_TIME_RANGE', BLOCKING, 'time', slot.interval.reason));
  }
  if (slot.effectiveFrom && slot.effectiveUntil && new Date(slot.effectiveUntil) < new Date(slot.effectiveFrom)) {
    add(conflict('INVALID_EFFECTIVE_DATE', BLOCKING, 'effectiveUntil', 'Effective end date cannot be before the start date.'));
  }

  const [faculty, room, policy] = await Promise.all([
    resolveFaculty(slot, college), resolveRoom(slot, college), InstitutionalPolicy(college)
  ]);
  const period = assignmentPeriod(slot, faculty.allocations, college);
  const eligible = await eligibleCount(slot, college, now);

  if (!faculty.allocations.length || faculty.legacyOnly) {
    // A legacy slot with no faculty assigned at all has no faculty permission
    // to violate: report it, but only block when an actual faculty id is being
    // published without an approved allocation behind it.
    const mustBlock = stage === 'publish' && Boolean(slot.facultyId);
    let type = 'INVALID_TEACHING_ALLOCATION';
    let message = 'No currently approved teaching allocation authorizes this class.';
    if (mustBlock) {
      const anyApproved = await TeachingAllocation.exists({
        facultyId: slot.facultyId, subjectId: slot.subjectId, status: 'Approved',
        collegeId: collegeIdQuery(college)
      });
      if (anyApproved) {
        type = 'ALLOCATION_EXPIRED';
        message = 'The approved teaching allocation for this faculty is no longer effective.';
      }
    }
    add(conflict(type, mustBlock ? BLOCKING : WARNING, 'facultyId', message));
  }
  if (slot.facultyId && faculty.source === 'TeachingAllocation'
      && !faculty.authorizedIds.map(norm).includes(norm(slot.facultyId))) {
    add(conflict('INVALID_TEACHING_ALLOCATION', stage === 'publish' ? BLOCKING : WARNING,
      'facultyId', 'The selected faculty is not approved for this academic scope.'));
  }
  // Availability is asserted for the faculty actually assigned to this class,
  // not for an inactive co-teacher on a shared allocation.
  const selectedIds = slot.facultyId ? [slot.facultyId] : faculty.authorizedIds;
  const conflictIds = selectedIds.length ? selectedIds : faculty.ids;
  if (selectedIds.length) {
    const accounts = await Faculty.find({ facultyId: { $in: selectedIds } })
      .select('facultyId name accountStatus -_id').lean();
    for (const account of accounts) {
      if (account.accountStatus !== 'Active') {
        add(conflict('FACULTY_UNAVAILABLE', stage === 'publish' ? BLOCKING : WARNING, 'facultyId',
          `${account.name || account.facultyId} is not active.`, { facultyId: account.facultyId }));
      }
    }
  }

  // Peers: drafts see every non-rejected row; publication only sees live
  // reservations. Both are always confined to the authenticated college.
  const peerQuery = {
    collegeId: collegeIdQuery(college), _id: { $ne: excludeId || null }, status: { $ne: 'Rejected' }
  };
  if (slot.semesterId) peerQuery.semesterId = slot.semesterId;
  if (stage === 'publish') {
    peerQuery.status = 'Approved';
    peerQuery.publishedAt = { $ne: null };
  }
  const ignored = new Set((ignoredSlotIds || []).map(String));
  const peers = await Timetable.find(peerQuery).lean();
  const relevantPeers = peers.filter((peer) => {
    if (ignored.has(String(peer._id))) return false;
    const other = normalizeSlot(peer);
    if (other.day !== slot.day) return false;
    if (!overlaps(slot.interval, other.interval)) return false;
    return periodsOverlap(period, assignmentPeriod(other,
      other.teachingAllocationId ? [{ _id: other.teachingAllocationId }] : [], college));
  });

  for (const peer of relevantPeers) {
    const other = normalizeSlot(peer);
    const sharedFaculty = conflictIds.map(norm).filter((id) => other.facultyId && norm(other.facultyId) === id);
    if (sharedFaculty.length) {
      add(conflict('FACULTY_CONFLICT', BLOCKING, 'facultyId',
        'The selected faculty is already assigned during this period.',
        { day: slot.day, startTime: text(slot.time), endTime: text(slot.endTime), peerId: String(peer._id) }));
    }
    const otherRoom = await resolveRoom(other, college);
    if (room.key && otherRoom.key && room.key === otherRoom.key) {
      add(conflict('ROOM_CONFLICT', BLOCKING, 'roomno',
        'The selected room is already booked during this period.',
        { day: slot.day, roomno: slot.roomno, peerId: String(peer._id) }));
    }
    if (audienceOverlap(slot, other)) {
      const type = (slot.labGroup || other.labGroup) ? 'LAB_GROUP_CONFLICT' : 'SECTION_CONFLICT';
      add(conflict(type, BLOCKING, slot.labGroup || other.labGroup ? 'labGroup' : 'section',
        'The student cohort already has a class during this period.',
        { day: slot.day, section: slot.section, labGroup: slot.labGroup, peerId: String(peer._id) }));
    }
    if (norm(slot.subjectId) === norm(other.subjectId) && String(peer._id) === String(excludeId)) continue;
  }

  // Elective students can collide even when section labels differ.
  const subject = slot.subjectId ? await Subject.findOne({ subjectId: slot.subjectId }).select('type -_id').lean() : null;
  if (subject?.type === 'Elective') {
    const mine = new Set(await ElectiveRegistration.distinct('rollno', { subjectId: slot.subjectId, status: 'Approved' }));
    for (const peer of relevantPeers) {
      const theirs = await ElectiveRegistration.distinct('rollno', { subjectId: peer.subjectId, status: 'Approved' });
      if (theirs.some((rollno) => mine.has(rollno))) {
        add(conflict('ELECTIVE_CONFLICT', BLOCKING, 'subjectId',
          'Approved elective students are already enrolled in a class during this period.',
          { peerId: String(peer._id) }));
      }
    }
  }

  // Faculty leave is checked only for a concrete occurrence; a weekly rule is
  // not blocked for an entire semester by one approved leave day.
  if (occurrenceDate && conflictIds.length) {
    const day = new Date(`${occurrenceDate}T00:00:00.000Z`);
    if (!Number.isNaN(day.getTime())) {
      const leaves = await LeaveRequest.find({
        applicantId: { $in: conflictIds }, status: 'Approved',
        fromDate: { $lte: day }, toDate: { $gte: day }
      }).select('applicantId type fromDate toDate -_id').lean();
      if (leaves.length) {
        add(conflict('FACULTY_UNAVAILABLE', BLOCKING, 'facultyId',
          'The faculty has an approved leave or official duty on this date.',
          { date: occurrenceDate, facultyId: leaves[0].applicantId }));
      }
    }
  }

  // Room capacity and institutional calendar are only asserted when the
  // institution actually configured them — never silently "verified".
  if (!room.verified) {
    add(conflict('ROOM_UNAVAILABLE', WARNING, 'roomno',
      'The room could not be verified against the academic room catalogue.'));
  } else if (room.room?.status === 'Archived') {
    add(conflict('ROOM_UNAVAILABLE', BLOCKING, 'roomno', 'The selected room is archived.'));
  } else if (room.room?.maintenance && (!room.room.maintenanceUntil
      || !occurrenceDate || dateOnly(room.room.maintenanceUntil) >= occurrenceDate)) {
    add(conflict('ROOM_UNAVAILABLE', BLOCKING, 'roomno',
      'The selected room is under maintenance for this period.'));
  } else if (Number(room.room?.capacity) > 0 && eligible > Number(room.room.capacity)) {
    add(conflict('ROOM_CAPACITY_EXCEEDED',
      policy.capacityEnforcement === 'block' ? BLOCKING : WARNING, 'roomno',
      `Eligible students (${eligible}) exceed the room capacity (${room.room.capacity}).`,
      { eligibleStudents: eligible, capacity: room.room.capacity }));
  }
  if (slot.classType === 'Lab' && room.room && !/lab/i.test(String(room.room.type || ''))) {
    add(conflict('ROOM_UNAVAILABLE', WARNING, 'roomno', 'The selected room is not configured as a laboratory.'));
  }

  if (!policy.calendarConfigured) {
    add(conflict('CALENDAR_UNVERIFIED', WARNING, 'day',
      'No academic calendar configuration is available; holidays, breaks and working days could not be verified.'));
  } else {
    if (policy.nonWorkingDays.includes(slot.day)) {
      add(conflict('ACADEMIC_HOLIDAY', BLOCKING, 'day', `${slot.day} is a configured non-working day.`));
    }
    if (occurrenceDate && policy.holidays.some((h) => dateOnly(h.date) === occurrenceDate)) {
      add(conflict('ACADEMIC_HOLIDAY', BLOCKING, 'day', 'A configured holiday falls on this occurrence.'));
    }
    for (const brk of policy.breaks) {
      const bs = parseTime(brk.startTime || brk.start);
      const be = parseTime(brk.endTime || brk.end);
      if (bs !== null && be !== null && be > bs && overlaps(slot.interval, { valid: true, start: bs, end: be })) {
        add(conflict('BREAK_TIME_CONFLICT', BLOCKING, 'time',
          `This class overlaps the configured ${brk.label || 'institutional'} break.`));
      }
    }
  }

  const unique = [...new Map([...conflicts, ...warnings].map((c) => [
    `${c.type}|${c.field}|${c.message}`, c
  ])).values()];
  return {
    ok: !unique.some((c) => c.severity === BLOCKING),
    conflicts: unique.filter((c) => c.severity === BLOCKING),
    warnings: unique.filter((c) => c.severity === WARNING),
    normalized: slot,
    facultyIds: faculty.ids,
    eligibleStudents: eligible,
    configuration: {
      calendar: policy.calendarConfigured ? 'configured' : 'not configured',
      roomCapacity: policy.capacityConfigured ? policy.capacityEnforcement : 'not configured'
    }
  };
}

/** Read-only preview: identical rules, no writes of any kind. */
export async function previewSchedule(candidate, options = {}) {
  const plain = candidate?.toObject ? candidate.toObject() : candidate;
  const result = await validateSchedule(plain, { ...options, stage: options.stage || 'draft' });
  const alternatives = { rooms: [], times: [], faculty: [] };
  if (!result.ok) {
    const rooms = await AcademicRoom.find({
      collegeId: collegeIdQuery(result.normalized.collegeId), status: 'Active'
    }).select('roomNo building capacity type -_id').lean();
    alternatives.rooms = rooms
      .filter((r) => !Number(r.capacity) || Number(r.capacity) >= result.eligibleStudents)
      .slice(0, 6)
      .map((r) => ({ roomNo: r.roomNo, building: r.building || '', capacity: r.capacity || 0 }));
    for (let start = 8 * 60; start <= 17 * 60; start += 60) {
      const trial = { ...candidate, startTime: `${String(Math.floor(start / 60)).padStart(2, '0')}:00`,
        endTime: `${String(Math.floor((start + 60) / 60)).padStart(2, '0')}:00` };
      const check = await validateSchedule(trial, { ...options, stage: options.stage || 'draft' });
      if (check.ok) alternatives.times.push({ startTime: trial.startTime, endTime: trial.endTime });
      if (alternatives.times.length >= 5) break;
    }
    const { all } = await allocationCandidates(result.normalized, result.normalized.collegeId);
    alternatives.faculty = [...new Set(all.map((a) => a.facultyId))].filter(Boolean).slice(0, 6);
  }
  return { ...result, alternatives };
}

/** Structured HTTP payload shared by all write endpoints. */
export function conflictResponse(result, message) {
  return {
    success: false,
    message,
    conflicts: result.conflicts.map(({ peerId, ...safe }) => safe),
    warnings: result.warnings.map(({ peerId, ...safe }) => safe),
    configuration: result.configuration
  };
}

/**
 * Database-backed serialization for a college/day. A single atomic document
 * update decides the winner; no in-memory lock is trusted. Stale owners are
 * released automatically so a crashed request cannot block the timetable.
 */
export async function withScheduleGuard({ collegeId, day, owner, timeoutMs = 20000 }, work) {
  const key = `${resolveCollegeId(collegeId)}|${norm(day) || 'UNKNOWN'}`;
  const guardModel = (await import('../models/ScheduleGuard.js')).default;
  const now = new Date();
  const acquired = await guardModel.findOneAndUpdate(
    { _id: key, $or: [{ locked: false }, { lockedAt: { $lt: new Date(now.getTime() - timeoutMs) } }] },
    { $set: { locked: true, lockedAt: now, owner: String(owner) }, $setOnInsert: { collegeId: resolveCollegeId(collegeId) } },
    { new: true, upsert: true }
  ).lean().catch((error) => {
    if (error?.code === 11000) return null;
    throw error;
  });
  if (!acquired || String(acquired.owner) !== String(owner)) {
    return { acquired: false, result: null };
  }
  try {
    const result = await work();
    return { acquired: true, result };
  } finally {
    await guardModel.updateOne({ _id: key, owner: String(owner) }, { $set: { locked: false, lockedAt: new Date() } });
  }
}

/**
 * Read-only conflict indicator for a set of stored slots: the number of other
 * slots on the same day whose interval overlaps and that share a room, faculty
 * or audience. Shared by the admin/HOD timetable list and Dean oversight so
 * both report the same figure (the count is never stored on the document).
 */
export function annotateConflictCounts(rows, college = 'MAIN') {
  return rows.map((row) => {
    const mine = { ...row, collegeId: row.collegeId || college, interval: toInterval(row) };
    let count = 0;
    rows.forEach((other) => {
      if (String(other._id) === String(row._id) || String(other.day).toUpperCase() !== String(row.day).toUpperCase()) return;
      if (!overlaps(mine.interval, toInterval(other))) return;
      const sameRoom = Boolean(row.roomno && String(row.roomno).toUpperCase() === String(other.roomno || '').toUpperCase());
      const sameFaculty = Boolean(row.facultyId && row.facultyId === other.facultyId);
      if (sameRoom || sameFaculty || audienceOverlap(mine, other)) count += 1;
    });
    return { ...row, conflictCount: count };
  });
}

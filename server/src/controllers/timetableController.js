import Timetable from '../models/Timetable.js';
import FacultySubject from '../models/FacultySubject.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Student from '../models/Student.js';
import Course from '../models/Course.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { collegeIdQuery, collegeOwns, resolveCollegeId } from '../middleware/collegeScope.js';
import { slotAppliesTo, buildSchedule, effectiveChangeFilter, ymd } from '../utils/schedule.js';
import TimetableChange from '../models/TimetableChange.js';
import { recordAuthority } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';
import { validateSchedule, previewSchedule, conflictResponse, toInterval, overlaps, audienceOverlap } from '../services/timetableConflictService.js';

const DAY_ORDER = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

// A timetable is live only when it is Approved and has a publication timestamp.
const PUBLISHED = { status: 'Approved', publishedAt: { $ne: null } };

const callerCollege = (req) => resolveCollegeId(req.collegeId ?? req.user?.collegeId);

// Approved allocation scope for a faculty member in their own college. Used by
// both the dedicated faculty timetable and the generic timetable endpoint so
// the generic list cannot bypass publication/allocation restrictions.
async function facultyTimetableScope(req) {
  const college = callerCollege(req);
  const [allotments, allocations] = await Promise.all([
    FacultySubject.find({ facultyId: req.user.identifier })
      .select('subjectId semesterId -_id').lean(),
    TeachingAllocation.find({
      facultyId: req.user.identifier,
      status: 'Approved',
      collegeId: collegeIdQuery(college)
    }).select('subjectId semesterId section labGroup batch -_id').lean()
  ]);
  const subjectIds = [...new Set([...allotments, ...allocations]
    .map((a) => a.subjectId).filter(Boolean))];
  const same = (a, b) => Boolean(String(a || '').trim())
    && String(a).trim().toUpperCase() === String(b || '').trim().toUpperCase();
  const applies = (slot) => {
    const subjectId = slot.subjectId;
    if (!subjectId) return false;
    // Legacy subject allotments carry no section/batch scope. When they do
    // carry a semester, it must match the slot.
    if (allotments.some((a) => a.subjectId === subjectId
      && (!a.semesterId || String(a.semesterId) === String(slot.semesterId)))) return true;
    return allocations.some((a) => {
      if (a.subjectId !== subjectId) return false;
      if (a.semesterId && String(a.semesterId) !== String(slot.semesterId)) return false;
      // A class with no section / lab group / batch applies to every scope;
      // otherwise the approved allocation must match the slot's scope.
      if (a.section && slot.section && !same(a.section, slot.section)) return false;
      if (a.labGroup && slot.labGroup && !same(a.labGroup, slot.labGroup)) return false;
      if (a.labGroup && !slot.labGroup) return false;
      if (a.batch && slot.batch && !same(a.batch, slot.batch)) return false;
      if (a.batch && !slot.batch) return false;
      return true;
    });
  };
  return { subjectIds, applies };
}

/**
 * Resolve the institutional college of a semester/course pair and verify it
 * belongs to the caller. Legacy records without a collegeId count as MAIN.
 * The subject must exist and belong to the selected semester.
 */
async function resolveSlotCollege(callerCollegeId, { semesterId, courseId, subjectId }) {
  const subjectKey = String(subjectId || '').trim();
  const [semester, providedCourse, subject] = await Promise.all([
    semesterId ? Semester.findOne({ semesterId: String(semesterId).trim() }).select('semesterId courseId -_id').lean() : null,
    courseId ? Course.findOne({ courseId: String(courseId).trim() }).select('courseId collegeId -_id').lean() : null,
    subjectKey ? Subject.findOne({ subjectId: subjectKey }).select('subjectId semesterId -_id').lean() : null
  ]);
  if (!semester) return { ok: false, status: 400, message: 'Semester not found' };
  const requestedCourse = String(courseId || '').trim();
  const semesterCourse = String(semester.courseId || '').trim();
  if (semesterCourse && requestedCourse && semesterCourse !== requestedCourse) {
    return { ok: false, status: 403, message: 'Course does not match the semester' };
  }
  const effectiveCourseId = semesterCourse || requestedCourse;
  if (!effectiveCourseId) return { ok: false, status: 400, message: 'Course is required' };
  const courseDoc = providedCourse || await Course.findOne({ courseId: effectiveCourseId })
    .select('courseId collegeId -_id').lean();
  if (!courseDoc) return { ok: false, status: 400, message: 'Course not found' };
  if (!collegeOwns(callerCollegeId, courseDoc.collegeId)) {
    return { ok: false, status: 403, message: 'Semester/course does not belong to your college' };
  }
  if (!subjectKey) return { ok: false, status: 400, message: 'subjectId is required' };
  if (!subject) return { ok: false, status: 400, message: 'Subject not found' };
  if (subject.semesterId && String(subject.semesterId).trim() !== String(semesterId).trim()) {
    return { ok: false, status: 400, message: 'Subject does not belong to the semester' };
  }
  return { ok: true, courseId: effectiveCourseId };
}

export async function listTimetable(req, res) {
  let studentPlacement = null;
  let facultyScope = null;
  try {
    const college = callerCollege(req);
    const query = req.query.semesterId ? { semesterId: String(req.query.semesterId) } : {};
    // Institutional isolation applies to every role, including MAIN. The
    // authenticated account is the source of truth, never a query parameter.
    const role = req.actingRole || req.user.role;
    query.collegeId = collegeIdQuery(college);

    if (role === 'student') {
      // Students only ever see the published timetable of their own semester.
      const student = await Student.findOne({ rollno: req.user.identifier, collegeId: collegeIdQuery(college) })
        .select('semesterId section labGroup batchId programmeApprovalId -_id').lean();
      query.semesterId = student?.semesterId || '__none__';
      Object.assign(query, PUBLISHED);
      // The raw list must obey the same section/lab-group/batch rules as the portal.
      if (student) {
        studentPlacement = {
          semesterId: student.semesterId,
          section: student.section || '',
          labGroup: student.labGroup || '',
          batchId: student.batchId || '',
          programmeApprovalId: student.programmeApprovalId || ''
        };
      }
    } else if (role === 'faculty') {
      // The generic list must not leak unpublished or unallocated classes.
      const scope = await facultyTimetableScope(req);
      if (!scope.subjectIds.length) return res.json([]);
      query.subjectId = { $in: scope.subjectIds };
      Object.assign(query, PUBLISHED);
      facultyScope = scope;
    } else if (role === 'hod') {
      if (!req.user.departmentId) return res.json([]);
      const semesters = await Semester.find({ courseId: req.user.departmentId })
        .select('semesterId -_id')
        .lean();
      query.semesterId = { $in: semesters.map((s) => s.semesterId) };
    } else if (role !== 'admin') {
      // Dean / Exam Cell / any other authenticated role: published only.
      Object.assign(query, PUBLISHED);
    }

    let rows = await Timetable.find(query).lean();
    if (role === 'faculty' && facultyScope) {
      rows = rows.filter((slot) => facultyScope.applies(slot));
    }
    if (role === 'student') {
      if (!studentPlacement) return res.json([]);
      rows = rows.filter((slot) => slotAppliesTo(slot, studentPlacement));
      // Electives are visible only with the student's approved registration.
      const electives = await Subject.find({ semesterId: studentPlacement.semesterId, type: 'Elective' })
        .select('subjectId -_id').lean();
      const electiveIds = new Set(electives.map((s) => s.subjectId));
      if (electiveIds.size) {
        const approved = await ElectiveRegistration.find({
          rollno: req.user.identifier,
          semesterId: studentPlacement.semesterId,
          status: 'Approved'
        }).select('subjectId -_id').lean();
        const allowed = new Set(approved.map((r) => r.subjectId));
        rows = rows.filter((slot) => !electiveIds.has(slot.subjectId) || allowed.has(slot.subjectId));
      }
    }
    // Authorized staff see a read-only conflict indicator computed from the
    // same overlap/audience rules used by the write validator. Students and
    // Faculty never receive draft or conflict metadata.
    if (role === 'admin' || role === 'hod') {
      rows = rows.map((row) => {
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
    rows.sort(
      (a, b) =>
        DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day) || a.time.localeCompare(b.time)
    );
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch timetable');
  }
}

export async function listFacultyTimetable(req, res) {
  try {
    const college = callerCollege(req);
    const scope = await facultyTimetableScope(req);
    if (!scope.subjectIds.length) return res.json([]);
    // HOD-approved allocations and plain allotments both resolve to the same
    // published Timetable records that students see, within this college only.
    const rows = await Timetable.find({
      subjectId: { $in: scope.subjectIds },
      ...PUBLISHED,
      collegeId: collegeIdQuery(college)
    }).lean();
    const subjects = await Subject.find({ subjectId: { $in: scope.subjectIds } })
      .select('subjectId name -_id')
      .lean();
    const sMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
    rows.sort(
      (a, b) =>
        DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day) || a.time.localeCompare(b.time)
    );
    res.json(rows.filter((r) => scope.applies(r)).map((r) => ({ ...r, subjectName: sMap[r.subjectId] || r.subjectId })));
  } catch (error) {
    sendError(res, error, 'Could not fetch faculty timetable');
  }
}

/**
 * GET /api/timetable/faculty/effective?from=YYYY-MM-DD&days=7
 * Central effective resolver for the authenticated faculty member: own
 * sessions plus accepted substitutions/makeups, with cancelled/rescheduled
 * originals marked and never duplicated.
 */
export async function facultyEffectiveTimetable(req, res) {
  try {
    const college = callerCollege(req);
    const facultyId = req.user.identifier;
    const scope = await facultyTimetableScope(req);
    const own = scope.subjectIds.length
      ? await Timetable.find({
        subjectId: { $in: scope.subjectIds },
        ...PUBLISHED,
        collegeId: collegeIdQuery(college)
      }).lean()
      : [];
    const ownSlots = own.filter((r) => scope.applies(r));
    // Accepted/effective substitute or makeup assignments for this faculty.
    const assignedChanges = await TimetableChange.find({
      substituteFacultyId: facultyId,
      collegeId: collegeIdQuery(college),
      $and: [effectiveChangeFilter()]
    }).select('slotId').lean();
    const extraIds = [...new Set(assignedChanges.map((c) => String(c.slotId)))]
      .filter((id) => !ownSlots.some((s) => String(s._id) === id));
    const extraSlots = extraIds.length
      ? await Timetable.find({
        _id: { $in: extraIds.filter((id) => /^[a-f0-9]{24}$/i.test(id)) },
        ...PUBLISHED,
        collegeId: collegeIdQuery(college)
      }).lean()
      : [];
    const slots = [...ownSlots, ...extraSlots];
    const slotIds = new Set(slots.map((s) => String(s._id)));
    const from = req.query.from && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
      ? new Date(`${req.query.from}T00:00:00`) : new Date();
    const days = Math.min(42, Math.max(1, Number(req.query.days) || 7));
    const placements = new Map();
    for (const slot of slots) {
      const key = [slot.semesterId, slot.section || '', slot.labGroup || '', slot.batch || '', slot.programmeId || ''].join('|');
      if (!placements.has(key)) {
        placements.set(key, {
          semesterId: slot.semesterId,
          section: slot.section || '',
          labGroup: slot.labGroup || '',
          batch: slot.batch || '',
          programmeId: slot.programmeId || ''
        });
      }
    }
    const sessions = [];
    let range = { from: '', to: '' };
    for (const placement of placements.values()) {
      const schedule = await buildSchedule(placement, { from, days, collegeId: college });
      range = { from: schedule.from, to: schedule.to };
      for (const session of schedule.sessions) {
        if (!slotIds.has(String(session.slotId))) continue;
        const ids = session.facultyIds || [];
        const originalIds = session.originalFacultyIds || [];
        const mine = ids.includes(facultyId);
        const cancelledOriginal = originalIds.includes(facultyId)
          && ['Cancelled', 'Rescheduled'].includes(session.status);
        if (!mine && !cancelledOriginal) continue;
        sessions.push(session);
      }
    }
    const unique = [...new Map(sessions.map((s) => [s.occurrenceId, s])).values()];
    unique.sort((a, b) => a.date.localeCompare(b.date) || (a.startMin ?? 9999) - (b.startMin ?? 9999));
    res.json({ ...range, days, todayDate: ymd(new Date()), sessions: unique });
  } catch (error) {
    sendError(res, error, 'Could not fetch effective faculty timetable');
  }
}

/**
 * GET /api/timetable/conflicts/preview — read-only. Uses exactly the same
 * validation as draft/review/publication. Writes nothing and never exposes
 * records outside the authenticated college.
 */
export async function previewConflicts(req, res) {
  try {
    const college = callerCollege(req);
    const q = req.query || {};
    const candidate = {
      semesterId: q.semesterId, day: q.day, time: q.time,
      startTime: q.startTime, endTime: q.endTime, roomno: q.roomno,
      courseId: q.courseId, subjectId: q.subjectId, facultyId: q.facultyId,
      teachingAllocationId: q.teachingAllocationId, programmeId: q.programmeId,
      academicSession: q.academicSession, batch: q.batch, section: q.section,
      labGroup: q.labGroup, classType: q.classType || 'Lecture',
      effectiveFrom: q.effectiveFrom, effectiveUntil: q.effectiveUntil
    };
    const result = await previewSchedule(candidate, {
      collegeId: college, excludeId: q.excludeId || null,
      stage: q.stage === 'publish' ? 'publish' : 'draft',
      occurrenceDate: q.occurrenceDate || ''
    });
    res.json({
      ok: result.ok,
      conflicts: result.conflicts.map(({ peerId, ...safe }) => safe),
      warnings: result.warnings.map(({ peerId, ...safe }) => safe),
      alternatives: result.alternatives,
      configuration: result.configuration,
      eligibleStudents: result.eligibleStudents,
      facultyIds: result.facultyIds
    });
  } catch (error) {
    sendError(res, error, 'Could not preview timetable conflicts');
  }
}

export async function createSlot(req, res) {
  try {
    const {
      semesterId, roomno, day, time, courseId, subjectId,
      startTime, endTime, batch, section, labGroup, classType, remark
    } = req.body;
    if (!semesterId || !day || !time) {
      return res.status(400).json({ message: 'semesterId, day and time are required' });
    }
    // Trusted institutional context only; any collegeId/status/approval fields
    // supplied by the client are ignored.
    const college = callerCollege(req);
    const ownership = await resolveSlotCollege(college, { semesterId, courseId, subjectId });
    if (!ownership.ok) return res.status(ownership.status || 403).json({ message: ownership.message });

    const check = await validateSchedule({
      semesterId, day, time, startTime, endTime, roomno, courseId: ownership.courseId,
      subjectId, facultyId: req.body.facultyId, teachingAllocationId: req.body.teachingAllocationId,
      section, labGroup, batch, classType, academicSession: req.body.academicSession,
      effectiveFrom: req.body.effectiveFrom, effectiveUntil: req.body.effectiveUntil
    }, { collegeId: college, stage: 'draft' });
    if (!check.ok) {
      return res.status(409).json({ ...conflictResponse(check, 'Overlapping slot: timetable conflict detected') });
    }

    // An admin-entered slot is always an unpublished draft ('Pending'). It goes
    // live only after the authorised HOD approves/publishes it.
    const doc = await Timetable.create({
      collegeId: college,
      semesterId,
      roomno,
      day: String(day).toUpperCase(),
      time,
      courseId: ownership.courseId,
      subjectId,
      startTime,
      endTime,
      batch,
      section,
      labGroup,
      classType,
      effectiveFrom: String(req.body.effectiveFrom || ''),
      effectiveUntil: String(req.body.effectiveUntil || ''),
      remark: String(remark || ''),
      status: 'Pending',
      approvedBy: '',
      approvedAt: null,
      publishedBy: '',
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'timetable-draft',
      entityType: 'Timetable',
      entityId: String(doc._id),
      decisionBy: req.user.identifier,
      toStatus: 'Pending',
      comment: 'Draft created; awaiting HOD review and publish',
      departmentId: doc.courseId || req.user.departmentId || ''
    });
    res.status(201).json(doc);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors).map((e) => e.message).join(', ') });
    }
    sendError(res, error, 'Could not add timetable slot');
  }
}

export async function removeSlot(req, res) {
  try {
    const college = callerCollege(req);
    const existing = await Timetable.findById(req.params.id).lean();
    // Cross-college ids answer 404 so existence is never disclosed.
    if (!existing || !collegeOwns(college, existing.collegeId)) {
      return res.status(404).json({ message: 'Slot not found' });
    }
    if (existing.status === 'Approved' && existing.publishedAt) {
      return res.status(409).json({ message: 'Published timetable slots are protected; create a revision draft instead' });
    }
    const doc = await Timetable.findOneAndDelete({
      _id: existing._id,
      collegeId: collegeIdQuery(college)
    }).lean();
    if (!doc) return res.status(404).json({ message: 'Slot not found' });
    res.json({ message: 'Slot deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete slot');
  }
}

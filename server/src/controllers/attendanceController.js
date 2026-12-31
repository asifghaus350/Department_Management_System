import { isRealYmd } from '../utils/validate.js';
import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Course from '../models/Course.js';
import Notification from '../models/Notification.js';
import { sendError } from '../utils/crud.js';
import { getSettings } from '../utils/settings.js';
import { isRegisterLocked, todayKey } from '../utils/attendancePolicy.js';
import { setupSnapshotFor, recordAuthority } from '../utils/authority.js';
import { notifyRecipient } from '../utils/notify.js';
import { emitSync } from '../realtime/index.js';
import { canTeach } from '../services/teachingScope.js';
import {
  resolveOccurrence, resolveOccurrences, academicDateKey, occurrenceDurationMinutes, dateRangeKeys
} from '../services/academicOccurrence.js';
import { resolveRoster } from '../services/rosterService.js';
import {
  transitionSession, refreshSessionCounts, canTransition, transitionError
} from '../services/attendanceLifecycle.js';
import {
 collegeIdQuery, sameCollege, resolveCollegeId
} from '../middleware/collegeScope.js';
import {
  loadAttendanceContext, evaluateRecords, summarizeEvaluated, attendanceStatusPolicy, allowedAttendanceStatuses
} from '../utils/attendancePolicy.js';
import { resolveThreshold } from '../utils/attendance.js';
import Timetable from '../models/Timetable.js';

const effectiveRole = (req) => req.actingRole || req.user?.activeRole || req.user?.role || '';
const blank = (v) => !String(v ?? '').trim();

// The roster belongs to the college that owns the semester's programme, not
// necessarily to the collegeId stored on a legacy faculty account.
async function rosterCollege(subject, fallback) {
  const semester = await Semester.findOne({ semesterId: subject.semesterId }).select('courseId -_id').lean();
  if (!semester?.courseId) return fallback;
  const course = await Course.findOne({ courseId: semester.courseId }).select('collegeId -_id').lean();
  return course?.collegeId || fallback;
}

// Faculty may only open registers of subjects they are currently authorized
// to teach. Subject-only matching (or an older FacultySubject row) can never
// override a pending, expired, rejected or revoked allocation.
async function teaches(facultyId, subjectId, options = {}) {
  return canTeach({ role: 'faculty', identifier: facultyId, collegeId: options.collegeId }, subjectId, options);
}

// Kept for legacy callers/tests; Step 04.7 uses rosterService.resolveRoster.
async function registerStudents(subject, section, labGroup, collegeId, date) {
  const settings = await getSettings();
  const roster = await resolveRoster({
    subject, date: date || todayKey(), section, labGroup, collegeId, settings, includeExcluded: false
  });
  return roster.eligible.map((s) => ({ rollno: s.rollno, name: s.name, enroll: s.enroll || '' }));
}

async function courseScope(req) {
  const role = effectiveRole(req);
  const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
  if (role === 'hod') return { role, departmentId: req.user.departmentId || '', collegeId: college };
  if (role === 'dean') {
    const schoolId = req.authority?.schoolId || req.user.schoolId || '';
    const departments = await Course.find({ schoolId, collegeId: collegeIdQuery(college) }).select('courseId -_id').lean();
    return { role, schoolId, departmentIds: departments.map((d) => d.courseId), collegeId: college };
  }
  return { role, collegeId: college };
}

function occurrenceFields(access, settings, dateKey) {
  if (!access?.occurrence) return {};
  const occ = access.occurrence;
  return {
    slotId: occ.slotId || '',
    occurrenceKey: occ.occurrenceKey || access.occurrenceKey || '',
    originalOccurrenceKey: occ.originalOccurrenceKey || '',
    changeId: occ.changeId || access.changeId || '',
    occurrenceType: occ.occurrenceType || access.occurrenceType || 'Scheduled',
    room: occ.room || '',
    classDurationMinutes: Number(occ.durationMinutes || 0),
    timezone: settings?.academicTimezone || occ.timezone || '',
    academicDateKey: dateKey || occ.date || ''
  };
}

// Minutes since midnight "now" in the academic timezone (local time if unset/invalid).
function nowMinutesIn(timezone) {
  try {
    if (timezone) {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date());
      const h = Number(parts.find((x) => x.type === 'hour')?.value);
      const m = Number(parts.find((x) => x.type === 'minute')?.value);
      if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
    }
  } catch { /* invalid timezone: fall back to server local time */ }
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}
const toMin = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const dayDiff = (fromKey, toKey) => Math.round((new Date(`${toKey}T00:00:00Z`) - new Date(`${fromKey}T00:00:00Z`)) / 86400000);

/**
 * Configured attendance time-window policy for faculty registers. Each rule
 * applies only when the institution configured it (null = no restriction).
 * A Reopened session was explicitly reopened by an authority and is exempt.
 */
function attendanceWindowBlock({ dateKey, occurrence, settings, role, sessionStatus }) {
  if (role !== 'faculty' || sessionStatus === 'Reopened') return null;
  const today = academicDateKey(new Date(), settings.academicTimezone || '');
  const daysAgo = dayDiff(dateKey, today);
  const maxBack = settings.attendanceMaxBackdateDays;
  if (maxBack !== null && maxBack !== undefined && maxBack !== '' && daysAgo > Number(maxBack)) {
    return { status: 403, code: 'BACKDATE_NOT_ALLOWED', message: `Attendance can only be recorded up to ${maxBack} day(s) after the class. Ask the HOD to reopen the register.` };
  }
  const start = toMin(occurrence?.startTime);
  const end = toMin(occurrence?.endTime);
  const now = nowMinutesIn(settings.academicTimezone || '');
  const before = settings.attendanceOpenBeforeMinutes;
  if (daysAgo === 0 && start !== null && before !== null && before !== undefined && before !== ''
      && now < start - Number(before)) {
    return { status: 403, code: 'ATTENDANCE_NOT_OPEN', message: `Attendance opens ${before} minute(s) before the class starts.` };
  }
  const after = settings.attendanceCloseAfterMinutes;
  if (end !== null && after !== null && after !== undefined && after !== ''
      && daysAgo * 1440 + now > end + Number(after)) {
    return { status: 403, code: 'ATTENDANCE_WINDOW_CLOSED', message: `The attendance window closed ${after} minute(s) after the class ended. Ask the HOD to reopen the register.` };
  }
  return null;
}

async function findRegisterSession({ subjectId, day, section, labGroup, occurrenceKey }) {
  const base = {
    subjectId,
    attendanceDate: day,
    section: section || '',
    labGroup: labGroup ? labGroup : { $in: ['', null] }
  };
  if (occurrenceKey) {
    const exact = await AttendanceSession.findOne({ ...base, occurrenceKey });
    if (exact) return exact;
    // Legacy session created before occurrence keys existed (only regular slots;
    // moved/makeup rows must stay tied to their own occurrence identity).
    if (!occurrenceKey.includes(':')) {
      return AttendanceSession.findOne({ ...base, occurrenceKey: { $in: ['', null] } });
    }
    return null;
  }
  return AttendanceSession.findOne({ ...base, occurrenceKey: { $in: ['', null] } });
}

async function shortageNotifications({ subject, students, settings, actor, collegeId }) {
  if (settings.attendanceShortageNotifications === false) return;
  const threshold = resolveThreshold(settings.minAttendance);
  if (threshold === null || !students.length) return;
  const ctx = await loadAttendanceContext(students, [subject.subjectId], {});
  // Each student is judged on their own credited percentage (the configured
  // Late/Excused policy applies), never on the class average.
  for (const student of students) {
    const own = summarizeEvaluated(evaluateRecords(student, ctx, settings), [subject], threshold).subjects[0];
    if (!own?.total || !own.short) continue;
    const pct = own.percentage;
    // One alert per subject per percentage: a student who stays at the same
    // shortage is not re-alerted after every class, but a further drop is.
    const dedupeKey = `shortage:${subject.subjectId}:${pct}`;
    const existing = await Notification.exists({
      recipient: student.rollno, category: 'attendance', recordId: dedupeKey
    });
    if (existing) continue;
    await notifyRecipient({
      recipient: student.rollno, audience: 'student', category: 'attendance',
      title: 'Attendance shortage alert',
      message: `Your attendance in ${subject.name || subject.subjectId} is ${pct}% (${own.credited ?? own.present}/${own.total}), below the configured ${threshold}% requirement.`
        + (own.needed === null || own.needed === undefined ? '' : ` Attend the next ${own.needed} class(es) to recover.`),
      link: '/student/attendance', recordId: dedupeKey, createdBy: actor,
      collegeId, departmentId: subject.courseId || ''
    });
  }
}

export async function listAttendance(req, res) {
  try {
    const query = {};
    const role = effectiveRole(req);
    if (role === 'student') query.rollno = req.user.identifier;
    else if (role === 'faculty') query.facultyId = req.user.identifier;
    else {
      const scope = await courseScope(req);
      if (scope.role === 'hod') {
        const subjects = await Subject.find({
          semesterId: { $in: await Semester.distinct('semesterId', { courseId: scope.departmentId }) }
        }).select('subjectId -_id').lean();
        query.subjectId = { $in: subjects.map((s) => s.subjectId) };
      }
      query.collegeId = collegeIdQuery(scope.collegeId);
    }
    // Query values are used as plain text only (an object would act as an operator).
    if (typeof req.query.subjectId === 'string' && req.query.subjectId) query.subjectId = req.query.subjectId;
    if (typeof req.query.rollno === 'string' && req.query.rollno && role === 'faculty') query.rollno = req.query.rollno;
    if (req.query.from || req.query.to) {
      // A from/to that is not a real YYYY-MM-DD day is a 400, not a 500 (B12).
      const day = (value) => (typeof value === 'string' && isRealYmd(value) ? value.slice(0, 10) : null);
      const from = req.query.from ? day(req.query.from) : '';
      const to = req.query.to ? day(req.query.to) : '';
      if (from === null || to === null) return res.status(400).json({ message: 'Dates must be in YYYY-MM-DD form' });
      query.attendanceDate = {};
      if (from) query.attendanceDate.$gte = new Date(`${from}T00:00:00.000Z`);
      if (to) query.attendanceDate.$lte = new Date(`${to}T23:59:59.999Z`);
    }
    // Faculty remarks are private to staff views.
    const rows = await Attendance.find(query).select(role === 'student' ? '-remark' : '')
      .sort({ attendanceDate: -1 }).limit(2000).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch attendance');
  }
}

export async function studentsForSubject(req, res) {
  try {
    const { subjectId, date } = req.query;
    if (!subjectId) return res.status(400).json({ message: 'subjectId is required' });
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const settings = await getSettings();
    const rawCollege = await rosterCollege(subject, req.collegeId);
    const access = await resolveOccurrence({
      subjectId, semesterId: subject.semesterId, date: date || todayKey(),
      section: req.query.section || '', labGroup: req.query.labGroup || '',
      collegeId: rawCollege, slotId: req.query.slotId || '', settings
    });
    if (date && access.matched && !access.allowed) {
      return res.status(409).json({ message: access.message, code: access.blocked });
    }
    if (effectiveRole(req) === 'faculty') {
      const substituteAccess = access.matched && access.substitute
        && String(access.substituteFacultyId) === String(req.user.identifier);
      const substituteBlocks = access.matched && access.substitute
        && String(access.substituteFacultyId) !== String(req.user.identifier);
      if (!substituteAccess) {
        if (substituteBlocks) {
          return res.status(403).json({ message: 'This class occurrence is assigned to a substitute faculty' });
        }
        const authority = await teaches(req.user.identifier, subjectId, {
          collegeId: req.collegeId,
          section: req.query.section, labGroup: req.query.labGroup,
          semesterId: subject.semesterId
        });
        if (!authority.allowed) {
          return res.status(403).json({ message: authority.reason || 'You are not assigned to this subject' });
        }
      }
    }
    const dateKey = date || todayKey();
    const roster = await resolveRoster({
      subject, date: dateKey, section: req.query.section || '', labGroup: req.query.labGroup || '',
      collegeId: rawCollege, settings, includeExcluded: true
    });

    let existing = [];
    let session = null;
    if (date) {
      const start = new Date(`${date}T00:00:00.000Z`);
      const end = new Date(`${date}T23:59:59.999Z`);
      const existingQuery = {
        subjectId,
        facultyId: req.user.identifier,
        attendanceDate: { $gte: start, $lte: end }
      };
      if (access.matched && access.occurrenceKey) {
        existingQuery.$or = [
          { occurrenceKey: access.occurrenceKey },
          { occurrenceKey: { $exists: false } },
          { occurrenceKey: '' },
          { occurrenceKey: null }
        ];
      }
      existing = await Attendance.find(existingQuery).lean();
      session = await findRegisterSession({
        subjectId, day: start, section: req.query.section || '', labGroup: req.query.labGroup || '',
        occurrenceKey: access.matched ? (access.occurrenceKey || '') : ''
      });
    }
    const statusMap = Object.fromEntries(existing.map((r) => [r.rollno, r.status]));
    const remarkMap = Object.fromEntries(existing.map((r) => [r.rollno, r.remark || '']));
    const draftRows = session?.status === 'Draft' ? (session.draftRecords || []) : [];
    const draftMap = Object.fromEntries(draftRows.map((r) => [r.rollno, r.status || '']));
    const draftRemarks = Object.fromEntries(draftRows.map((r) => [r.rollno, r.remark || '']));
    const policy = attendanceStatusPolicy(settings);
    const sessionLocked = Boolean(session && ['Finalized', 'Locked'].includes(session.status));
    res.json({
      subject,
      locked: sessionLocked || (Boolean(date) && existing.length > 0 && isRegisterLocked(`${date}T00:00:00.000Z`, settings)),
      lockDays: settings.attendanceLockDays ?? 3,
      students: roster.eligible.map((s) => ({
        ...s,
        status: (s.rollno in draftMap ? draftMap[s.rollno] : statusMap[s.rollno]) || '',
        remark: draftRemarks[s.rollno] || remarkMap[s.rollno] || ''
      })),
      statusPolicy: {
        allowed: allowedAttendanceStatuses(settings),
        lateWeight: policy.lateWeight,
        excusedPolicy: policy.excusedPolicy,
        requireCompleteRoster: settings.attendanceRequireCompleteRoster !== false,
        allowDraft: settings.attendanceAllowDraft !== false
      },
      excluded: roster.excluded,
      rosterDate: roster.date,
      threshold: resolveThreshold(settings.minAttendance),
      // An occurrence with no register yet is reported as Scheduled (not opened).
      session: session ? {
        _id: session._id, status: session.status, version: session.version || 0,
        durationMinutes: session.durationMinutes || 0,
        submittedAt: session.submittedAt || null, finalizedAt: session.finalizedAt || null,
        lockedAt: session.lockedAt || null, reopenReason: session.reopenReason || '',
        draft: session.status === 'Draft',
        deliveryConfirmed: Boolean(session.deliveryConfirmed), deliveryConfirmedAt: session.deliveryConfirmedAt || null,
        topicCovered: session.topicCovered || '', deliveredMinutes: session.deliveredMinutes || 0,
        teachingRemarks: session.teachingRemarks || ''
      } : {
        _id: null, status: 'Scheduled', version: 0, durationMinutes: access.occurrence?.durationMinutes || 0,
        submittedAt: null, finalizedAt: null, lockedAt: null, reopenReason: '', draft: false
      },
      occurrence: access.matched ? {
        slotId: access.slot?._id ? String(access.slot._id) : '',
        occurrenceKey: access.occurrenceKey || '',
        occurrenceType: access.occurrenceType || 'Scheduled',
        changeId: access.changeId || '',
        substitute: Boolean(access.substitute),
        substituteFacultyId: access.substituteFacultyId || '',
        room: access.occurrence?.room || '',
        durationMinutes: access.occurrence?.durationMinutes || 0,
        status: access.occurrence?.status || '',
        allowed: access.allowed
      } : null
    });
  } catch (error) {
    sendError(res, error, 'Could not fetch students');
  }
}

async function registerAuthorization(req, subject, body, settings) {
  const { attendanceDate, section, labGroup } = body;
  const day = new Date(`${String(attendanceDate).slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime())) return { error: { status: 400, message: 'Invalid date' } };
  const dateKey = String(attendanceDate).slice(0, 10);
  if (dateKey > todayKey()) return { error: { status: 400, message: 'Attendance cannot be marked for a future date' } };

  const rawCollege = await rosterCollege(subject, req.collegeId);
  const access = await resolveOccurrence({
    subjectId: body.subjectId, semesterId: subject.semesterId, date: dateKey,
    section: section || '', labGroup: labGroup || '',
    collegeId: rawCollege, slotId: body.slotId || req.body.slotId || '', settings
  });
  // A client-supplied occurrenceKey must match the authoritative resolved key.
  if (body.occurrenceKey && access.matched && access.occurrenceKey
      && String(body.occurrenceKey) !== String(access.occurrenceKey)) {
    return { error: { status: 409, message: 'The supplied occurrence does not match the authoritative timetable occurrence', code: 'OCCURRENCE_MISMATCH' } };
  }
  if (access.matched && !access.allowed) {
    return { error: { status: 409, message: access.message, code: access.blocked } };
  }
  const substituteAccess = access.matched && access.substitute
    && String(access.substituteFacultyId) === String(req.user.identifier);
  const substituteBlocks = access.matched && access.substitute
    && String(access.substituteFacultyId) !== String(req.user.identifier);
  if (effectiveRole(req) === 'faculty') {
    if (!substituteAccess) {
      if (substituteBlocks) {
        return { error: { status: 403, message: 'This class occurrence is assigned to a substitute faculty' } };
      }
      const authority = await teaches(req.user.identifier, subjectIdOf(body), {
        collegeId: req.collegeId, section, labGroup, semesterId: subject.semesterId
      });
      if (!authority.allowed) {
        return { error: { status: 403, message: authority.reason || 'You are not assigned to this subject' } };
      }
    }
  }
  return { day, dateKey, rawCollege, access };
}
const subjectIdOf = (body) => body.subjectId;

export async function submitAttendance(req, res) {
  try {
    const { subjectId, attendanceDate, presentRollnos, section, labGroup, slotId } = req.body;
    // Two input shapes: legacy `presentRollnos` (everyone else Absent, the
    // established register rule) or explicit `records: [{ rollno, status, remark }]`.
    const explicit = Array.isArray(req.body.records);
    if (!subjectId || !attendanceDate || (!explicit && !Array.isArray(presentRollnos))) {
      return res.status(400).json({ message: 'subjectId, attendanceDate and presentRollnos (or records) are required' });
    }
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const settings = await getSettings();
    const allowedStatuses = allowedAttendanceStatuses(settings);
    const marks = new Map();
    if (explicit) {
      for (const row of req.body.records) {
        const rollno = String(row?.rollno || '').trim();
        if (!rollno) return res.status(400).json({ message: 'Every record needs a roll number' });
        if (marks.has(rollno)) return res.status(400).json({ message: `Duplicate record for ${rollno}`, code: 'DUPLICATE_STUDENT' });
        const status = String(row?.status || '').trim();
        if (status && !allowedStatuses.includes(status)) {
          return res.status(400).json({ message: `Status ${status} is not enabled by the attendance policy`, code: 'STATUS_NOT_ALLOWED', allowed: allowedStatuses });
        }
        marks.set(rollno, { status, remark: String(row?.remark || '').trim().slice(0, 300) });
      }
    }
    const action = req.body.action === 'draft' ? 'draft' : 'submit';
    const idempotencyKey = String(req.body.idempotencyKey || '').trim();

    if (idempotencyKey) {
      const replay = await AttendanceSession.findOne({ idempotencyKey }).lean();
      if (replay) {
        const sameRequest = replay.subjectId === subjectId
          && new Date(replay.attendanceDate).toISOString().slice(0, 10) === String(attendanceDate).slice(0, 10)
          && String(replay.section || '') === String(section || '')
          && String(replay.labGroup || '') === String(labGroup || '');
        if (!sameRequest) {
          return res.status(409).json({ message: 'This idempotency key was already used for a different attendance request', code: 'IDEMPOTENCY_CONFLICT' });
        }
        return res.json({
          message: 'Attendance saved', replayed: true,
          present: replay.presentCount || 0, total: replay.studentCount || 0,
          sessionId: replay._id, status: replay.status, version: replay.version || 0,
          occurrenceKey: replay.occurrenceKey || ''
        });
      }
    }

    const auth = await registerAuthorization(req, subject, req.body, settings);
    if (auth.error) return res.status(auth.error.status).json({ message: auth.error.message, ...(auth.error.code ? { code: auth.error.code } : {}) });
    const { day, dateKey, rawCollege, access } = auth;
    const collegeId = resolveCollegeId(rawCollege || req.collegeId);
    const occurrenceKey = access.matched ? (access.occurrenceKey || '') : '';
    const occFields = occurrenceFields(access, settings, dateKey);
    const present = new Set(explicit ? [] : presentRollnos);
    const statusOf = (rollno) => (explicit ? (marks.get(rollno)?.status || '') : (present.has(rollno) ? 'Present' : 'Absent'));
    const remarkOf = (rollno) => (explicit ? (marks.get(rollno)?.remark || '') : '');
    const attended = (status) => status === 'Present' || status === 'Late';

    // One occurrence can only have one register: the original faculty cannot
    // duplicate a register already filed by the substitute (or vice versa).
    if (access.matched && (access.changeId || occurrenceKey)) {
      const duplicateQuery = {
        subjectId,
        attendanceDate: day,
        facultyId: { $ne: req.user.identifier },
        occurrenceKey
      };
      if (section) duplicateQuery.section = section;
      if (labGroup) duplicateQuery.labGroup = labGroup;
      const duplicate = occurrenceKey
        ? await Attendance.exists(duplicateQuery)
        : null;
      if (duplicate) {
        return res.status(409).json({
          message: 'Attendance for this class occurrence is already recorded by another faculty member',
          code: 'DUPLICATE_OCCURRENCE_ATTENDANCE'
        });
      }
    }

    const existing = await findRegisterSession({
      subjectId, day, section: section || '', labGroup: labGroup || '', occurrenceKey
    });
    if (existing) {
      if (existing.status === 'Cancelled') {
        return res.status(409).json({ message: 'This attendance session was cancelled.', code: 'SESSION_CANCELLED' });
      }
      if (existing.status === 'Locked') {
        return res.status(423).json({ message: 'This attendance session is locked. Reopen it or use a correction request.', code: 'SESSION_LOCKED' });
      }
      if (existing.status === 'Finalized') {
        return res.status(423).json({ message: 'This attendance session is finalized. Reopen it or use a correction request.', code: 'SESSION_FINALIZED' });
      }
      if (existing.status === 'Draft' && action === 'submit' && canTransition('Draft', 'submit') === false) {
        return res.status(409).json({ message: 'Cannot submit this session', code: 'INVALID_TRANSITION' });
      }
      if (existing.status !== 'Reopened' && existing.status === 'Submitted' && isRegisterLocked(day, settings)) {
        return res.status(403).json({ message: 'This register is locked. Use a correction request (HOD approval) to change it.', code: 'REGISTER_LOCKED' });
      }
    }
    const windowBlock = attendanceWindowBlock({
      dateKey, occurrence: access.occurrence || null, settings, role: effectiveRole(req), sessionStatus: existing?.status || ''
    });
    if (windowBlock) return res.status(windowBlock.status).json({ message: windowBlock.message, code: windowBlock.code });
    const already = existing || await Attendance.exists({ subjectId, facultyId: req.user.identifier, attendanceDate: day });
    if (already && isRegisterLocked(day, settings) && existing?.status !== 'Reopened') {
      return res.status(403).json({ message: 'This register is locked. Use a correction request (HOD approval) to change it.', code: 'REGISTER_LOCKED' });
    }

    const roster = await resolveRoster({
      subject, date: dateKey, section: section || '', labGroup: labGroup || '',
      collegeId: rawCollege, settings, includeExcluded: false
    });
    const eligibleRollnos = new Set(roster.eligibleRollnos);
    const ineligible = [...(explicit ? marks.keys() : present)].filter((r) => !eligibleRollnos.has(r));
    if (ineligible.length) {
      return res.status(400).json({
        message: `Ineligible or unknown student(s) for this class date: ${ineligible.slice(0, 5).join(', ')}`,
        code: 'INELIGIBLE_STUDENT', rollnos: ineligible
      });
    }

    if (action === 'draft' && settings.attendanceAllowDraft === false) {
      return res.status(403).json({ message: 'Draft attendance is disabled by institution policy', code: 'DRAFT_NOT_ALLOWED' });
    }
    // A final submission must mark every eligible student explicitly (unless
    // the institution configured otherwise); unmarked students are never
    // silently recorded as absent.
    const unmarked = explicit ? roster.eligible.filter((st) => !statusOf(st.rollno)).map((st) => st.rollno) : [];
    if (action === 'submit' && explicit && unmarked.length && settings.attendanceRequireCompleteRoster !== false) {
      return res.status(400).json({
        message: `${unmarked.length} student(s) are not marked yet. Mark every student before submitting.`,
        code: 'INCOMPLETE_ROSTER', unmarked
      });
    }

    // Ensure a session exists (unique per occurrence identity).
    let session = existing;
    let fromStatus = session?.status || 'Scheduled';
    if (!session) {
      try {
        session = await AttendanceSession.create({
          subjectId, semesterId: subject.semesterId, collegeId, courseId: subject.courseId || '',
          section: section || '', labGroup: labGroup || '', facultyId: req.user.identifier,
          attendanceDate: day, status: 'Scheduled', version: 0,
          slotId: occFields.slotId || '', occurrenceKey, originalOccurrenceKey: occFields.originalOccurrenceKey || '',
          changeId: occFields.changeId || '', occurrenceType: occFields.occurrenceType || '',
          room: occFields.room || '', timezone: occFields.timezone || '',
          academicDateKey: dateKey, durationMinutes: occFields.classDurationMinutes || Number(req.body.durationMinutes || 0)
        });
        if (idempotencyKey) {
          const claimed = await AttendanceSession.findOneAndUpdate(
            { _id: session._id, idempotencyKey: '' }, { $set: { idempotencyKey } }, { new: true }
          ).lean();
          if (claimed) session = claimed;
        }
      } catch (error) {
        if (error?.code === 11000) {
          if (idempotencyKey) {
            const replay = await AttendanceSession.findOne({ idempotencyKey }).lean();
            if (replay) {
              return res.json({
                message: 'Attendance saved', replayed: true,
                present: replay.presentCount || 0, total: replay.studentCount || 0,
                sessionId: replay._id, status: replay.status, version: replay.version || 0,
                occurrenceKey: replay.occurrenceKey || ''
              });
            }
          }
          return res.status(409).json({ message: 'The attendance session was changed concurrently. Reload and try again.', code: 'CONCURRENT_SESSION' });
        }
        throw error;
      }
    }

    const expectedVersion = req.body.expectedVersion;
    if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== ''
        && Number(expectedVersion) !== Number(session.version || 0)) {
      return res.status(409).json({
        message: 'The attendance session was changed by another request. Reload and try again.',
        code: 'STALE_VERSION', session: { _id: session._id, version: session.version || 0, status: session.status }
      });
    }

    if (action === 'draft') {
      const transition = await transitionSession({
        sessionId: session._id, action: 'draft', actor: req.user.identifier, actingRole: effectiveRole(req),
        expectedVersion: session.version || 0,
        extra: {
          draftRecords: roster.eligible.map((s) => ({
            rollno: s.rollno, status: statusOf(s.rollno), remark: remarkOf(s.rollno), at: new Date()
          })),
          facultyId: req.user.identifier,
          studentCount: roster.eligible.length,
          presentCount: roster.eligible.filter((s) => attended(statusOf(s.rollno))).length,
          absentCount: roster.eligible.filter((s) => statusOf(s.rollno) === 'Absent').length
        }
      });
      if (!transition.ok) return res.status(transition.status || 409).json({ message: transition.message, code: transition.code });
      await AttendanceSession.updateOne({ _id: session._id }, { $set: { ...occFields, durationMinutes: occFields.classDurationMinutes || 0 } });
      await recordAuthority(req, {
        action: 'attendance-draft-saved', entityType: 'AttendanceSession', entityId: session._id,
        fromStatus, toStatus: 'Draft', comment: `${roster.eligible.length} student(s) in draft`,
        reference: occurrenceKey, originalOccurrence: occurrenceKey
      });
      emitSync('attendance.draft', { users: roster.eligibleRollnos, roles: ['hod', 'faculty'] }, { resourceId: subjectId, version: Date.now() });
      return res.json({
        message: 'Attendance draft saved', draft: true,
        present: roster.eligible.filter((s) => attended(statusOf(s.rollno))).length,
        total: roster.eligible.length,
        unmarked: unmarked.length,
        sessionId: session._id, status: 'Draft', version: transition.session?.version || 0,
        occurrenceKey
      });
    }

    const transition = await transitionSession({
      sessionId: session._id, action: 'submit', actor: req.user.identifier, actingRole: effectiveRole(req),
      expectedVersion: session.version || 0,
      extra: {
        facultyId: req.user.identifier,
        scheduledFacultyId: access.occurrence?.originalFacultyId || access.occurrence?.facultyId || '',
        // Established policy: a submitted register is the delivery evidence.
        // Institutions may require an explicit delivery confirmation instead.
        deliveryConfirmed: settings.workloadDeliveryRequiresConfirmation !== true,
        deliveredAt: new Date(),
        durationMinutes: occFields.classDurationMinutes || Number(req.body.durationMinutes || 0)
      }
    });
    if (!transition.ok) {
      return res.status(transition.status || 409).json({ message: transition.message, code: transition.code });
    }

    const setup = await setupSnapshotFor(subjectId);
    const rows = roster.eligible.filter((student) => statusOf(student.rollno)).map((student) => ({
      updateOne: {
        filter: occurrenceKey
          ? {
            subjectId, rollno: student.rollno, attendanceDate: day,
            $or: [
              { occurrenceKey, facultyId: req.user.identifier },
              { occurrenceKey: { $in: ['', null] }, facultyId: req.user.identifier }
            ]
          }
          : { facultyId: req.user.identifier, rollno: student.rollno, subjectId, attendanceDate: day, occurrenceKey: { $in: ['', null] } },
        update: {
          $set: {
            facultyId: req.user.identifier,
            rollno: student.rollno,
            subjectId,
            semesterId: subject.semesterId,
            section: section || '',
            labGroup: labGroup || '',
            attendanceDate: day,
            status: statusOf(student.rollno),
            remark: remarkOf(student.rollno),
            collegeId,
            ...occFields,
            ...setup,
            sessionId: session._id,
            locked: false,
            markedBy: req.user.identifier,
            markedAt: new Date(),
            source: 'portal'
          },
          $inc: { version: 1 }
        },
        upsert: true
      }
    }));
    if (rows.length) await Attendance.bulkWrite(rows);
    await AttendanceSession.updateOne(
      { _id: session._id },
      { $set: { ...occFields, durationMinutes: occFields.classDurationMinutes || Number(req.body.durationMinutes || 0), idempotencyKey: idempotencyKey || session.idempotencyKey || '' } }
    );
    const refreshed = await refreshSessionCounts(session._id);

    const eligibleStudents = roster.eligible.map((s) => ({
      rollno: s.rollno, name: s.name,
      enrolledOn: null, semesterId: subject.semesterId, section: section || '', labGroup: labGroup || '', enrolmentStatus: 'Active'
    }));
    try {
      // Use the actual student documents so enrolment/exit dates are authoritative.
      const docs = await Student.find({ rollno: { $in: roster.eligibleRollnos } })
        .select('rollno name semesterId section labGroup batchId programmeApprovalId enrolledOn enrolmentStatus exitedOn semesterHistory -_id').lean();
      await shortageNotifications({
        subject, students: docs, settings, actor: req.user.identifier, collegeId,
        sessionId: session._id, dateKey
      });
    } catch (error) {
      console.error('Attendance shortage notification failed:', error.message);
    }

    await recordAuthority(req, {
      action: 'attendance-submitted', entityType: 'AttendanceSession', entityId: session._id,
      fromStatus, toStatus: 'Submitted',
      comment: `${refreshed?.presentCount ?? 0}/${refreshed?.studentCount ?? roster.eligible.length} present`,
      reference: occurrenceKey, originalOccurrence: occurrenceKey,
      updatedValues: { occurrenceKey, date: dateKey, section: section || '', labGroup: labGroup || '', facultyId: req.user.identifier }
    });
    emitSync('attendance.updated', {
      users: roster.eligibleRollnos,
      roles: ['hod', 'faculty'],
      departments: [subject.courseId || '']
    }, { resourceId: subjectId, version: Date.now() });
    res.json({
      message: 'Attendance saved',
      present: roster.eligible.filter((s) => attended(statusOf(s.rollno))).length,
      total: roster.eligible.length,
      sessionId: session._id,
      status: 'Submitted',
      version: transition.session?.version || 0,
      occurrenceKey
    });
  } catch (error) {
    sendError(res, error, 'Could not save attendance');
  }
}

async function loadScopedSession(req, id) {
  if (!id || !/^[a-f0-9]{24}$/i.test(String(id))) return { error: { status: 404, message: 'Session not found' } };
  const session = await AttendanceSession.findById(id).lean();
  if (!session) return { error: { status: 404, message: 'Session not found' } };
  if (!sameCollege(req, session.collegeId)) {
    return { error: { status: 403, message: 'Session belongs to another college' } };
  }
  const role = effectiveRole(req);
  const subject = await Subject.findOne({ subjectId: session.subjectId }).select('subjectId name semesterId courseId -_id').lean();
  if (role === 'faculty' && session.facultyId !== req.user.identifier) {
    return { error: { status: 403, message: 'You can only manage your own attendance sessions' } };
  }
  if (role === 'hod') {
    const semesters = await Semester.find({ courseId: req.user.departmentId }).select('semesterId -_id').lean();
    const semIds = semesters.map((s) => s.semesterId);
    if (!semIds.includes(subject?.semesterId) && session.semesterId && !semIds.includes(session.semesterId)) {
      return { error: { status: 403, message: 'Session is outside your department' } };
    }
  }
  if (role === 'dean') {
    const schoolId = req.authority?.schoolId || req.user.schoolId;
    const departments = await Course.find({ schoolId, collegeId: collegeIdQuery(req.collegeId ?? req.user.collegeId) }).select('courseId -_id').lean();
    const deptIds = departments.map((d) => d.courseId);
    const semester = subject?.semesterId ? await Semester.findOne({ semesterId: subject.semesterId }).select('courseId -_id').lean() : null;
    if (!deptIds.includes(semester?.courseId)) {
      return { error: { status: 403, message: 'Session is outside your school' } };
    }
  }
  return { session, subject };
}

export async function listAttendanceSessions(req, res) {
  try {
    const role = effectiveRole(req);
    const query = {};
    if (role === 'student') return res.status(403).json({ message: 'Students cannot list attendance sessions' });
    if (role === 'faculty') query.facultyId = req.user.identifier;
    if (role === 'hod') {
      const semesters = await Semester.find({ courseId: req.user.departmentId }).select('semesterId -_id').lean();
      const subjectIds = await Subject.distinct('subjectId', { semesterId: { $in: semesters.map((s) => s.semesterId) } });
      query.subjectId = { $in: subjectIds };
    }
    if (role === 'dean') {
      const departments = await Course.find({ schoolId: req.authority?.schoolId || req.user.schoolId }).select('courseId -_id').lean();
      const semesters = await Semester.find({ courseId: { $in: departments.map((d) => d.courseId) } }).select('semesterId -_id').lean();
      const subjectIds = await Subject.distinct('subjectId', { semesterId: { $in: semesters.map((s) => s.semesterId) } });
      query.subjectId = { $in: subjectIds };
    }
    query.collegeId = collegeIdQuery(req.collegeId ?? req.user?.collegeId);
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.query.status) query.status = req.query.status;
    if (req.query.occurrenceKey) query.occurrenceKey = req.query.occurrenceKey;
    if (req.query.date) {
      const day = new Date(`${req.query.date}T00:00:00.000Z`);
      query.attendanceDate = { $gte: day, $lt: new Date(day.getTime() + 86400000) };
    } else if (req.query.from || req.query.to) {
      query.attendanceDate = {};
      if (req.query.from) query.attendanceDate.$gte = new Date(`${req.query.from}T00:00:00.000Z`);
      if (req.query.to) query.attendanceDate.$lte = new Date(`${req.query.to}T23:59:59.999Z`);
    }
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    const page = Math.max(1, Number(req.query.page) || 1);
    const [total, sessions] = await Promise.all([
      AttendanceSession.countDocuments(query),
      AttendanceSession.find(query).sort({ attendanceDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()
    ]);
    // Department is derived from the authoritative semester -> programme link.
    const semIds = [...new Set(sessions.map((s) => s.semesterId).filter(Boolean))];
    const semDept = Object.fromEntries((await Semester.find({ semesterId: { $in: semIds } })
      .select('semesterId courseId -_id').lean()).map((s) => [s.semesterId, s.courseId]));
    res.json({
      sessions: sessions.map((s) => ({ ...s, departmentId: s.courseId || semDept[s.semesterId] || '' })),
      total, page, limit
    });
  } catch (error) {
    sendError(res, error, 'Could not fetch attendance sessions');
  }
}

export async function getAttendanceSession(req, res) {
  try {
    const loaded = await loadScopedSession(req, req.params.id);
    if (loaded.error) return res.status(loaded.error.status).json({ message: loaded.error.message });
    const day = new Date(loaded.session.attendanceDate);
    const rows = await Attendance.find({
      subjectId: loaded.session.subjectId,
      attendanceDate: { $gte: day, $lt: new Date(day.getTime() + 86400000) },
      ...(loaded.session.occurrenceKey ? { occurrenceKey: loaded.session.occurrenceKey } : {}),
      ...(loaded.session.section ? { section: loaded.session.section } : {}),
      ...(loaded.session.labGroup ? { labGroup: loaded.session.labGroup } : {})
    }).select('rollno status facultyId occurrenceKey version locked section labGroup -_id').lean();
    // Flat fields are kept for existing callers; `session` + `records` is the structured form.
    res.json({ ...loaded.session, session: loaded.session, records: rows });
  } catch (error) {
    sendError(res, error, 'Could not fetch attendance session');
  }
}

export async function sessionHistory(req, res) {
  try {
    const loaded = await loadScopedSession(req, req.params.id);
    if (loaded.error) return res.status(loaded.error.status).json({ message: loaded.error.message });
    res.json({ sessionId: loaded.session._id, status: loaded.session.status, version: loaded.session.version || 0, history: loaded.session.lifecycleHistory || [] });
  } catch (error) {
    sendError(res, error, 'Could not fetch session history');
  }
}

export async function sessionAction(req, res, action) {
  try {
    const loaded = await loadScopedSession(req, req.params.id);
    if (loaded.error) return res.status(loaded.error.status).json({ message: loaded.error.message });
    const { session, subject } = loaded;
    const role = effectiveRole(req);
    if (['lock', 'reopen'].includes(action) && !['hod', 'admin'].includes(role)) {
      return res.status(403).json({ message: `Only HOD or Admin can ${action} an attendance session` });
    }
    if (action === 'cancel' && role === 'faculty' && !['Scheduled', 'Draft'].includes(session.status)) {
      return res.status(409).json({ message: 'Faculty can only cancel an unsubmitted session; use the correction workflow', code: 'INVALID_TRANSITION' });
    }
    if (action === 'finalize' && !['faculty', 'hod', 'admin'].includes(role)) {
      return res.status(403).json({ message: 'You cannot finalize this session' });
    }
    const expectedVersion = req.body.expectedVersion ?? req.query.expectedVersion;
    if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== ''
        && Number(expectedVersion) !== Number(session.version || 0)) {
      return res.status(409).json({
        message: 'The attendance session was changed by another request. Reload and try again.',
        code: 'STALE_VERSION', session: { _id: session._id, version: session.version || 0, status: session.status }
      });
    }
    if (action === 'finalize') {
      const count = await Attendance.countDocuments({
        subjectId: session.subjectId,
        attendanceDate: { $gte: new Date(session.attendanceDate), $lt: new Date(new Date(session.attendanceDate).getTime() + 86400000) },
        ...(session.occurrenceKey ? { occurrenceKey: session.occurrenceKey } : {}),
        ...(session.facultyId ? { facultyId: session.facultyId } : {})
      });
      if (!count) return res.status(409).json({ message: 'Cannot finalize a session with no submitted attendance records', code: 'EMPTY_SESSION' });
    }
    if (action === 'reopen' && String(req.body.reason || '').trim().length < 3) {
      return res.status(400).json({ message: 'A reopen reason is required', code: 'REASON_REQUIRED' });
    }
    const extra = {};
    if (action === 'cancel') extra.remark = String(req.body.reason || req.body.remark || 'Cancelled').slice(0, 500);
    const transition = await transitionSession({
      sessionId: session._id, action, actor: req.user.identifier, actingRole: role,
      reason: req.body.reason || '', expectedVersion: session.version || 0, extra
    });
    if (!transition.ok) {
      return res.status(transition.status || 409).json({ message: transition.message, code: transition.code, session: transition.session });
    }
    await recordAuthority(req, {
      action: `attendance-${action}`, entityType: 'AttendanceSession', entityId: session._id,
      fromStatus: session.status, toStatus: transition.session.status,
      comment: req.body.reason || req.body.remark || '', reference: session.occurrenceKey || '',
      originalOccurrence: session.occurrenceKey || '',
      departmentId: subject?.courseId || ''
    });
    if (action === 'reopen' || action === 'lock' || action === 'finalize') {
      try {
        await notifyRecipient({
          recipient: session.facultyId, audience: 'faculty', category: 'attendance',
          title: `Attendance session ${transition.session.status.toLowerCase()}`,
          message: `${subject?.name || session.subjectId} on ${new Date(session.attendanceDate).toISOString().slice(0, 10)} was ${action === 'reopen' ? 'reopened' : `${action}ed`} by ${req.user.identifier}.`,
          link: '/faculty/attendance', recordId: String(session._id), createdBy: req.user.identifier,
          collegeId: resolveCollegeId(session.collegeId), departmentId: subject?.courseId || ''
        });
      } catch (error) {
        console.error('Attendance lifecycle notification failed:', error.message);
      }
    }
    emitSync('attendance.updated', {
      users: [], roles: ['faculty', 'hod', 'dean', 'admin'],
      departments: [subject?.courseId || '']
    }, { resourceId: session.subjectId, version: Date.now() });
    res.json({ message: `Attendance session ${transition.session.status.toLowerCase()}`, session: transition.session });
  } catch (error) {
    sendError(res, error, `Could not ${action} attendance session`);
  }
}

export async function submitSession(req, res) { return sessionAction(req, res, 'submit'); }
export async function finalizeSession(req, res) { return sessionAction(req, res, 'finalize'); }
export async function lockSession(req, res) { return sessionAction(req, res, 'lock'); }
export async function reopenSession(req, res) { return sessionAction(req, res, 'reopen'); }
export async function cancelSession(req, res) { return sessionAction(req, res, 'cancel'); }

export async function attendanceOccurrences(req, res) {
  try {
    const settings = await getSettings();
    const today = academicDateKey(new Date(), settings.academicTimezone || '');
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? req.query.from : today;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? req.query.to : req.query.from ? from : academicDateKey(new Date(new Date(`${from}T00:00:00Z`).getTime() + 6 * 86400000));
    if (to < from) return res.status(400).json({ message: 'to must not be before from' });
    const dates = dateRangeKeys(from, to, 63);
    if (dates.length > 62 && req.query.to) return res.status(400).json({ message: 'Date range is too large (maximum 62 days)' });
    const role = effectiveRole(req);
    const scope = await courseScope(req);
    const filters = {
      collegeId: scope.collegeId, from, to: dates[dates.length - 1], settings,
      subjectId: String(req.query.subjectId || ''), section: String(req.query.section || ''),
      labGroup: String(req.query.labGroup || ''), batch: String(req.query.batch || ''),
      semesterId: String(req.query.semesterId || ''), includeUnpublished: false
    };
    if (role === 'faculty') filters.facultyId = req.user.identifier;
    if (role === 'hod') filters.departmentId = scope.departmentId;
    if (role === 'dean') {
      if (req.query.departmentId && !scope.departmentIds.includes(req.query.departmentId)) {
        return res.status(403).json({ message: 'Department is outside your school' });
      }
      filters.departmentId = req.query.departmentId || '';
      filters.schoolId = scope.schoolId;
    }
    if (role === 'admin' && req.query.departmentId) filters.departmentId = String(req.query.departmentId);
    const resolved = await resolveOccurrences(filters);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || resolved.occurrences.length || 100));
    const slice = resolved.occurrences.slice((page - 1) * limit, page * limit);
    res.json({
      from: resolved.from, to: resolved.to, timezone: settings.academicTimezone || '',
      total: resolved.occurrences.length, page, limit,
      // `blocked` is a boolean for clients; the machine-readable reason stays in blockCode.
      occurrences: slice.map((occ) => ({ ...occ, blocked: Boolean(occ.blocked), blockCode: occ.blocked || '' }))
    });
  } catch (error) {
    sendError(res, error, 'Could not resolve attendance occurrences');
  }
}

// Admin / HOD can correct mistakes made by faculty.
export async function listAllAttendance(req, res) {
  try {
    const role = effectiveRole(req);
    const query = { collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId) };
    if (role === 'hod') {
      const semesters = await Semester.find({ courseId: req.user.departmentId }).select('semesterId -_id').lean();
      const subjectIds = await Subject.distinct('subjectId', { semesterId: { $in: semesters.map((s) => s.semesterId) } });
      query.subjectId = { $in: subjectIds };
    }
    if (req.query.subjectId) {
      if (query.subjectId && !query.subjectId.$in.includes(req.query.subjectId)) {
        return res.status(403).json({ message: 'Subject is outside your department' });
      }
      query.subjectId = req.query.subjectId;
    }
    if (req.query.rollno) query.rollno = req.query.rollno;
    if (req.query.status) {
      if (!['Present', 'Absent'].includes(req.query.status)) return res.status(400).json({ message: 'Invalid status filter' });
      query.status = req.query.status;
    }
    if (req.query.from || req.query.to) {
      query.attendanceDate = {};
      if (req.query.from) query.attendanceDate.$gte = new Date(req.query.from);
      if (req.query.to) query.attendanceDate.$lte = new Date(`${req.query.to}T23:59:59.999Z`);
    }
    const rows = await Attendance.find(query).sort({ attendanceDate: -1 }).limit(1000).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch attendance');
  }
}

export async function updateAttendanceRecord(req, res) {
  try {
    const status = req.body.status;
    if (status !== undefined && !['Present', 'Absent'].includes(status)) {
      return res.status(400).json({ message: 'Status must be Present or Absent' });
    }
    const existing = await Attendance.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Attendance record not found' });
    if (!sameCollege(req, existing.collegeId)) {
      return res.status(403).json({ message: 'Attendance record belongs to another college' });
    }
    const role = effectiveRole(req);
    if (role === 'hod') {
      const semesters = await Semester.find({ courseId: req.user.departmentId }).select('semesterId -_id').lean();
      const subjectIds = await Subject.distinct('subjectId', { semesterId: { $in: semesters.map((s) => s.semesterId) } });
      if (!subjectIds.includes(existing.subjectId)) return res.status(403).json({ message: 'Attendance record is outside your department' });
    }
    let session = null;
    if (existing.sessionId) session = await AttendanceSession.findById(existing.sessionId).lean();
    if (!session) {
      const day = new Date(existing.attendanceDate);
      session = await AttendanceSession.findOne({
        subjectId: existing.subjectId, attendanceDate: day,
        ...(existing.occurrenceKey ? { occurrenceKey: existing.occurrenceKey } : {})
      }).lean();
    }
    if (session && ['Finalized', 'Locked'].includes(session.status)) {
      return res.status(423).json({ message: 'This attendance session is finalized or locked. Use the correction workflow.', code: 'SESSION_LOCKED' });
    }
    const data = {};
    if (status) data.status = status;
    if (req.body.attendanceDate) data.attendanceDate = new Date(req.body.attendanceDate);
    if (req.body.subjectId) data.subjectId = req.body.subjectId;
    if (req.body.rollno) data.rollno = req.body.rollno;
    if (req.body.facultyId) data.facultyId = req.body.facultyId;
    data.markedBy = req.user.identifier;
    data.markedAt = new Date();
    data.source = 'correction';
    const doc = await Attendance.findByIdAndUpdate(req.params.id, { $set: data, $inc: { version: 1 } }, {
      new: true, runValidators: true
    }).lean();
    if (session) await refreshSessionCounts(session._id);
    await recordAuthority(req, {
      action: 'attendance-record-updated', entityType: 'Attendance', entityId: req.params.id,
      fromStatus: existing.status, toStatus: status || existing.status,
      comment: `Updated by ${req.user.identifier}`, reference: existing.occurrenceKey || ''
    });
    emitSync('attendance.corrected', { users: [existing.rollno], roles: ['faculty', 'hod', 'admin'], departments: [] },
      { resourceId: existing.subjectId, version: Date.now() });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update attendance');
  }
}

export async function deleteAttendanceRecord(req, res) {
  try {
    const existing = await Attendance.findById(req.params.id).lean();
    if (!existing) return res.status(404).json({ message: 'Attendance record not found' });
    if (!sameCollege(req, existing.collegeId)) {
      return res.status(403).json({ message: 'Attendance record belongs to another college' });
    }
    const role = effectiveRole(req);
    if (role === 'hod') {
      const semesters = await Semester.find({ courseId: req.user.departmentId }).select('semesterId -_id').lean();
      const subjectIds = await Subject.distinct('subjectId', { semesterId: { $in: semesters.map((s) => s.semesterId) } });
      if (!subjectIds.includes(existing.subjectId)) return res.status(403).json({ message: 'Attendance record is outside your department' });
    }
    let session = null;
    if (existing.sessionId) session = await AttendanceSession.findById(existing.sessionId).lean();
    if (session && ['Finalized', 'Locked'].includes(session.status)) {
      return res.status(423).json({ message: 'This attendance session is finalized or locked. Use the correction workflow.', code: 'SESSION_LOCKED' });
    }
    const doc = await Attendance.findByIdAndDelete(req.params.id);
    if (session) await refreshSessionCounts(session._id);
    await recordAuthority(req, {
      action: 'attendance-record-deleted', entityType: 'Attendance', entityId: req.params.id,
      toStatus: 'Deleted', comment: `Deleted by ${req.user.identifier}`, reference: existing.occurrenceKey || ''
    });
    emitSync('attendance.corrected', { users: [existing.rollno], roles: ['faculty', 'hod', 'admin'] },
      { resourceId: existing.subjectId, version: Date.now() });
    res.json({ message: 'Attendance record deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete attendance');
  }
}


// POST /api/attendance/sessions/open { subjectId, date, section?, labGroup?, slotId? }
// Opens (or returns) the register of one authorized effective occurrence.
export async function openSession(req, res) {
  try {
    const { subjectId } = req.body;
    const date = String(req.body.date || req.body.attendanceDate || '').slice(0, 10);
    if (!subjectId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ message: 'subjectId and a YYYY-MM-DD date are required' });
    }
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const settings = await getSettings();
    const auth = await registerAuthorization(req, subject, { ...req.body, attendanceDate: date }, settings);
    if (auth.error) return res.status(auth.error.status).json({ message: auth.error.message, ...(auth.error.code ? { code: auth.error.code } : {}) });
    const { day, dateKey, rawCollege, access } = auth;
    if (!access.matched) {
      return res.status(409).json({ message: 'No published timetable class exists for this subject on that date', code: 'NO_OCCURRENCE' });
    }
    const occurrenceKey = access.occurrenceKey || '';
    const existing = await findRegisterSession({
      subjectId, day, section: req.body.section || '', labGroup: req.body.labGroup || '', occurrenceKey
    });
    const windowBlock = attendanceWindowBlock({
      dateKey, occurrence: access.occurrence || null, settings, role: effectiveRole(req), sessionStatus: existing?.status || ''
    });
    if (windowBlock) return res.status(windowBlock.status).json({ message: windowBlock.message, code: windowBlock.code });
    if (existing && existing.status !== 'Scheduled') {
      return res.json({ message: `Attendance session is ${existing.status}`, session: existing, opened: false });
    }
    const occFields = occurrenceFields(access, settings, dateKey);
    let session = existing;
    if (!session) {
      try {
        session = await AttendanceSession.create({
          subjectId, semesterId: subject.semesterId, collegeId: resolveCollegeId(rawCollege || req.collegeId),
          courseId: subject.courseId || '', section: req.body.section || '', labGroup: req.body.labGroup || '',
          facultyId: req.user.identifier, attendanceDate: day, status: 'Scheduled', version: 0,
          slotId: occFields.slotId || '', occurrenceKey, originalOccurrenceKey: occFields.originalOccurrenceKey || '',
          changeId: occFields.changeId || '', occurrenceType: occFields.occurrenceType || '',
          room: occFields.room || '', timezone: occFields.timezone || '', academicDateKey: dateKey,
          durationMinutes: occFields.classDurationMinutes || 0,
          scheduledFacultyId: access.occurrence?.originalFacultyId || access.occurrence?.facultyId || ''
        });
      } catch (error) {
        if (error?.code !== 11000) throw error;
        session = await findRegisterSession({ subjectId, day, section: req.body.section || '', labGroup: req.body.labGroup || '', occurrenceKey });
        if (session && session.status !== 'Scheduled') {
          return res.json({ message: `Attendance session is ${session.status}`, session, opened: false });
        }
      }
    }
    const transition = await transitionSession({
      sessionId: session._id, action: 'open', actor: req.user.identifier, actingRole: effectiveRole(req),
      expectedVersion: session.version || 0, extra: { facultyId: req.user.identifier }
    });
    if (!transition.ok) return res.status(transition.status || 409).json({ message: transition.message, code: transition.code });
    await recordAuthority(req, {
      action: 'attendance-opened', entityType: 'AttendanceSession', entityId: session._id,
      fromStatus: 'Scheduled', toStatus: 'Open', reference: occurrenceKey, originalOccurrence: occurrenceKey,
      departmentId: subject.courseId || ''
    });
    emitSync('attendance.updated', { users: [], roles: ['faculty', 'hod'], departments: [subject.courseId || ''] },
      { resourceId: subjectId, version: Date.now() });
    res.status(201).json({ message: 'Attendance session opened', session: transition.session, opened: true });
  } catch (error) {
    sendError(res, error, 'Could not open attendance session');
  }
}

// POST /api/attendance/sessions/:id/delivery { topicCovered, deliveredMinutes, teachingRemarks?, actualStartTime?, actualEndTime? }
// The conducting faculty (or the department HOD) confirms class delivery.
// Repeating the same confirmation is a no-op, so retries never duplicate credit.
export async function confirmDelivery(req, res) {
  try {
    const loaded = await loadScopedSession(req, req.params.id);
    if (loaded.error) return res.status(loaded.error.status).json({ message: loaded.error.message });
    const { session, subject } = loaded;
    const role = effectiveRole(req);
    if (!['faculty', 'hod'].includes(role)) return res.status(403).json({ message: 'Only the conducting faculty or HOD can confirm delivery' });
    if (!['Submitted', 'Finalized', 'Locked', 'Reopened'].includes(session.status)) {
      return res.status(409).json({ message: 'Submit the attendance register before confirming delivery', code: 'REGISTER_NOT_SUBMITTED' });
    }
    const topic = String(req.body.topicCovered || '').trim();
    const minutes = Number(req.body.deliveredMinutes);
    if (topic.length < 3) return res.status(400).json({ message: 'Enter the topic covered' });
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600 || !Number.isInteger(minutes)) {
      return res.status(400).json({ message: 'Delivered duration must be a whole number of minutes between 1 and 600' });
    }
    const remarks = String(req.body.teachingRemarks || '').trim().slice(0, 500);
    const actualStartTime = String(req.body.actualStartTime || '').trim();
    const actualEndTime = String(req.body.actualEndTime || '').trim();
    for (const t of [actualStartTime, actualEndTime]) {
      if (t && !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return res.status(400).json({ message: 'Times must be HH:MM' });
    }
    if (actualStartTime && actualEndTime && actualEndTime <= actualStartTime) {
      return res.status(400).json({ message: 'Actual end time must be after the start time' });
    }
    const same = session.deliveryConfirmedAt && session.topicCovered === topic
      && Number(session.deliveredMinutes) === minutes && (session.teachingRemarks || '') === remarks;
    if (same) return res.json({ message: 'Delivery already confirmed', session, replayed: true });
    const previous = {
      topicCovered: session.topicCovered || '', deliveredMinutes: session.deliveredMinutes || 0,
      deliveryConfirmed: Boolean(session.deliveryConfirmed)
    };
    const updated = await AttendanceSession.findOneAndUpdate(
      { _id: session._id, version: Number(session.version || 0) },
      {
        $set: {
          topicCovered: topic, deliveredMinutes: minutes, teachingRemarks: remarks,
          actualStartTime, actualEndTime,
          deliveryConfirmed: true, deliveryConfirmedBy: req.user.identifier, deliveryConfirmedAt: new Date()
        },
        $inc: { version: 1 },
        $push: { lifecycleHistory: { action: 'confirm-delivery', fromStatus: session.status, toStatus: session.status, reason: topic, user: req.user.identifier, actingRole: role, at: new Date() } }
      },
      { new: true }
    ).lean();
    if (!updated) return res.status(409).json({ message: 'The session changed concurrently. Reload and try again.', code: 'STALE_VERSION' });
    await recordAuthority(req, {
      action: previous.deliveryConfirmed && session.deliveryConfirmedAt ? 'class-delivery-adjusted' : 'class-delivery-confirmed',
      entityType: 'AttendanceSession', entityId: session._id,
      fromStatus: session.status, toStatus: session.status, comment: topic,
      departmentId: subject?.courseId || '', reference: session.occurrenceKey || '',
      previousValues: previous,
      updatedValues: { topicCovered: topic, deliveredMinutes: minutes, deliveryConfirmed: true }
    });
    emitSync('workload.updated', { users: [], roles: ['faculty', 'hod', 'dean', 'admin'], departments: [subject?.courseId || ''] },
      { resourceId: session.subjectId, version: Date.now() });
    res.json({ message: 'Class delivery confirmed', session: updated });
  } catch (error) {
    sendError(res, error, 'Could not confirm class delivery');
  }
}

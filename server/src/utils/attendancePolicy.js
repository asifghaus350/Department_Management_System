import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import LeaveRequest from '../models/LeaveRequest.js';
import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import { classesCanMiss, classesNeeded, DEFAULT_MIN_ATTENDANCE, resolveThreshold } from './attendance.js';
import { slotAppliesTo, effectiveChangeFilter } from './schedule.js';

// Attendance dates are stored as UTC midnight of the class date.
export const dateKey = (value) => new Date(value).toISOString().slice(0, 10);
const same = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
const blank = (v) => !String(v || '').trim();

export function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// A submitted register can be changed by the faculty only for `attendanceLockDays`
// after the class; after that changes need the correction workflow (HOD approval).
export function isRegisterLocked(date, settings) {
  const days = Number(settings?.attendanceLockDays ?? 3);
  const limit = new Date(`${todayKey()}T00:00:00.000Z`);
  limit.setUTCDate(limit.getUTCDate() - days);
  return new Date(`${dateKey(date)}T00:00:00.000Z`) < limit;
}

const SESSION_COUNTED_STATUSES = new Set(['Submitted', 'Finalized', 'Locked', 'Reopened']);

// Step 04.7 - configured status policy. Defaults reproduce the established
// Present/Absent behaviour: Late/Excused are accepted only when enabled, a
// Late mark earns `attendanceLateWeight` credit (1 = full credit) and an
// Excused mark is excluded from the denominator unless configured otherwise.
export const ATTENDANCE_STATUSES = ['Present', 'Absent', 'Late', 'Excused'];
export function attendanceStatusPolicy(settings = {}) {
  const weight = Number(settings.attendanceLateWeight);
  const excused = String(settings.attendanceExcusedPolicy || 'exclude');
  return {
    lateEnabled: settings.attendanceLateEnabled === true,
    excusedEnabled: settings.attendanceExcusedEnabled === true,
    lateWeight: Number.isFinite(weight) && weight >= 0 && weight <= 1 ? weight : 1,
    excusedPolicy: ['exclude', 'present', 'absent'].includes(excused) ? excused : 'exclude',
    basis: 'count'
  };
}
/** Statuses a register may record under the configured policy. */
export function allowedAttendanceStatuses(settings = {}) {
  const policy = attendanceStatusPolicy(settings);
  return ATTENDANCE_STATUSES.filter((s) => (s !== 'Late' || policy.lateEnabled) && (s !== 'Excused' || policy.excusedEnabled));
}

/**
 * Loads everything needed to evaluate attendance for many students at once.
 * students: [{ rollno, section, labGroup, enrolledOn, semesterId, semesterHistory }]
 */
export async function loadAttendanceContext(students, subjectIds, { from, to } = {}) {
  const rollnos = students.map((s) => s.rollno);
  const dateFilter = {};
  if (from || to) {
    dateFilter.attendanceDate = {};
    if (from) dateFilter.attendanceDate.$gte = new Date(`${String(from).slice(0, 10)}T00:00:00.000Z`);
    if (to) dateFilter.attendanceDate.$lte = new Date(`${String(to).slice(0, 10)}T23:59:59.999Z`);
  }
  const [records, sessions, leaves, slots, openCorrections] = await Promise.all([
    Attendance.find({ rollno: { $in: rollnos }, subjectId: { $in: subjectIds }, ...dateFilter })
      .sort({ attendanceDate: -1 }).lean(),
    AttendanceSession.find({ subjectId: { $in: subjectIds } }).lean(),
    LeaveRequest.find({ applicantId: { $in: rollnos }, role: 'student', status: 'Approved' }).lean(),
    Timetable.find({ subjectId: { $in: subjectIds } })
      .select('_id subjectId semesterId section labGroup batch programmeId batchId programmeApprovalId').lean(),
    AttendanceCorrection.find({ rollno: { $in: rollnos }, raisedBy: 'student' }).sort({ createdAt: -1 }).lean()
  ]);
  const cancelledSessions = sessions.filter((s) => s.status === 'Cancelled');
  const cancelledChanges = slots.length
    ? await TimetableChange.find({
      slotId: { $in: slots.map((s) => s._id) },
      type: { $in: ['Cancelled', 'Rescheduled'] },
      $and: [effectiveChangeFilter()]
    }).lean()
    : [];
  const slotMap = Object.fromEntries(slots.map((s) => [String(s._id), s]));
  const sessionById = Object.fromEntries(sessions.map((s) => [String(s._id), s]));
  const sessionByOccurrence = {};
  for (const s of sessions) {
    if (s.occurrenceKey) sessionByOccurrence[s.occurrenceKey] = s;
  }
  return {
    records,
    sessions,
    cancelledSessions,
    sessionById,
    sessionByOccurrence,
    cancelledChanges: cancelledChanges.map((c) => ({ ...c, slot: slotMap[String(c.slotId)] })).filter((c) => c.slot),
    leaves,
    openCorrections
  };
}

function sessionAppliesToRecord(session, record) {
  if (record.sessionId && String(session._id) === String(record.sessionId)) return true;
  if (record.occurrenceKey && session.occurrenceKey && record.occurrenceKey === session.occurrenceKey) return true;
  if (session.subjectId !== record.subjectId) return false;
  const dayA = dateKey(session.attendanceDate);
  const dayB = dateKey(record.attendanceDate);
  if (dayA !== dayB) return false;
  // Legacy rows have no section/labGroup and apply to the whole subject/date.
  if (!blank(session.section) && !blank(record.section) && !same(session.section, record.section)) return false;
  if (!blank(session.labGroup) && !blank(record.labGroup) && !same(session.labGroup, record.labGroup)) return false;
  return true;
}

/**
 * Deduplicate by occurrence identity (occurrenceKey/change/session) so a
 * substitute and original faculty can never double-count the same class while
 * a distinct makeup on the same date remains a separate counted class.
 */
function dedupeRecords(records) {
  const chosen = new Map();
  const ordered = [...records].sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
  for (const r of ordered) {
    const day = dateKey(r.attendanceDate);
    const identity = r.occurrenceKey || r.changeId || (r.slotId ? `${r.slotId}|${day}` : '');
    const key = `${r.rollno}|${r.subjectId}|${day}|${identity}`;
    if (!chosen.has(key)) chosen.set(key, r);
  }
  return [...chosen.values()];
}

// Marks every record of one student as counted or not, and why.
export function evaluateRecords(student, ctx, settings = {}) {
  const enrolled = student.enrolledOn ? dateKey(student.enrolledOn) : '';
  const exited = student.exitedOn ? dateKey(student.exitedOn) : '';
  const myLeaves = ctx.leaves.filter((l) => l.applicantId === student.rollno);
  const leaveOn = (key) => myLeaves.find((l) => dateKey(l.fromDate) <= key && key <= dateKey(l.toDate));
  const corrections = ctx.openCorrections.filter((c) => c.rollno === student.rollno);
  const ownRecords = dedupeRecords(ctx.records.filter((r) => r.rollno === student.rollno));
  const requireFinalization = settings.attendanceRequireFinalization === true;
  const policy = attendanceStatusPolicy(settings);

  return ownRecords.map((r) => {
    const key = dateKey(r.attendanceDate);
    let counted = true;
    let effective = r.status;
    let note = '';
    const session = r.sessionId ? ctx.sessionById[String(r.sessionId)] : null;
    const occurrenceSession = r.occurrenceKey ? ctx.sessionByOccurrence[r.occurrenceKey] : null;
    const matchedSession = session || occurrenceSession || null;

    const cancelledSession = ctx.cancelledSessions.find((s) => sessionAppliesToRecord(s, r));
    const cancelledChange = ctx.cancelledChanges.find((c) => {
      if (!slotAppliesTo(c.slot, {
        section: student.section || r.section || '',
        labGroup: student.labGroup || r.labGroup || '',
        batch: student.batch || student.batchId || '',
        programme: student.programmeApprovalId || ''
      })) return false;
      if (c.slot.subjectId !== r.subjectId) return false;
      const slotId = String(c.slotId);
      const originalKey = `${slotId}|${c.date}`;
      if (r.occurrenceKey) return r.occurrenceKey === originalKey;
      if (r.slotId) return String(r.slotId) === slotId && key === c.date && c.type === 'Cancelled';
      return key === c.date && (c.type === 'Cancelled'
        || (c.type === 'Rescheduled' && c.newDate && c.newDate !== c.date));
    });

    if (cancelledSession || cancelledChange) {
      counted = false;
      effective = 'Cancelled';
      note = 'Class was cancelled or rescheduled away';
    } else if (enrolled && key < enrolled) {
      counted = false;
      effective = 'Not counted';
      note = 'Before your enrolment date';
    } else if (exited && key >= exited) {
      counted = false;
      effective = 'Not counted';
      note = 'On or after your exit date';
    } else if (requireFinalization && (!matchedSession || !['Finalized', 'Locked'].includes(matchedSession.status))) {
      counted = false;
      effective = 'Not finalized';
      note = 'Session has not been finalized';
    } else if (r.status === 'Absent') {
      const leave = leaveOn(key);
      if (leave?.type === 'OD' && settings.odCountsAsPresent !== false) {
        effective = 'OD';
        note = 'Approved on-duty counted as present';
      } else if (leave && leave.type !== 'OD' && settings.leaveExcludedFromAttendance) {
        counted = false;
        effective = 'Leave';
        note = 'Approved leave is not counted';
      }
    } else if (r.status === 'Late') {
      effective = 'Late';
      note = policy.lateWeight < 1 ? `Late counted with ${policy.lateWeight} credit` : 'Late counted as present';
    } else if (r.status === 'Excused') {
      effective = 'Excused';
      if (policy.excusedPolicy === 'exclude') {
        counted = false;
        note = 'Excused absence is not counted';
      } else {
        note = policy.excusedPolicy === 'present' ? 'Excused absence counted as present' : 'Excused absence counted as absent';
      }
    }
    // Credit earned towards the attendance ratio for one counted class.
    let credit = 0;
    if (counted) {
      if (r.status === 'Present' || effective === 'OD') credit = 1;
      else if (r.status === 'Late') credit = policy.lateWeight;
      else if (r.status === 'Excused' && policy.excusedPolicy === 'present') credit = 1;
    }
    const correction = corrections.find((c) => String(c.attendanceId) === String(r._id)) || null;
    return {
      _id: r._id,
      date: key,
      subjectId: r.subjectId,
      facultyId: r.facultyId,
      section: r.section || '',
      labGroup: r.labGroup || '',
      occurrenceKey: r.occurrenceKey || '',
      changeId: r.changeId || '',
      occurrenceType: r.occurrenceType || '',
      sessionId: r.sessionId || matchedSession?._id || null,
      sessionStatus: matchedSession?.status || '',
      status: r.status,
      effective,
      counted,
      present: counted && (r.status === 'Present' || effective === 'OD' || r.status === 'Late'
        || (r.status === 'Excused' && policy.excusedPolicy === 'present')),
      late: r.status === 'Late',
      excused: r.status === 'Excused',
      credit,
      note,
      locked: isRegisterLocked(r.attendanceDate, settings),
      correction: correction && {
        _id: correction._id,
        status: correction.status,
        stage: correction.stage,
        reason: correction.reason,
        newStatus: correction.newStatus,
        facultyRemark: correction.facultyRemark,
        remark: correction.remark,
        createdAt: correction.createdAt,
        reviewedAt: correction.reviewedAt
      }
    };
  });
}

const creditSum = (records) => Math.round(records.reduce((n, r) => n + Math.round(Number(r.credit || 0) * 100), 0)) / 100;
const percentOf = (credited, total) => (total ? Math.round((credited / total) * 100) : null);

// Same shape as summarizeAttendance(), but `total` means eligible (counted) sessions.
export function summarizeEvaluated(evaluated, subjects, threshold = DEFAULT_MIN_ATTENDANCE) {
  const configured = resolveThreshold(threshold);
  const bySubject = subjects.map((subject) => {
    const own = evaluated.filter((r) => r.subjectId === subject.subjectId);
    const eligible = own.filter((r) => r.counted);
    const total = eligible.length;
    const present = eligible.filter((r) => r.present).length;
    // Credited classes drive the ratio (Late may earn partial credit); summed
    // in hundredths so repeated fractional credit never drifts.
    const credited = creditSum(eligible);
    return {
      subjectId: subject.subjectId,
      subjectName: subject.name,
      total,
      eligible: total,
      present,
      absent: total - present,
      late: eligible.filter((r) => r.late).length,
      excused: own.filter((r) => r.excused).length,
      od: eligible.filter((r) => r.effective === 'OD').length,
      credited,
      excluded: own.length - total,
      percentage: percentOf(credited, total),
      available: total > 0,
      // The shortage flag uses the exact ratio, never the rounded display value.
      short: configured !== null && total > 0 && credited / total < configured / 100,
      shortage: configured !== null && total > 0 && credited / total < configured / 100
        ? Math.round((configured - (credited / total) * 100) * 10) / 10 : 0,
      needed: classesNeeded(credited, total, configured),
      canMiss: classesCanMiss(credited, total, configured)
    };
  });
  // Overall attendance is class-count weighted (sum of credits / sum of
  // eligible classes), never an unweighted average of subject percentages.
  const total = bySubject.reduce((n, s) => n + s.total, 0);
  const present = bySubject.reduce((n, s) => n + s.present, 0);
  const credited = Math.round(bySubject.reduce((n, s) => n + s.credited * 100, 0)) / 100;
  return {
    threshold: configured,
    subjects: bySubject,
    overall: {
      total,
      present,
      absent: total - present,
      late: bySubject.reduce((n, s) => n + s.late, 0),
      excused: bySubject.reduce((n, s) => n + s.excused, 0),
      credited,
      percentage: percentOf(credited, total),
      short: configured !== null && total > 0 && credited / total < configured / 100,
      needed: classesNeeded(credited, total, configured)
    }
  };
}

// One call for many students: { [rollno]: { summary, records } }.
// subjectsOf(student) -> the Subject docs that student is enrolled in.
export async function attendanceFor(students, subjectsOf, settings, options = {}) {
  const allSubjects = new Map();
  students.forEach((st) => subjectsOf(st).forEach((s) => allSubjects.set(s.subjectId, s)));
  const ctx = await loadAttendanceContext(students, [...allSubjects.keys()], options);
  const threshold = settings?.minAttendance ?? DEFAULT_MIN_ATTENDANCE;
  return Object.fromEntries(students.map((st) => {
    const subjects = subjectsOf(st);
    const ids = new Set(subjects.map((s) => s.subjectId));
    const records = evaluateRecords(st, ctx, settings).filter((r) => ids.has(r.subjectId));
    return [st.rollno, { summary: summarizeEvaluated(records, subjects, threshold), records }];
  }));
}

export { SESSION_COUNTED_STATUSES };

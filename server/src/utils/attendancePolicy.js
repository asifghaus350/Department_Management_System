import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import LeaveRequest from '../models/LeaveRequest.js';
import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import { classesCanMiss, classesNeeded, DEFAULT_MIN_ATTENDANCE } from './attendance.js';
import { slotAppliesTo, effectiveChangeFilter } from './schedule.js';

// Attendance dates are stored as UTC midnight of the class date.
export const dateKey = (value) => new Date(value).toISOString().slice(0, 10);
const same = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();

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

/**
 * Loads everything needed to evaluate attendance for many students at once.
 * students: [{ rollno, section, labGroup, enrolledOn, semesterId }]
 */
export async function loadAttendanceContext(students, subjectIds) {
  const rollnos = students.map((s) => s.rollno);
  const [records, cancelledSessions, leaves, slots, openCorrections] = await Promise.all([
    Attendance.find({ rollno: { $in: rollnos }, subjectId: { $in: subjectIds } }).sort({ attendanceDate: -1 }).lean(),
    AttendanceSession.find({ subjectId: { $in: subjectIds }, status: 'Cancelled' }).lean(),
    LeaveRequest.find({ applicantId: { $in: rollnos }, role: 'student', status: 'Approved' }).lean(),
    Timetable.find({ subjectId: { $in: subjectIds } }).select('_id subjectId section labGroup').lean(),
    AttendanceCorrection.find({ rollno: { $in: rollnos }, raisedBy: 'student' }).sort({ createdAt: -1 }).lean()
  ]);
  const cancelledChanges = slots.length
    ? await TimetableChange.find({
      slotId: { $in: slots.map((s) => s._id) },
      type: { $in: ['Cancelled', 'Rescheduled'] },
      $and: [effectiveChangeFilter()]
    }).lean()
    : [];
  const slotMap = Object.fromEntries(slots.map((s) => [String(s._id), s]));
  return {
    records,
    cancelledSessions,
    cancelledChanges: cancelledChanges.map((c) => ({ ...c, slot: slotMap[String(c.slotId)] })).filter((c) => c.slot),
    leaves,
    openCorrections
  };
}

// Marks every record of one student as counted or not, and why.
export function evaluateRecords(student, ctx, settings) {
  const enrolled = student.enrolledOn ? dateKey(student.enrolledOn) : '';
  const cancelled = new Set();
  ctx.cancelledSessions.forEach((s) => {
    if (!s.section || same(s.section, student.section)) cancelled.add(`${s.subjectId}|${dateKey(s.attendanceDate)}`);
  });
  ctx.cancelledChanges.forEach((c) => {
    if (!slotAppliesTo(c.slot, student)) return;
    if (c.type === 'Rescheduled' && c.newDate && c.newDate !== c.date) {
      // Original occurrence was moved away; it is not counted on its old date.
      cancelled.add(`${c.slot.subjectId}|${c.date}`);
    } else if (c.type === 'Cancelled') {
      cancelled.add(`${c.slot.subjectId}|${c.date}`);
    }
  });
  const myLeaves = ctx.leaves.filter((l) => l.applicantId === student.rollno);
  const leaveOn = (key) => myLeaves.find((l) => dateKey(l.fromDate) <= key && key <= dateKey(l.toDate));
  const corrections = ctx.openCorrections.filter((c) => c.rollno === student.rollno);

  return ctx.records.filter((r) => r.rollno === student.rollno).map((r) => {
    const key = dateKey(r.attendanceDate);
    let counted = true;
    let effective = r.status;
    let note = '';
    if (cancelled.has(`${r.subjectId}|${key}`)) {
      counted = false; effective = 'Cancelled'; note = 'Class was cancelled';
    } else if (enrolled && key < enrolled) {
      counted = false; effective = 'Not counted'; note = 'Before your enrolment date';
    } else if (r.status === 'Absent') {
      const leave = leaveOn(key);
      if (leave?.type === 'OD' && settings.odCountsAsPresent !== false) {
        effective = 'OD'; note = 'Approved on-duty counted as present';
      } else if (leave && leave.type !== 'OD' && settings.leaveExcludedFromAttendance) {
        counted = false; effective = 'Leave'; note = 'Approved leave is not counted';
      }
    }
    const correction = corrections.find((c) => String(c.attendanceId) === String(r._id)) || null;
    return {
      _id: r._id,
      date: key,
      subjectId: r.subjectId,
      facultyId: r.facultyId,
      status: r.status,
      effective,
      counted,
      present: counted && (r.status === 'Present' || effective === 'OD'),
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

// Same shape as summarizeAttendance(), but `total` means eligible (counted) sessions.
export function summarizeEvaluated(evaluated, subjects, threshold = DEFAULT_MIN_ATTENDANCE) {
  const bySubject = subjects.map((subject) => {
    const own = evaluated.filter((r) => r.subjectId === subject.subjectId);
    const eligible = own.filter((r) => r.counted);
    const total = eligible.length;
    const present = eligible.filter((r) => r.present).length;
    const percentage = total ? Math.round((present / total) * 100) : null;
    return {
      subjectId: subject.subjectId,
      subjectName: subject.name,
      total,
      eligible: total,
      present,
      absent: total - present,
      od: eligible.filter((r) => r.effective === 'OD').length,
      excluded: own.length - total,
      percentage,
      available: total > 0,
      short: total > 0 && percentage < threshold,
      needed: classesNeeded(present, total, threshold),
      canMiss: classesCanMiss(present, total, threshold)
    };
  });
  const total = bySubject.reduce((n, s) => n + s.total, 0);
  const present = bySubject.reduce((n, s) => n + s.present, 0);
  return {
    threshold,
    subjects: bySubject,
    overall: { total, present, absent: total - present, percentage: total ? Math.round((present / total) * 100) : null }
  };
}

// One call for many students: { [rollno]: { summary, records } }.
// subjectsOf(student) -> the Subject docs that student is enrolled in.
export async function attendanceFor(students, subjectsOf, settings) {
  const allSubjects = new Map();
  students.forEach((st) => subjectsOf(st).forEach((s) => allSubjects.set(s.subjectId, s)));
  const ctx = await loadAttendanceContext(students, [...allSubjects.keys()]);
  const threshold = settings.minAttendance ?? DEFAULT_MIN_ATTENDANCE;
  return Object.fromEntries(students.map((st) => {
    const subjects = subjectsOf(st);
    const ids = new Set(subjects.map((s) => s.subjectId));
    const records = evaluateRecords(st, ctx, settings).filter((r) => ids.has(r.subjectId));
    return [st.rollno, { summary: summarizeEvaluated(records, subjects, threshold), records }];
  }));
}

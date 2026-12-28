/**
 * Step 04.7 - role-scoped academic reporting engine.
 *
 * Every report is derived from authoritative database collections through the
 * centralized occurrence resolver, attendance policy helpers, roster service
 * and duration-weighted workload service. No report fabricates statistics or
 * hardcodes institutional thresholds (settings.minAttendance is used).
 */
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Course from '../models/Course.js';
import Faculty from '../models/Faculty.js';
import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import AuditLog from '../models/AuditLog.js';
import { getSettings } from '../utils/settings.js';
import { resolveThreshold } from '../utils/attendance.js';
import {
  loadAttendanceContext, evaluateRecords, summarizeEvaluated, dateKey as policyDateKey
} from '../utils/attendancePolicy.js';
import { resolveOccurrences, academicToday, dateRangeKeys } from './academicOccurrence.js';
import { computeWorkload, workloadPublicRow } from './workloadService.js';
import { eligibleStatuses } from './rosterService.js';
import { collegeIdQuery, resolveCollegeId } from '../middleware/collegeScope.js';

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const effectiveRole = (req) => req.actingRole || req.user?.activeRole || req.user?.role || '';
const str = (value) => String(value ?? '').trim();
const blank = (value) => !str(value);
const dayKey = (value) => {
  if (!value) return '';
  if (typeof value === 'string' && YMD.test(value.slice(0, 10))) return value.slice(0, 10);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

export class ReportError extends Error {
  constructor(message, status = 400, code = 'REPORT_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const badRequest = (message) => new ReportError(message, 400, 'VALIDATION_ERROR');
const forbidden = (message) => new ReportError(message, 403, 'REPORT_FORBIDDEN');

export const REPORT_CATALOG = {
  student_attendance_summary: {
    title: 'Student attendance summary',
    description: 'Per-student, per-subject eligible attendance under the configured policy.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  student_attendance_detail: {
    title: 'Student attendance detail',
    description: 'Occurrence-level attendance rows with effective status and policy notes.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  student_shortage_report: {
    title: 'Student attendance shortage report',
    description: 'Students below the configured attendance threshold with classes needed.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'portrait'
  },
  subject_attendance_summary: {
    title: 'Subject attendance summary',
    description: 'Aggregated eligible attendance per subject, section and academic scope.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  class_attendance_register: {
    title: 'Class attendance register',
    description: 'Authoritative register rows per student for the selected classes.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  daily_attendance_summary: {
    title: 'Daily attendance summary',
    description: 'Date-wise attendance totals and register status per subject and section.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  attendance_defaulters: {
    title: 'Attendance defaulters',
    description: 'Students whose overall or subject attendance is below the configured threshold.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  attendance_corrections: {
    title: 'Attendance correction audit report',
    description: 'Correction requests with current stage, decision authority and history.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  attendance_sessions: {
    title: 'Attendance sessions',
    description: 'Lifecycle state, delivery confirmation and counts for class sessions.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  attendance_audit: {
    title: 'Attendance and reporting audit trail',
    description: 'Role-scoped authoritative audit entries for attendance, corrections and exports.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  faculty_workload_summary: {
    title: 'Faculty workload summary',
    description: 'Duration-weighted scheduled, delivered, cancelled, substitute and makeup work.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  faculty_workload_detail: {
    title: 'Faculty workload detail',
    description: 'Occurrence-level workload attribution lines with duration and delivery state.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  department_workload_summary: {
    title: 'Department workload summary',
    description: 'Department-level teaching workload totals and utilisation against configured hours.',
    roles: ['hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  timetable_occurrences: {
    title: 'Effective timetable occurrences',
    description: 'Published timetable occurrences after cancellations, reschedules, makeups and substitutions.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  timetable_schedule: {
    title: 'Timetable schedule',
    description: 'Printable effective timetable for a student, faculty member, section, department or room over a period.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  cancelled_classes: {
    title: 'Cancelled classes',
    description: 'Class occurrences cancelled through the approved timetable-change workflow.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'portrait'
  },
  rescheduled_makeup_classes: {
    title: 'Rescheduled and makeup classes',
    description: 'Rescheduled originals and the corresponding moved or makeup occurrences.',
    roles: ['student', 'faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  substitution_report: {
    title: 'Substitution report',
    description: 'Approved substitutions with original and substitute faculty and delivery status.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  faculty_attendance_compliance: {
    title: 'Faculty attendance compliance',
    description: 'Scheduled versus delivered sessions and register completion per faculty member.',
    roles: ['faculty', 'hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  department_attendance_summary: {
    title: 'Department attendance summary',
    description: 'Aggregated student attendance, shortages and session delivery per department.',
    roles: ['hod', 'dean', 'admin'],
    orientation: 'landscape'
  },
  institutional_attendance_overview: {
    title: 'Institutional attendance overview',
    description: 'College-wide attendance, shortage and workload overview by department.',
    roles: ['dean', 'admin'],
    orientation: 'landscape'
  }
};

export function catalogForRole(role) {
  return Object.entries(REPORT_CATALOG)
    .filter(([, meta]) => meta.roles.includes(role))
    .map(([type, meta]) => ({ type, ...meta }));
}

/** Validate query filters and normalise pagination/date parameters. */
export function parseReportFilters(query = {}, settings = {}) {
  const filters = {};
  const textKeys = ['departmentId', 'courseId', 'semesterId', 'subjectId', 'section', 'labGroup', 'facultyId', 'rollno', 'status', 'stage', 'action', 'entityType', 'actor', 'attribution', 'format', 'room'];
  for (const key of textKeys) {
    if (query[key] !== undefined && str(query[key]) !== '') {
      if (str(query[key]).length > 120) throw badRequest(`${key} filter is too long`);
      filters[key] = str(query[key]);
    }
  }
  if (filters.courseId && !filters.departmentId) filters.departmentId = filters.courseId;
  if (filters.departmentId && filters.courseId && filters.departmentId !== filters.courseId) {
    throw badRequest('departmentId and courseId filters disagree');
  }
  for (const key of ['from', 'to']) {
    if (query[key] !== undefined && str(query[key]) !== '') {
      const value = str(query[key]).slice(0, 10);
      if (!YMD.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())) {
        throw badRequest(`${key} must be a valid YYYY-MM-DD date`);
      }
      filters[key] = value;
    }
  }
  if (filters.from && filters.to && filters.from > filters.to) {
    throw badRequest('"from" must not be after "to"');
  }
  if (filters.from && filters.to) {
    const span = Math.round((new Date(`${filters.to}T00:00:00Z`) - new Date(`${filters.from}T00:00:00Z`)) / 86400000);
    if (span > 366) throw badRequest('Date range cannot exceed 366 days');
  }
  if (query.threshold !== undefined && str(query.threshold) !== '') {
    const threshold = Number(query.threshold);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
      throw badRequest('threshold must be a number between 0 and 100');
    }
    filters.threshold = threshold;
  }
  if (query.delivered !== undefined && str(query.delivered) !== '') {
    if (!['true', 'false'].includes(str(query.delivered))) throw badRequest('delivered must be true or false');
    filters.delivered = str(query.delivered);
  }
  const maxPageSize = Math.min(200, Math.max(5, Number(settings.reportPageSize) || 25));
  const requestedLimit = Number(query.limit);
  filters.limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(200, Math.max(1, Math.floor(requestedLimit)))
    : maxPageSize;
  const requestedPage = Number(query.page);
  filters.page = Number.isFinite(requestedPage) && requestedPage >= 1 ? Math.floor(requestedPage) : 1;
  if (filters.format && !['csv', 'xlsx', 'pdf'].includes(filters.format)) {
    throw badRequest('format must be csv, xlsx or pdf');
  }
  return filters;
}

/** Effective role/college and allowed department scope for a request. */
export async function resolveReportScope(req) {
  const role = effectiveRole(req);
  if (!['student', 'faculty', 'hod', 'dean', 'admin'].includes(role)) {
    throw forbidden('Reporting is not available for this role');
  }
  const rawCollegeId = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
  const collegeMatch = collegeIdQuery(rawCollegeId);
  const scope = {
    role,
    collegeId: rawCollegeId,
    collegeMatch,
    identifier: req.user?.identifier || '',
    name: req.user?.name || '',
    departmentId: '',
    departmentIds: null,
    schoolId: '',
    facultyId: '',
    rollno: '',
    isActing: Boolean(req.authority?.isActing),
    actingAssignmentId: req.authority?.actingAssignmentId || '',
    permissions: req.authority?.permissions || [],
    facultyTeaching: null,
    student: null
  };
  if (role === 'student') {
    scope.rollno = req.user.identifier;
    scope.student = await Student.findOne({ rollno: scope.rollno, collegeId: collegeMatch }).lean();
    if (!scope.student) throw forbidden('Student record is outside this college');
    scope.departmentId = scope.student.courseId || '';
    scope.departmentIds = scope.departmentId ? [scope.departmentId] : [];
  } else if (role === 'faculty') {
    scope.facultyId = req.user.identifier;
    scope.departmentId = req.user.departmentId || '';
    scope.facultyTeaching = await loadFacultyTeaching(scope);
  } else if (role === 'hod') {
    scope.departmentId = req.authority?.departmentId || req.user?.departmentId || '';
    if (!scope.departmentId) throw forbidden('No department is assigned to this HOD authority');
    scope.schoolId = req.authority?.schoolId || req.user?.schoolId || '';
    scope.departmentIds = [scope.departmentId];
  } else if (role === 'dean') {
    scope.schoolId = req.authority?.schoolId || req.user?.schoolId || '';
    if (!scope.schoolId) throw forbidden('No school is assigned to this Dean authority');
    const courses = await Course.find({ schoolId: scope.schoolId, collegeId: collegeMatch }).select('courseId -_id').lean();
    scope.departmentIds = courses.map((c) => c.courseId).filter(Boolean);
  } else {
    scope.departmentIds = null;
  }
  return scope;
}

/** Narrow department scope using a validated filter; rejects cross-scope filters. */
export async function resolveDepartmentFilter(scope, filters, req) {
  const requested = filters.departmentId || '';
  if (scope.role === 'student') {
    if (requested && requested !== scope.departmentId) throw forbidden('Department is outside your scope');
    return scope.departmentId ? [scope.departmentId] : [];
  }
  if (scope.role === 'faculty') {
    if (requested && scope.departmentId && requested !== scope.departmentId) {
      throw forbidden('Department is outside your teaching scope');
    }
    return scope.departmentId ? [scope.departmentId] : null;
  }
  if (scope.role === 'hod') {
    if (requested && requested !== scope.departmentId) throw forbidden('Department is outside your HOD scope');
    return [scope.departmentId];
  }
  if (scope.role === 'dean') {
    const allowed = scope.departmentIds || [];
    if (requested && !allowed.includes(requested)) throw forbidden('Department does not belong to your school');
    return requested ? [requested] : allowed;
  }
  // Admin: validate requested department exists in the same college.
  if (requested) {
    const exists = await Course.exists({ courseId: requested, collegeId: scope.collegeMatch });
    if (!exists) throw forbidden('Department does not belong to this college');
    return [requested];
  }
  const courses = await Course.find({ collegeId: scope.collegeMatch }).select('courseId -_id').lean();
  return courses.length ? courses.map((c) => c.courseId).filter(Boolean) : null;
}

async function loadFacultyTeaching(scope) {
  const [allocations, slots, sessions, changes] = await Promise.all([
    TeachingAllocation.find({ facultyId: scope.facultyId, status: 'Approved', collegeId: scope.collegeMatch }).lean(),
    Timetable.find({ facultyId: scope.facultyId, collegeId: scope.collegeMatch })
      .select('subjectId semesterId section labGroup').lean(),
    AttendanceSession.find({ facultyId: scope.facultyId, collegeId: scope.collegeMatch })
      .select('subjectId semesterId section labGroup').lean(),
    TimetableChange.find({
      substituteFacultyId: scope.facultyId, status: { $in: ['Approved', 'Completed'] }, collegeId: scope.collegeMatch
    }).select('subjectId semesterId original section labGroup').lean()
  ]);
  const map = new Map();
  const add = (subjectId, row = {}) => {
    if (!subjectId) return;
    if (!map.has(subjectId)) map.set(subjectId, []);
    map.get(subjectId).push({
      section: str(row.section).toUpperCase(),
      labGroup: str(row.labGroup).toUpperCase()
    });
  };
  for (const row of [...allocations, ...slots, ...sessions]) add(row.subjectId, row);
  for (const row of changes) add(row.subjectId || row.original?.subjectId, { section: row.section || row.original?.section, labGroup: row.labGroup || row.original?.labGroup });
  return map;
}

export function facultyCoversStudent(teachingMap, subjectId, student) {
  if (!teachingMap) return true;
  const entries = teachingMap.get(subjectId);
  if (!entries || !entries.length) return false;
  if (entries.some((e) => !e.section && !e.labGroup)) return true;
  const section = str(student.section || student.placement?.section).toUpperCase();
  const labGroup = str(student.labGroup || student.placement?.labGroup).toUpperCase();
  return entries.some((e) => (!e.section || e.section === section) && (!e.labGroup || e.labGroup === labGroup));
}

const studentSemesterIds = (student) => [...new Set([
  student.semesterId,
  ...((student.semesterHistory || []).map((h) => h.semesterId))
].filter(Boolean))];

async function loadCourseMap(scope) {
  const courses = await Course.find({ collegeId: scope.collegeMatch }).lean();
  return Object.fromEntries(courses.map((c) => [c.courseId, c]));
}

async function loadScopedSemesters(scope, departmentIds) {
  const query = {};
  if (departmentIds === null) {
    // Admin with no courses list: still constrain to the licensed college.
    const courses = await Course.find({ collegeId: scope.collegeMatch }).select('courseId -_id').lean();
    const ids = courses.map((c) => c.courseId);
    if (!ids.length) return [];
    query.courseId = { $in: ids };
  } else if (departmentIds.length) {
    query.courseId = { $in: departmentIds };
  } else {
    return [];
  }
  return Semester.find(query).lean();
}

async function loadScopedSubjects(scope, filters, departmentIds, settings) {
  const semesters = await loadScopedSemesters(scope, departmentIds);
  const semesterIds = semesters.map((s) => s.semesterId).filter(Boolean);
  if (filters.semesterId && !semesterIds.includes(filters.semesterId)) {
    throw forbidden('Semester is outside your reporting scope');
  }
  const subjectSemesterIds = filters.semesterId ? [filters.semesterId] : semesterIds;
  const query = { semesterId: { $in: subjectSemesterIds } };
  if (filters.subjectId) query.subjectId = filters.subjectId;
  let subjects = await Subject.find(query).lean();
  const semesterMap = Object.fromEntries(semesters.map((s) => [s.semesterId, s]));
  if (scope.role === 'faculty') {
    const assigned = scope.facultyTeaching || new Map();
    if (filters.subjectId) {
      if (!assigned.has(filters.subjectId)) throw forbidden('Subject is outside your teaching scope');
      subjects = subjects.filter((s) => s.subjectId === filters.subjectId);
    } else {
      subjects = subjects.filter((s) => assigned.has(s.subjectId));
    }
  }
  if (scope.role === 'student') {
    const st = scope.student;
    const mine = new Set(studentSemesterIds(st));
    subjects = subjects.filter((s) => mine.has(s.semesterId));
    if (filters.subjectId && !subjects.some((s) => s.subjectId === filters.subjectId)) {
      throw forbidden('Subject is not part of your enrolment');
    }
    if (subjects.some((s) => s.type === 'Elective')) {
      const approved = new Set(await ElectiveRegistration.distinct('rollno', {
        rollno: st.rollno, status: 'Approved'
      }));
      const approvedSubjects = new Set(await ElectiveRegistration.distinct('subjectId', {
        rollno: st.rollno, status: 'Approved'
      }));
      if (!approved.has(st.rollno)) {
        subjects = subjects.filter((s) => s.type !== 'Elective');
      } else {
        subjects = subjects.filter((s) => s.type !== 'Elective' || approvedSubjects.has(s.subjectId));
      }
    }
  }
  return { subjects, semesters, semesterMap, subjectSemesterMap: Object.fromEntries(subjects.map((s) => [s.subjectId, semesterMap[s.semesterId] || null])) };
}

async function loadScopedStudents(scope, filters, departmentIds, subjects) {
  if (scope.role === 'student') return scope.student ? [{ ...scope.student, _id: scope.student._id }] : [];
  const query = { collegeId: scope.collegeMatch };
  if (departmentIds !== null) {
    if (!departmentIds.length) return [];
    query.courseId = { $in: departmentIds };
  }
  if (filters.semesterId) {
    query.$or = [{ semesterId: filters.semesterId }, { 'semesterHistory.semesterId': filters.semesterId }];
  }
  if (filters.section) query.section = filters.section;
  if (filters.labGroup) query.labGroup = filters.labGroup;
  if (filters.rollno) query.rollno = filters.rollno;
  if (filters.semesterId && filters.section) {
    // Section applies to current placement when filtering historically.
    query.section = filters.section;
  }
  let students = await Student.find(query)
    .select('rollno name enroll courseId semesterId section labGroup batchId programmeApprovalId enrolledOn enrolmentStatus exitedOn semesterHistory collegeId')
    .sort({ rollno: 1 }).lean();
  if (scope.role === 'faculty') {
    if (filters.facultyId && filters.facultyId !== scope.facultyId) throw forbidden('Faculty filter is outside your scope');
    const subjectIds = new Set(subjects.map((s) => s.subjectId));
    students = students.filter((st) => {
      const semIds = studentSemesterIds(st);
      return subjects.some((s) => subjectIds.has(s.subjectId) && semIds.includes(s.semesterId)
        && facultyCoversStudent(scope.facultyTeaching, s.subjectId, st));
    });
  }
  return students;
}

function subjectsForStudent(student, subjects, scope) {
  const semIds = new Set(studentSemesterIds(student));
  return subjects.filter((subject) => {
    if (!semIds.has(subject.semesterId)) return false;
    if (scope.role === 'faculty' && !facultyCoversStudent(scope.facultyTeaching, subject.subjectId, student)) return false;
    return true;
  });
}

function dateWindow(filters, settings, mode = 'week') {
  const today = academicToday(settings);
  if (filters.from && filters.to) return { from: filters.from, to: filters.to };
  if (mode === 'none') return { from: filters.from || '', to: filters.to || '' };
  if (filters.from && !filters.to) return { from: filters.from, to: filters.from };
  if (!filters.from && filters.to) return { from: filters.to, to: filters.to };
  if (mode === 'month') {
    const end = new Date(`${today}T00:00:00Z`);
    const start = new Date(end.getTime() - 29 * 86400000);
    return { from: start.toISOString().slice(0, 10), to: today };
  }
  // Monday..Sunday containing today (UTC calendar from the academic date key).
  const base = new Date(`${today}T00:00:00Z`);
  const weekday = base.getUTCDay();
  const monday = new Date(base.getTime() - ((weekday + 6) % 7) * 86400000);
  const sunday = new Date(monday.getTime() + 6 * 86400000);
  return { from: monday.toISOString().slice(0, 10), to: sunday.toISOString().slice(0, 10) };
}

const isoDateTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
};
const round1 = (value) => Math.round(Number(value || 0) * 10) / 10;

async function buildAttendanceDataset(scope, filters, departmentIds, settings) {
  const loaded = await loadScopedSubjects(scope, filters, departmentIds, settings);
  const { subjects } = loaded;
  const courseMap = await loadCourseMap(scope);
  let students = await loadScopedStudents(scope, filters, departmentIds, subjects);
  // Current reports only include students whose enrolment status is eligible
  // under the configured policy. A withdrawn/exited student remains visible
  // in an explicit historical window that ends before their exit date.
  const statuses = eligibleStatuses(settings);
  students = students.filter((student) => {
    const status = student.enrolmentStatus || 'Active';
    if (statuses.includes(status)) return true;
    if (student.exitedOn && filters.from) {
      const exitKey = dayKey(student.exitedOn);
      const endKey = filters.to || filters.from;
      return Boolean(exitKey) && endKey < exitKey;
    }
    return false;
  });
  const active = [];
  for (const student of students) {
    if (subjectsForStudent(student, subjects, scope).length) active.push(student);
  }
  const threshold = filters.threshold !== undefined
    ? resolveThreshold(filters.threshold)
    : resolveThreshold(settings);
  const ctx = await loadAttendanceContext(active, subjects.map((s) => s.subjectId), {
    from: filters.from, to: filters.to
  });
  const results = new Map();
  for (const student of active) {
    const mine = subjectsForStudent(student, subjects, scope);
    const ids = new Set(mine.map((s) => s.subjectId));
    const evaluated = evaluateRecords(student, ctx, settings).filter((r) => ids.has(r.subjectId));
    results.set(student.rollno, {
      student,
      subjects: mine,
      evaluated,
      summary: summarizeEvaluated(evaluated, mine, threshold)
    });
  }
  return {
    ...loaded, courseMap, students: active, results, threshold, subjectMap: Object.fromEntries(subjects.map((s) => [s.subjectId, s]))
  };
}

async function loadFacultyMap(scope, departmentIds) {
  const query = { collegeId: scope.collegeMatch };
  if (departmentIds && departmentIds.length) query.departmentId = { $in: departmentIds };
  else if (departmentIds && !departmentIds.length) return {};
  const rows = await Faculty.find(query).select('facultyId name departmentId -_id').lean();
  return Object.fromEntries(rows.map((f) => [f.facultyId, f]));
}

async function loadStudentNameMap(scope, rollnos) {
  if (!rollnos.length) return {};
  const rows = await Student.find({ collegeId: scope.collegeMatch, rollno: { $in: rollnos } })
    .select('rollno name section semesterId courseId -_id').lean();
  return Object.fromEntries(rows.map((s) => [s.rollno, s]));
}

function filterSummary(filters) {
  const labels = {
    from: 'From', to: 'To', departmentId: 'Department', semesterId: 'Semester', subjectId: 'Subject',
    section: 'Section', labGroup: 'Lab group', facultyId: 'Faculty', rollno: 'Roll no', status: 'Status',
    stage: 'Stage', threshold: 'Threshold', raisedBy: 'Raised by', delivered: 'Delivered', attribution: 'Attribution'
  };
  return Object.entries(filters)
    .filter(([key, value]) => labels[key] && value !== '' && value !== undefined && value !== null)
    .map(([key, value]) => ({ key, label: labels[key], value }));
}

async function reportStudentAttendanceSummary(scope, filters, departmentIds, settings) {
  const data = await buildAttendanceDataset(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'rollno', label: 'Roll no', width: 12 },
    { key: 'studentName', label: 'Student', width: 20 },
    { key: 'departmentId', label: 'Department', width: 12 },
    { key: 'semesterId', label: 'Semester', width: 12 },
    { key: 'section', label: 'Section', width: 8 },
    { key: 'subjectId', label: 'Subject code', width: 12 },
    { key: 'subjectName', label: 'Subject', width: 22 },
    { key: 'eligible', label: 'Eligible', width: 8, align: 'right', type: 'number' },
    { key: 'present', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'absent', label: 'Absent', width: 8, align: 'right', type: 'number' },
    { key: 'od', label: 'OD', width: 6, align: 'right', type: 'number' },
    { key: 'excluded', label: 'Excluded', width: 8, align: 'right', type: 'number' },
    { key: 'percentage', label: '%', width: 8, align: 'right', type: 'percentage' },
    { key: 'threshold', label: 'Threshold', width: 9, align: 'right', type: 'number' },
    { key: 'short', label: 'Below threshold', width: 10 },
    { key: 'needed', label: 'Classes needed', width: 10, align: 'right', type: 'number' },
    { key: 'canMiss', label: 'Can miss', width: 9, align: 'right', type: 'number' }
  ];
  const rows = [];
  let totalEligible = 0;
  let totalPresent = 0;
  let totalCredited = 0;
  let shortagePairs = 0;
  for (const entry of data.results.values()) {
    const st = entry.student;
    const placement = st.section || '';
    for (const subject of entry.summary.subjects) {
      const row = {
        rollno: st.rollno,
        studentName: st.name || st.rollno,
        departmentId: st.courseId || '',
        semesterId: subject.semesterId || st.semesterId || '',
        section: placement,
        subjectId: subject.subjectId,
        subjectName: subject.subjectName || subject.subjectId,
        eligible: subject.eligible,
        present: subject.present,
        absent: subject.absent,
        late: subject.late || 0,
        excused: subject.excused || 0,
        od: subject.od,
        credited: subject.credited ?? subject.present,
        excluded: subject.excluded,
        percentage: subject.percentage,
        threshold: data.threshold,
        short: subject.short,
        needed: subject.needed,
        canMiss: subject.canMiss,
        available: subject.available,
        _drilldown: {
          report: 'student_attendance_detail',
          filters: { rollno: st.rollno, subjectId: subject.subjectId, ...(filters.from ? { from: filters.from } : {}), ...(filters.to ? { to: filters.to } : {}) }
        }
      };
      totalEligible += subject.eligible || 0;
      totalPresent += subject.present || 0;
      totalCredited += Math.round((subject.credited ?? subject.present ?? 0) * 100);
      if (subject.short) shortagePairs += 1;
      rows.push(row);
    }
  }
  rows.sort((a, b) => a.rollno.localeCompare(b.rollno) || a.subjectId.localeCompare(b.subjectId));
  return {
    ...REPORT_CATALOG.student_attendance_summary,
    columns, rows,
    summary: {
      students: data.results.size,
      subjects: data.subjects.length,
      eligibleSessions: totalEligible,
      presentSessions: totalPresent,
      creditedSessions: totalCredited / 100,
      overallPercentage: totalEligible ? Math.round((totalCredited / 100 / totalEligible) * 100) : null,
      shortagePairs,
      threshold: data.threshold
    },
    drilldown: { type: 'student_attendance_detail', filters: ['rollno', 'subjectId', 'from', 'to'] }
  };
}

async function reportStudentAttendanceDetail(scope, filters, departmentIds, settings) {
  const data = await buildAttendanceDataset(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'rollno', label: 'Roll no', width: 12 },
    { key: 'studentName', label: 'Student', width: 18 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'semesterId', label: 'Semester', width: 11 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'status', label: 'Marked', width: 8 },
    { key: 'effective', label: 'Effective', width: 10 },
    { key: 'counted', label: 'Counted', width: 8 },
    { key: 'present', label: 'Present', width: 8 },
    { key: 'sessionStatus', label: 'Session status', width: 12 },
    { key: 'occurrenceType', label: 'Occurrence', width: 11 },
    { key: 'occurrenceKey', label: 'Occurrence key', width: 20 },
    { key: 'note', label: 'Policy note', width: 20 }
  ];
  const rows = [];
  for (const entry of data.results.values()) {
    const st = entry.student;
    for (const record of entry.evaluated) {
      const subject = data.subjectMap[record.subjectId] || {};
      rows.push({
        date: record.date,
        rollno: st.rollno,
        studentName: st.name || st.rollno,
        subjectId: record.subjectId,
        subjectName: subject.name || record.subjectId,
        semesterId: subject.semesterId || st.semesterId || '',
        section: record.section || st.section || '',
        labGroup: record.labGroup || st.labGroup || '',
        facultyId: record.facultyId || '',
        status: record.status,
        effective: record.effective,
        counted: record.counted,
        present: record.present,
        late: Boolean(record.late),
        excused: Boolean(record.excused),
        credit: record.credit ?? (record.present ? 1 : 0),
        sessionStatus: record.sessionStatus || '',
        occurrenceType: record.occurrenceType || '',
        occurrenceKey: record.occurrenceKey || '',
        note: record.note || '',
        locked: Boolean(record.locked),
        sessionId: record.sessionId ? String(record.sessionId) : '',
        _drilldown: {
          report: 'class_attendance_register',
          filters: { subjectId: record.subjectId, from: record.date, to: record.date, rollno: st.rollno }
        }
      });
    }
  }
  rows.sort((a, b) => b.date.localeCompare(a.date) || a.rollno.localeCompare(b.rollno) || a.subjectId.localeCompare(b.subjectId));
  return {
    ...REPORT_CATALOG.student_attendance_detail,
    columns, rows,
    summary: {
      records: rows.length,
      counted: rows.filter((r) => r.counted).length,
      present: rows.filter((r) => r.present).length,
      excluded: rows.filter((r) => !r.counted).length,
      threshold: data.threshold
    },
    drilldown: { type: 'class_attendance_register', filters: ['subjectId', 'from', 'to', 'rollno'] }
  };
}

async function reportStudentShortage(scope, filters, departmentIds, settings) {
  const data = await buildAttendanceDataset(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'rollno', label: 'Roll no', width: 12 },
    { key: 'studentName', label: 'Student', width: 22 },
    { key: 'departmentId', label: 'Department', width: 12 },
    { key: 'semesterId', label: 'Semester', width: 12 },
    { key: 'section', label: 'Section', width: 8 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 22 },
    { key: 'present', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'eligible', label: 'Eligible', width: 8, align: 'right', type: 'number' },
    { key: 'percentage', label: '%', width: 8, align: 'right', type: 'percentage' },
    { key: 'threshold', label: 'Threshold', width: 9, align: 'right', type: 'number' },
    { key: 'deficit', label: 'Deficit %', width: 9, align: 'right', type: 'number' },
    { key: 'needed', label: 'Classes needed', width: 10, align: 'right', type: 'number' }
  ];
  const rows = [];
  for (const entry of data.results.values()) {
    const st = entry.student;
    for (const subject of entry.summary.subjects) {
      if (!subject.short) continue;
      rows.push({
        rollno: st.rollno,
        studentName: st.name || st.rollno,
        departmentId: st.courseId || '',
        semesterId: subject.semesterId || st.semesterId || '',
        section: st.section || '',
        subjectId: subject.subjectId,
        subjectName: subject.subjectName || subject.subjectId,
        present: subject.present,
        eligible: subject.eligible,
        percentage: subject.percentage,
        threshold: data.threshold,
        deficit: data.threshold !== null ? round1(data.threshold - subject.percentage) : null,
        needed: subject.needed,
        _drilldown: {
          report: 'student_attendance_detail',
          filters: { rollno: st.rollno, subjectId: subject.subjectId }
        }
      });
    }
  }
  rows.sort((a, b) => (a.percentage ?? 101) - (b.percentage ?? 101) || a.rollno.localeCompare(b.rollno));
  return {
    ...REPORT_CATALOG.student_shortage_report,
    columns, rows,
    summary: {
      threshold: data.threshold,
      shortageRows: rows.length,
      studentsShort: new Set(rows.map((r) => r.rollno)).size,
      studentsChecked: data.results.size
    },
    drilldown: { type: 'student_attendance_detail', filters: ['rollno', 'subjectId'] }
  };
}

async function reportSubjectAttendanceSummary(scope, filters, departmentIds, settings) {
  const data = await buildAttendanceDataset(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'subjectId', label: 'Subject code', width: 12 },
    { key: 'subjectName', label: 'Subject', width: 22 },
    { key: 'semesterId', label: 'Semester', width: 12 },
    { key: 'departmentId', label: 'Department', width: 12 },
    { key: 'section', label: 'Section', width: 8 },
    { key: 'students', label: 'Students', width: 8, align: 'right', type: 'number' },
    { key: 'eligible', label: 'Eligible', width: 8, align: 'right', type: 'number' },
    { key: 'present', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'absent', label: 'Absent', width: 8, align: 'right', type: 'number' },
    { key: 'percentage', label: '%', width: 8, align: 'right', type: 'percentage' },
    { key: 'threshold', label: 'Threshold', width: 9, align: 'right', type: 'number' },
    { key: 'belowThreshold', label: 'Students short', width: 10, align: 'right', type: 'number' }
  ];
  const groups = new Map();
  for (const entry of data.results.values()) {
    const st = entry.student;
    const section = st.section || '';
    for (const subject of entry.summary.subjects) {
      if (!subject.available) continue;
      const key = `${subject.subjectId}|${section}`;
      if (!groups.has(key)) {
        const sem = data.semesterMap[subject.semesterId] || {};
        groups.set(key, {
          subjectId: subject.subjectId,
          subjectName: subject.subjectName || subject.subjectId,
          semesterId: subject.semesterId || '',
          departmentId: sem.courseId || st.courseId || '',
          section,
          students: 0, eligible: 0, present: 0, absent: 0, late: 0, credited: 0, belowThreshold: 0,
          threshold: data.threshold
        });
      }
      const row = groups.get(key);
      row.students += 1;
      row.eligible += subject.eligible || 0;
      row.present += subject.present || 0;
      row.absent += subject.absent || 0;
      row.late += subject.late || 0;
      row.credited = Math.round((row.credited + (subject.credited ?? subject.present ?? 0)) * 100) / 100;
      if (subject.short) row.belowThreshold += 1;
    }
  }
  const rows = [...groups.values()].map((row) => ({
    ...row,
    percentage: row.eligible ? Math.round((row.credited / row.eligible) * 100) : null,
    _drilldown: {
      report: 'student_attendance_summary',
      filters: { subjectId: row.subjectId, section: row.section }
    }
  })).sort((a, b) => a.subjectId.localeCompare(b.subjectId) || a.section.localeCompare(b.section));
  const eligible = rows.reduce((n, r) => n + r.eligible, 0);
  const present = rows.reduce((n, r) => n + r.present, 0);
  const credited = Math.round(rows.reduce((n, r) => n + Number(r.credited ?? r.present) * 100, 0)) / 100;
  return {
    ...REPORT_CATALOG.subject_attendance_summary,
    columns, rows,
    summary: {
      subjectSections: rows.length,
      students: data.results.size,
      eligibleSessions: eligible,
      presentSessions: present,
      creditedSessions: credited,
      overallPercentage: eligible ? Math.round((credited / eligible) * 100) : null,
      threshold: data.threshold
    },
    drilldown: { type: 'student_attendance_summary', filters: ['subjectId', 'section'] }
  };
}

async function reportClassAttendanceRegister(scope, filters, departmentIds, settings) {
  const detail = await reportStudentAttendanceDetail(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'semesterId', label: 'Semester', width: 11 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'labGroup', label: 'Lab', width: 7 },
    { key: 'rollno', label: 'Roll no', width: 12 },
    { key: 'studentName', label: 'Student', width: 18 },
    { key: 'status', label: 'Marked', width: 8 },
    { key: 'effective', label: 'Effective', width: 10 },
    { key: 'counted', label: 'Counted', width: 8 },
    { key: 'present', label: 'Present', width: 8 },
    { key: 'sessionStatus', label: 'Session status', width: 12 },
    { key: 'occurrenceType', label: 'Occurrence', width: 11 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'note', label: 'Policy note', width: 18 }
  ];
  const rows = detail.rows.map((row) => ({ ...row })).sort((a, b) =>
    a.date.localeCompare(b.date) || a.subjectId.localeCompare(b.subjectId) || a.rollno.localeCompare(b.rollno));
  return {
    ...REPORT_CATALOG.class_attendance_register,
    columns, rows,
    summary: { ...detail.summary, dateFrom: filters.from || '', dateTo: filters.to || '' },
    drilldown: { type: 'student_attendance_detail', filters: ['subjectId', 'rollno', 'from', 'to'] }
  };
}

async function reportDailyAttendanceSummary(scope, filters, departmentIds, settings) {
  const data = await buildAttendanceDataset(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 20 },
    { key: 'semesterId', label: 'Semester', width: 12 },
    { key: 'section', label: 'Section', width: 8 },
    { key: 'facultyId', label: 'Faculty', width: 12 },
    { key: 'marked', label: 'Marked', width: 8, align: 'right', type: 'number' },
    { key: 'eligible', label: 'Eligible', width: 8, align: 'right', type: 'number' },
    { key: 'present', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'absent', label: 'Absent', width: 8, align: 'right', type: 'number' },
    { key: 'excluded', label: 'Excluded', width: 8, align: 'right', type: 'number' },
    { key: 'percentage', label: '%', width: 8, align: 'right', type: 'percentage' },
    { key: 'sessionStatus', label: 'Session status', width: 14 }
  ];
  const groups = new Map();
  for (const entry of data.results.values()) {
    for (const record of entry.evaluated) {
      const subject = data.subjectMap[record.subjectId] || {};
      const key = `${record.date}|${record.subjectId}|${record.section || ''}|${record.facultyId || ''}`;
      if (!groups.has(key)) {
        groups.set(key, {
          date: record.date,
          subjectId: record.subjectId,
          subjectName: subject.name || record.subjectId,
          semesterId: subject.semesterId || '',
          section: record.section || '',
          facultyId: record.facultyId || '',
          marked: 0, eligible: 0, present: 0, absent: 0, excluded: 0, credited: 0,
          sessionStatuses: new Set()
        });
      }
      const row = groups.get(key);
      row.marked += 1;
      if (record.counted) {
        row.eligible += 1;
        row.credited = Math.round((row.credited + Number(record.credit ?? (record.present ? 1 : 0))) * 100) / 100;
        if (record.present) row.present += 1;
        else row.absent += 1;
      } else row.excluded += 1;
      if (record.sessionStatus) row.sessionStatuses.add(record.sessionStatus);
    }
  }
  const rows = [...groups.values()].map((group) => {
    const { sessionStatuses, ...rest } = group;
    return {
      ...rest,
      percentage: rest.eligible ? Math.round((rest.credited / rest.eligible) * 100) : null,
      sessionStatus: [...sessionStatuses].join(', ') || 'Not recorded',
      _drilldown: {
        report: 'class_attendance_register',
        filters: { subjectId: rest.subjectId, from: rest.date, to: rest.date, section: rest.section }
      }
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || a.subjectId.localeCompare(b.subjectId) || a.section.localeCompare(b.section));
  return {
    ...REPORT_CATALOG.daily_attendance_summary,
    columns, rows,
    summary: {
      days: new Set(rows.map((r) => r.date)).size,
      groups: rows.length,
      marked: rows.reduce((n, r) => n + r.marked, 0),
      present: rows.reduce((n, r) => n + r.present, 0),
      absent: rows.reduce((n, r) => n + r.absent, 0)
    },
    drilldown: { type: 'class_attendance_register', filters: ['subjectId', 'from', 'to', 'section'] }
  };
}

async function reportAttendanceDefaulters(scope, filters, departmentIds, settings) {
  const data = await buildAttendanceDataset(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'rollno', label: 'Roll no', width: 12 },
    { key: 'studentName', label: 'Student', width: 20 },
    { key: 'departmentId', label: 'Department', width: 12 },
    { key: 'semesterId', label: 'Semester', width: 12 },
    { key: 'section', label: 'Section', width: 8 },
    { key: 'overallEligible', label: 'Eligible', width: 8, align: 'right', type: 'number' },
    { key: 'overallPresent', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'overallPercentage', label: 'Overall %', width: 9, align: 'right', type: 'percentage' },
    { key: 'threshold', label: 'Threshold', width: 9, align: 'right', type: 'number' },
    { key: 'subjectsShort', label: 'Subjects short', width: 10, align: 'right', type: 'number' },
    { key: 'worstSubjectId', label: 'Worst subject', width: 12 },
    { key: 'worstPercentage', label: 'Worst %', width: 9, align: 'right', type: 'percentage' },
    { key: 'classesNeeded', label: 'Classes needed', width: 10, align: 'right', type: 'number' }
  ];
  const rows = [];
  for (const entry of data.results.values()) {
    const { student: st, summary } = entry;
    const shortSubjects = summary.subjects.filter((s) => s.short);
    const overallShort = data.threshold !== null && summary.overall.total > 0
      && summary.overall.percentage < data.threshold;
    if (!shortSubjects.length && !overallShort) continue;
    const worst = [...shortSubjects].sort((a, b) => (a.percentage ?? 101) - (b.percentage ?? 101))[0]
      || [...summary.subjects].filter((s) => s.available).sort((a, b) => (a.percentage ?? 101) - (b.percentage ?? 101))[0];
    rows.push({
      rollno: st.rollno,
      studentName: st.name || st.rollno,
      departmentId: st.courseId || '',
      semesterId: st.semesterId || '',
      section: st.section || '',
      overallEligible: summary.overall.total,
      overallPresent: summary.overall.present,
      overallPercentage: summary.overall.percentage,
      threshold: data.threshold,
      subjectsShort: shortSubjects.length,
      worstSubjectId: worst?.subjectId || '',
      worstSubjectName: worst?.subjectName || '',
      worstPercentage: worst?.percentage ?? null,
      classesNeeded: worst?.needed ?? null,
      _drilldown: { report: 'student_shortage_report', filters: { rollno: st.rollno } }
    });
  }
  rows.sort((a, b) => (a.overallPercentage ?? 101) - (b.overallPercentage ?? 101) || a.rollno.localeCompare(b.rollno));
  return {
    ...REPORT_CATALOG.attendance_defaulters,
    columns, rows,
    summary: {
      threshold: data.threshold,
      defaulters: rows.length,
      studentsChecked: data.results.size,
      subjectsShort: rows.reduce((n, r) => n + r.subjectsShort, 0)
    },
    drilldown: { type: 'student_shortage_report', filters: ['rollno'] }
  };
}

async function allowedSubjectsForDepartments(scope, departmentIds) {
  if (departmentIds === null) return null;
  if (!departmentIds.length) return [];
  const semesters = await Semester.find({ courseId: { $in: departmentIds } }).select('semesterId -_id').lean();
  const semesterIds = semesters.map((s) => s.semesterId).filter(Boolean);
  if (!semesterIds.length) return [];
  return Subject.distinct('subjectId', { semesterId: { $in: semesterIds } });
}

async function reportAttendanceCorrections(scope, filters, departmentIds, settings) {
  const college = scope.collegeMatch;
  const query = { collegeId: college };
  const subjectIds = await allowedSubjectsForDepartments(scope, departmentIds);
  if (scope.role === 'student') {
    if (filters.rollno && filters.rollno !== scope.rollno) throw forbidden('Roll number is outside your scope');
    query.rollno = scope.rollno;
  } else if (scope.role === 'faculty') {
    if (filters.facultyId && filters.facultyId !== scope.facultyId) throw forbidden('Faculty filter is outside your scope');
    if (filters.rollno) query.rollno = filters.rollno;
    query.facultyId = scope.facultyId;
  } else {
    if (filters.rollno) query.rollno = filters.rollno;
    if (filters.facultyId) query.facultyId = filters.facultyId;
    if (subjectIds !== null) {
      const facultyQuery = departmentIds.length ? { departmentId: { $in: departmentIds }, collegeId: college } : { _id: null };
      const facultyIds = departmentIds.length
        ? await Faculty.distinct('facultyId', facultyQuery) : [];
      const scopeConditions = [];
      if (subjectIds.length) scopeConditions.push({ subjectId: { $in: subjectIds } });
      if (facultyIds.length) scopeConditions.push({ facultyId: { $in: facultyIds } });
      if (!scopeConditions.length) return {
        ...REPORT_CATALOG.attendance_corrections, columns: [], rows: [],
        summary: { total: 0, pending: 0, approved: 0, rejected: 0, withdrawn: 0 },
        drilldown: { type: 'student_attendance_detail', filters: ['rollno', 'subjectId'] }
      };
      query.$and = [{ $or: scopeConditions }];
    }
  }
  if (filters.subjectId) {
    if (scope.role === 'faculty' && !(scope.facultyTeaching || new Map()).has(filters.subjectId)) {
      throw forbidden('Subject is outside your teaching scope');
    }
    if (subjectIds !== null && !subjectIds.includes(filters.subjectId)) throw forbidden('Subject is outside your reporting scope');
    query.subjectId = filters.subjectId;
  }
  if (filters.status) query.status = filters.status;
  if (filters.stage) query.stage = filters.stage;
  if (filters.from || filters.to) {
    query.attendanceDate = {};
    if (filters.from) query.attendanceDate.$gte = new Date(`${filters.from}T00:00:00.000Z`);
    if (filters.to) query.attendanceDate.$lte = new Date(`${filters.to}T23:59:59.999Z`);
  }
  const docs = await AttendanceCorrection.find(query).sort({ createdAt: -1 }).limit(5000).lean();
  const rollnos = [...new Set(docs.map((d) => d.rollno).filter(Boolean))];
  const studentMap = await loadStudentNameMap(scope, rollnos);
  const subjectMap = Object.fromEntries((await Subject.find({ subjectId: { $in: [...new Set(docs.map((d) => d.subjectId))] } }).select('subjectId name semesterId -_id').lean()).map((s) => [s.subjectId, s]));
  const columns = [
    { key: 'attendanceDate', label: 'Class date', width: 11 },
    { key: 'rollno', label: 'Roll no', width: 12 },
    { key: 'studentName', label: 'Student', width: 18 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'oldStatus', label: 'From', width: 8 },
    { key: 'newStatus', label: 'To', width: 8 },
    { key: 'status', label: 'Status', width: 10 },
    { key: 'stage', label: 'Stage', width: 9 },
    { key: 'raisedBy', label: 'Raised by', width: 9 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'reason', label: 'Reason', width: 24 },
    { key: 'remark', label: 'Decision remark', width: 20 },
    { key: 'reviewedBy', label: 'Reviewed by', width: 11 },
    { key: 'reviewedAt', label: 'Reviewed at', width: 16 },
    { key: 'locked', label: 'Locked', width: 7 },
    { key: 'occurrenceKey', label: 'Occurrence key', width: 18 },
    { key: 'version', label: 'Version', width: 7, align: 'right', type: 'number' }
  ];
  const rows = docs.map((doc) => {
    const st = studentMap[doc.rollno] || {};
    const subject = subjectMap[doc.subjectId] || {};
    return {
      attendanceDate: dayKey(doc.attendanceDate),
      rollno: doc.rollno,
      studentName: st.name || doc.rollno,
      section: doc.section || st.section || '',
      semesterId: doc.semesterId || st.semesterId || '',
      subjectId: doc.subjectId,
      subjectName: subject.name || doc.subjectId,
      oldStatus: doc.oldStatus,
      newStatus: doc.newStatus,
      status: doc.status,
      stage: doc.stage,
      raisedBy: doc.raisedBy || '',
      correctionType: doc.correctionType || '',
      facultyId: doc.facultyId || '',
      reason: doc.reason || '',
      remark: doc.remark || doc.resolution || '',
      reviewedBy: doc.reviewedBy || '',
      reviewedAt: isoDateTime(doc.reviewedAt),
      locked: Boolean(doc.locked),
      occurrenceKey: doc.occurrenceKey || '',
      version: Number(doc.version || 0),
      _drilldown: {
        report: 'student_attendance_detail',
        filters: { rollno: doc.rollno, subjectId: doc.subjectId, from: dayKey(doc.attendanceDate), to: dayKey(doc.attendanceDate) }
      }
    };
  });
  return {
    ...REPORT_CATALOG.attendance_corrections,
    columns, rows,
    summary: {
      total: rows.length,
      pending: rows.filter((r) => r.status === 'Pending').length,
      approved: rows.filter((r) => r.status === 'Approved').length,
      rejected: rows.filter((r) => r.status === 'Rejected').length,
      withdrawn: rows.filter((r) => r.status === 'Withdrawn').length
    },
    drilldown: { type: 'student_attendance_detail', filters: ['rollno', 'subjectId', 'from', 'to'] }
  };
}

async function reportAttendanceSessions(scope, filters, departmentIds, settings) {
  const college = scope.collegeMatch;
  const query = { collegeId: college };
  const subjectIds = await allowedSubjectsForDepartments(scope, departmentIds);
  if (scope.role === 'faculty') {
    const assigned = [...(scope.facultyTeaching || new Map()).keys()];
    if (!assigned.length) {
      return {
        ...REPORT_CATALOG.attendance_sessions, columns: [], rows: [],
        summary: { total: 0, byStatus: {} },
        drilldown: { type: 'class_attendance_register', filters: ['subjectId', 'from', 'to'] }
      };
    }
    if (filters.subjectId && !(scope.facultyTeaching || new Map()).has(filters.subjectId)) {
      throw forbidden('Subject is outside your teaching scope');
    }
    // Faculty only see sessions they themselves own (including substitute
    // sessions they actually submitted); other faculty registers stay private.
    query.facultyId = scope.facultyId;
  } else if (subjectIds !== null) {
    if (!subjectIds.length) {
      return {
        ...REPORT_CATALOG.attendance_sessions, columns: [], rows: [],
        summary: { total: 0, byStatus: {} },
        drilldown: { type: 'class_attendance_register', filters: ['subjectId', 'from', 'to'] }
      };
    }
    query.subjectId = { $in: subjectIds };
  }
  if (filters.subjectId) {
    if (scope.role === 'student' && !studentSemesterIds(scope.student).includes((await Subject.findOne({ subjectId: filters.subjectId }).select('semesterId -_id').lean())?.semesterId)) {
      throw forbidden('Subject is not part of your enrolment');
    }
    if (subjectIds !== null && !subjectIds.includes(filters.subjectId)) throw forbidden('Subject is outside your reporting scope');
    query.subjectId = filters.subjectId;
  }
  if (filters.semesterId) query.semesterId = filters.semesterId;
  if (filters.section) query.section = filters.section;
  if (filters.labGroup) query.labGroup = filters.labGroup;
  if (filters.facultyId) {
    if (scope.role === 'faculty' && filters.facultyId !== scope.facultyId) throw forbidden('Faculty filter is outside your scope');
    query.facultyId = filters.facultyId;
  }
  if (filters.status) query.status = filters.status;
  if (filters.from || filters.to) {
    query.attendanceDate = {};
    if (filters.from) query.attendanceDate.$gte = new Date(`${filters.from}T00:00:00.000Z`);
    if (filters.to) query.attendanceDate.$lte = new Date(`${filters.to}T23:59:59.999Z`);
  }
  const docs = await AttendanceSession.find(query).sort({ attendanceDate: -1 }).limit(5000).lean();
  const facultyMap = await loadFacultyMap(scope, departmentIds === null ? null : departmentIds);
  const subjectMap = Object.fromEntries((await Subject.find({ subjectId: { $in: [...new Set(docs.map((d) => d.subjectId))] } }).select('subjectId name -_id').lean()).map((s) => [s.subjectId, s]));
  const columns = [
    { key: 'attendanceDate', label: 'Date', width: 11 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'semesterId', label: 'Semester', width: 11 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'labGroup', label: 'Lab', width: 7 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'facultyName', label: 'Faculty name', width: 16 },
    { key: 'status', label: 'Status', width: 11 },
    { key: 'occurrenceType', label: 'Occurrence', width: 11 },
    { key: 'deliveryConfirmed', label: 'Delivered', width: 8 },
    { key: 'studentCount', label: 'Students', width: 8, align: 'right', type: 'number' },
    { key: 'presentCount', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'absentCount', label: 'Absent', width: 8, align: 'right', type: 'number' },
    { key: 'durationMinutes', label: 'Minutes', width: 8, align: 'right', type: 'number' },
    { key: 'version', label: 'Version', width: 7, align: 'right', type: 'number' },
    { key: 'occurrenceKey', label: 'Occurrence key', width: 20 }
  ];
  const rows = docs.map((doc) => ({
    attendanceDate: dayKey(doc.attendanceDate),
    subjectId: doc.subjectId,
    subjectName: subjectMap[doc.subjectId]?.name || doc.subjectId,
    semesterId: doc.semesterId || '',
    section: doc.section || '',
    labGroup: doc.labGroup || '',
    facultyId: doc.facultyId || '',
    facultyName: facultyMap[doc.facultyId]?.name || doc.facultyId || '',
    status: doc.status,
    occurrenceKey: doc.occurrenceKey || '',
    occurrenceType: doc.occurrenceType || '',
    deliveryConfirmed: Boolean(doc.deliveryConfirmed),
    studentCount: Number(doc.studentCount || 0),
    presentCount: Number(doc.presentCount || 0),
    absentCount: Number(doc.absentCount || 0),
    durationMinutes: Number(doc.durationMinutes || 0),
    version: Number(doc.version || 0),
    submittedAt: isoDateTime(doc.submittedAt),
    finalizedAt: isoDateTime(doc.finalizedAt),
    lockedAt: isoDateTime(doc.lockedAt),
    reopenedAt: isoDateTime(doc.reopenedAt),
    _drilldown: {
      report: 'class_attendance_register',
      filters: { subjectId: doc.subjectId, from: dayKey(doc.attendanceDate), to: dayKey(doc.attendanceDate), section: doc.section || '' }
    }
  }));
  const byStatus = rows.reduce((acc, row) => ({ ...acc, [row.status]: (acc[row.status] || 0) + 1 }), {});
  return {
    ...REPORT_CATALOG.attendance_sessions,
    columns, rows,
    summary: {
      total: rows.length,
      byStatus,
      deliveredConfirmed: rows.filter((r) => r.deliveryConfirmed).length,
      presentTotal: rows.reduce((n, r) => n + r.presentCount, 0),
      absentTotal: rows.reduce((n, r) => n + r.absentCount, 0)
    },
    drilldown: { type: 'class_attendance_register', filters: ['subjectId', 'from', 'to'] }
  };
}

// Before/after values for one audit entry as compact text. Secrets are never
// rendered even if a caller stored them by mistake.
const SENSITIVE_AUDIT_KEY = /pass(word)?|token|secret|otp|hash|session[-_]?key|authorization/i;
const auditValueText = (value) => {
  if (value === null || value === undefined || value === '') return '—';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value).slice(0, 80);
  return String(value).slice(0, 80);
};
export function auditChangeText(previous, updated) {
  const before = previous && typeof previous === 'object' ? previous : {};
  const after = updated && typeof updated === 'object' ? updated : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys.map((key) => {
    if (SENSITIVE_AUDIT_KEY.test(key)) return `${key}: [redacted]`;
    const from = auditValueText(before[key]);
    const to = auditValueText(after[key]);
    return from === to ? null : `${key}: ${from} → ${to}`;
  }).filter(Boolean).join('; ');
}

async function reportAttendanceAudit(scope, filters, departmentIds, settings) {
  const college = scope.collegeMatch;
  const conditions = [{ collegeId: college }];
  if (scope.role === 'faculty') {
    conditions.push({ $or: [{ actor: scope.facultyId }, { decisionBy: scope.facultyId }] });
  } else if (scope.role === 'hod') {
    const facultyIds = await Faculty.distinct('facultyId', { departmentId: scope.departmentId, collegeId: college });
    const own = [{ actor: scope.identifier }, { decisionBy: scope.identifier }];
    if (scope.departmentId) own.push({ departmentId: scope.departmentId });
    if (facultyIds.length) {
      own.push({ actor: { $in: facultyIds } });
      own.push({ decisionBy: { $in: facultyIds } });
    }
    conditions.push({ $or: own });
  } else if (scope.role === 'dean') {
    const departments = scope.departmentIds || [];
    const own = [{ actor: scope.identifier }, { decisionBy: scope.identifier }];
    if (departments.length) own.push({ departmentId: { $in: departments } });
    conditions.push({ $or: own });
  } else if (scope.role === 'admin' && filters.departmentId) {
    conditions.push({ departmentId: filters.departmentId });
  }
  const relevant = [
    { entityType: { $in: ['Attendance', 'AttendanceSession', 'AttendanceCorrection', 'AttendanceReminder', 'Export', 'Report', 'TimetableChange', 'Timetable'] } },
    { action: { $regex: /attendance|correction|session|report|export|workload|timetable/i } }
  ];
  if (filters.action) {
    conditions.push({ action: { $regex: filters.action.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } });
  }
  if (filters.entityType) conditions.push({ entityType: filters.entityType });
  if (filters.actor) conditions.push({ actor: filters.actor });
  if (filters.from || filters.to) {
    const at = {};
    if (filters.from) at.$gte = new Date(`${filters.from}T00:00:00.000Z`);
    if (filters.to) at.$lte = new Date(`${filters.to}T23:59:59.999Z`);
    conditions.push({ at });
  }
  const query = filters.action && filters.entityType
    ? { $and: conditions }
    : { $and: [...conditions, { $or: relevant }] };
  const docs = await AuditLog.find(query).sort({ at: -1 }).limit(5000).lean();
  const columns = [
    { key: 'at', label: 'Timestamp', width: 18 },
    { key: 'actor', label: 'Actor', width: 12 },
    { key: 'role', label: 'Role', width: 9 },
    { key: 'actingRole', label: 'Acting role', width: 10 },
    { key: 'effectiveRole', label: 'Effective role', width: 10 },
    { key: 'decisionBy', label: 'Decision by', width: 12 },
    { key: 'action', label: 'Action', width: 22 },
    { key: 'entityType', label: 'Entity', width: 16 },
    { key: 'entityId', label: 'Entity id', width: 16 },
    { key: 'fromStatus', label: 'From', width: 10 },
    { key: 'toStatus', label: 'To', width: 10 },
    { key: 'comment', label: 'Comment', width: 24 },
    { key: 'changes', label: 'Before → after', width: 30 },
    { key: 'departmentId', label: 'Department', width: 11 },
    { key: 'reference', label: 'Reference', width: 16 },
    { key: 'actingAssignmentId', label: 'Acting assignment', width: 14 }
  ];
  const rows = docs.map((doc) => ({
    at: isoDateTime(doc.at),
    actor: doc.actor || '',
    role: doc.role || '',
    actingRole: doc.actingRole || '',
    effectiveRole: doc.effectiveRole || '',
    decisionBy: doc.decisionBy || '',
    enteredBy: doc.enteredBy || '',
    action: doc.action || '',
    entityType: doc.entityType || '',
    entityId: doc.entityId || '',
    fromStatus: doc.fromStatus || '',
    toStatus: doc.toStatus || '',
    comment: doc.comment || '',
    changes: auditChangeText(doc.previousValues, doc.updatedValues),
    departmentId: doc.departmentId || '',
    reference: doc.reference || '',
    actingAssignmentId: doc.actingAssignmentId || '',
    linkedRoleAssignmentId: doc.linkedRoleAssignmentId || '',
    employeeId: doc.employeeId || '',
    _drilldown: doc.entityType === 'AttendanceCorrection'
      ? { report: 'attendance_corrections', filters: {} }
      : doc.entityType === 'AttendanceSession'
        ? { report: 'attendance_sessions', filters: {} }
        : null
  }));
  return {
    ...REPORT_CATALOG.attendance_audit,
    columns, rows,
    summary: {
      entries: rows.length,
      actors: new Set(rows.map((r) => r.actor).filter(Boolean)).size,
      actions: new Set(rows.map((r) => r.action).filter(Boolean)).size
    },
    drilldown: { type: 'attendance_corrections', filters: [] }
  };
}

async function resolveFacultyScope(scope, filters, departmentIds, settings) {
  const college = scope.collegeMatch;
  const query = { collegeId: college };
  if (departmentIds !== null) {
    if (!departmentIds.length) return { faculty: [], map: {}, departmentIds };
    query.departmentId = { $in: departmentIds };
  }
  const all = await Faculty.find(query).select('facultyId name departmentId collegeId -_id').sort({ name: 1 }).lean();
  if (scope.role === 'faculty') {
    if (filters.facultyId && filters.facultyId !== scope.facultyId) {
      throw forbidden('Faculty filter is outside your scope');
    }
    const self = await Faculty.findOne({ facultyId: scope.facultyId, collegeId: college })
      .select('facultyId name departmentId collegeId -_id').lean();
    const faculty = [self || { facultyId: scope.facultyId, name: scope.name || scope.facultyId, departmentId: scope.departmentId || '' }];
    return { faculty, map: Object.fromEntries(faculty.map((f) => [f.facultyId, f])), departmentIds };
  }
  let faculty = all;
  if (filters.facultyId) {
    const found = all.find((f) => f.facultyId === filters.facultyId);
    if (!found) throw forbidden('Faculty member is outside your reporting scope');
    faculty = [found];
  }
  return { faculty, map: Object.fromEntries(all.map((f) => [f.facultyId, f])), departmentIds };
}

async function computeScopedWorkload(scope, filters, departmentIds, settings, facultyScope) {
  const period = dateWindow(filters, settings, 'week');
  const facultyIds = facultyScope.faculty.map((f) => f.facultyId).filter(Boolean);
  if (!facultyIds.length) return { period, stats: {}, lines: [], occurrences: [] };
  const computed = await computeWorkload({
    collegeId: scope.collegeId,
    departmentIds: departmentIds === null ? [] : departmentIds,
    facultyIds,
    from: period.from,
    to: period.to,
    settings,
    subjectIds: filters.subjectId ? [filters.subjectId] : []
  });
  return { ...computed, period };
}

function workloadSummaryRows(computed, facultyScope, settings, departmentFilter = null) {
  const period = computed.period;
  const rows = facultyScope.faculty.map((f) => {
    const row = workloadPublicRow(f.facultyId, f.name, computed.stats[f.facultyId], settings, period);
    return {
      ...row,
      departmentId: f.departmentId || '',
      periodFrom: period.from,
      periodTo: period.to,
      _drilldown: {
        report: 'faculty_workload_detail',
        filters: { facultyId: f.facultyId, from: period.from, to: period.to, ...(departmentFilter ? { departmentId: departmentFilter } : {}) }
      }
    };
  });
  return rows;
}

async function reportFacultyWorkloadSummary(scope, filters, departmentIds, settings) {
  const facultyScope = await resolveFacultyScope(scope, filters, departmentIds, settings);
  const computed = await computeScopedWorkload(scope, filters, departmentIds, settings, facultyScope);
  const rows = workloadSummaryRows(computed, facultyScope, settings).sort((a, b) =>
    String(a.departmentId).localeCompare(String(b.departmentId)) || a.name.localeCompare(b.name));
  const columns = [
    { key: 'facultyId', label: 'Faculty ID', width: 11 },
    { key: 'name', label: 'Faculty name', width: 18 },
    { key: 'departmentId', label: 'Department', width: 11 },
    { key: 'classes', label: 'Classes', width: 7, align: 'right', type: 'number' },
    { key: 'allocated', label: 'Allocated', width: 8, align: 'right', type: 'number' },
    { key: 'scheduled', label: 'Scheduled', width: 8, align: 'right', type: 'number' },
    { key: 'delivered', label: 'Delivered', width: 8, align: 'right', type: 'number' },
    { key: 'cancelled', label: 'Cancelled', width: 8, align: 'right', type: 'number' },
    { key: 'rescheduled', label: 'Rescheduled', width: 9, align: 'right', type: 'number' },
    { key: 'substitute', label: 'Substitute', width: 8, align: 'right', type: 'number' },
    { key: 'makeup', label: 'Makeup', width: 8, align: 'right', type: 'number' },
    { key: 'moved', label: 'Moved', width: 7, align: 'right', type: 'number' },
    { key: 'blocked', label: 'Blocked', width: 7, align: 'right', type: 'number' },
    { key: 'scheduledMinutes', label: 'Sched. min', width: 8, align: 'right', type: 'number' },
    { key: 'deliveredMinutes', label: 'Deliv. min', width: 8, align: 'right', type: 'number' },
    { key: 'scheduledHours', label: 'Sched. hrs', width: 8, align: 'right', type: 'number' },
    { key: 'deliveredHours', label: 'Deliv. hrs', width: 8, align: 'right', type: 'number' },
    { key: 'totalAttributedHours', label: 'Attributed hrs', width: 9, align: 'right', type: 'number' },
    { key: 'expectedHours', label: 'Expected hrs', width: 9, align: 'right', type: 'number' },
    { key: 'utilisationPercent', label: 'Utilisation %', width: 9, align: 'right', type: 'percentage' },
    { key: 'periodFrom', label: 'From', width: 10 },
    { key: 'periodTo', label: 'To', width: 10 }
  ];
  const total = (key) => rows.reduce((n, r) => n + Number(r[key] || 0), 0);
  return {
    ...REPORT_CATALOG.faculty_workload_summary,
    columns, rows,
    summary: {
      faculty: rows.length,
      period: computed.period,
      scheduled: total('scheduled'),
      delivered: total('delivered'),
      cancelled: total('cancelled'),
      rescheduled: total('rescheduled'),
      substitute: total('substitute'),
      makeup: total('makeup'),
      scheduledMinutes: total('scheduledMinutes'),
      deliveredMinutes: total('deliveredMinutes'),
      totalAttributedHours: round1(total('totalAttributedHours')),
      expectedHours: round1(total('expectedHours')),
      fullTimeWeeklyHours: Number(settings.workloadWeeklyFullTimeHours || 0) || null
    },
    drilldown: { type: 'faculty_workload_detail', filters: ['facultyId', 'from', 'to'] }
  };
}

async function reportFacultyWorkloadDetail(scope, filters, departmentIds, settings) {
  const facultyScope = await resolveFacultyScope(scope, filters, departmentIds, settings);
  const allowedFaculty = new Set(facultyScope.faculty.map((f) => f.facultyId));
  if (filters.facultyId && !allowedFaculty.has(filters.facultyId)) throw forbidden('Faculty filter is outside your scope');
  const subjectIds = await allowedSubjectsForDepartments(scope, departmentIds);
  if (filters.subjectId) {
    if (scope.role === 'faculty' && !(scope.facultyTeaching || new Map()).has(filters.subjectId)) {
      throw forbidden('Subject is outside your teaching scope');
    }
    if (subjectIds !== null && !subjectIds.includes(filters.subjectId)) throw forbidden('Subject is outside your reporting scope');
  }
  const computed = await computeScopedWorkload(scope, filters, departmentIds, settings, facultyScope);
  const subjectMap = Object.fromEntries((await Subject.find({
    subjectId: { $in: [...new Set(computed.lines.map((l) => l.subjectId).filter(Boolean))] }
  }).select('subjectId name semesterId -_id').lean()).map((s) => [s.subjectId, s]));
  const fMap = { ...facultyScope.map };
  if (scope.role === 'faculty') fMap[scope.facultyId] = fMap[scope.facultyId] || { name: scope.name };
  let lines = computed.lines.filter((line) => {
    const ids = [line.facultyId, line.originalFacultyId, line.deliveredFacultyId].filter(Boolean);
    // For scoped roles every reported line must involve an in-scope faculty member.
    if (scope.role !== 'admin' && !ids.some((id) => allowedFaculty.has(id))) return false;
    if (scope.role === 'admin' && filters.departmentId && !ids.some((id) => allowedFaculty.has(id))) return false;
    if (filters.facultyId && !ids.includes(filters.facultyId)) return false;
    if (filters.subjectId && line.subjectId !== filters.subjectId) return false;
    if (filters.section && str(line.section).toUpperCase() !== filters.section.toUpperCase()) return false;
    if (filters.semesterId && line.semesterId !== filters.semesterId) return false;
    if (filters.attribution && line.attribution !== filters.attribution) return false;
    if (filters.status && line.status !== filters.status) return false;
    if (filters.delivered !== undefined) {
      const wanted = filters.delivered === 'true';
      if (Boolean(line.delivered) !== wanted) return false;
    }
    return true;
  });
  lines = lines.sort((a, b) => a.date.localeCompare(b.date) || (a.startTime || '').localeCompare(b.startTime || '') || String(a.facultyId).localeCompare(String(b.facultyId)));
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'day', label: 'Day', width: 9 },
    { key: 'startTime', label: 'Start', width: 7 },
    { key: 'endTime', label: 'End', width: 7 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'semesterId', label: 'Semester', width: 10 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'labGroup', label: 'Lab', width: 7 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'facultyName', label: 'Faculty name', width: 16 },
    { key: 'originalFacultyId', label: 'Original faculty', width: 11 },
    { key: 'attribution', label: 'Attribution', width: 11 },
    { key: 'occurrenceType', label: 'Occurrence', width: 11 },
    { key: 'status', label: 'Status', width: 10 },
    { key: 'delivered', label: 'Delivered', width: 8 },
    { key: 'deliveryConfirmed', label: 'Confirmed', width: 8 },
    { key: 'sessionStatus', label: 'Session status', width: 12 },
    { key: 'deliveryState', label: 'Delivery', width: 11 },
    { key: 'topicCovered', label: 'Topic covered', width: 18 },
    { key: 'durationMinutes', label: 'Minutes', width: 8, align: 'right', type: 'number' },
    { key: 'durationHours', label: 'Hours', width: 7, align: 'right', type: 'number' },
    { key: 'room', label: 'Room', width: 8 },
    { key: 'changeId', label: 'Change', width: 14 },
    { key: 'note', label: 'Note', width: 20 }
  ];
  const rows = lines.map((line) => ({
    ...line,
    subjectName: subjectMap[line.subjectId]?.name || line.subjectId,
    facultyName: fMap[line.facultyId]?.name || line.facultyId || '',
    originalFacultyName: fMap[line.originalFacultyId]?.name || line.originalFacultyId || '',
    _drilldown: {
      report: 'attendance_sessions',
      filters: { subjectId: line.subjectId, from: line.date, to: line.date, section: line.section || '' }
    }
  }));
  const minutes = rows.reduce((n, r) => n + Number(r.durationMinutes || 0), 0);
  return {
    ...REPORT_CATALOG.faculty_workload_detail,
    columns, rows,
    summary: {
      period: computed.period,
      occurrences: rows.length,
      delivered: rows.filter((r) => r.delivered).length,
      deliveryConfirmed: rows.filter((r) => r.delivered && r.deliveryConfirmed).length,
      unconfirmed: rows.filter((r) => r.delivered && !r.deliveryConfirmed).length,
      pending: rows.filter((r) => r.deliveryState === 'Pending').length,
      unconfirmedPast: rows.filter((r) => r.deliveryState === 'Unconfirmed').length,
      cancelled: rows.filter((r) => r.attribution === 'Cancelled').length,
      substitute: rows.filter((r) => r.attribution === 'Substitute').length,
      makeup: rows.filter((r) => r.attribution === 'Makeup').length,
      rescheduled: rows.filter((r) => r.attribution === 'Rescheduled').length,
      totalMinutes: minutes,
      totalHours: round1(minutes / 60),
      // Whole-period subject breakdown (rows are paginated, this is not).
      bySubject: Object.values(rows.reduce((acc, r) => {
        const key = `${r.subjectId}|${r.section || ''}|${r.labGroup || ''}`;
        const g = acc[key] || (acc[key] = {
          subjectId: r.subjectId, subjectName: r.subjectName, section: r.section || '', labGroup: r.labGroup || '',
          planned: 0, delivered: 0, confirmed: 0, pending: 0, unconfirmedPast: 0, cancelled: 0,
          substitute: 0, makeup: 0, plannedMinutes: 0, deliveredMinutes: 0
        });
        const planned = ['Scheduled', 'Substitute', 'Makeup'].includes(r.attribution);
        if (planned) { g.planned += 1; g.plannedMinutes += Number(r.durationMinutes || 0); }
        if (r.delivered) {
          g.delivered += 1;
          g.deliveredMinutes += Number(r.deliveredMinutes || r.durationMinutes || 0);
          if (r.deliveryConfirmed) g.confirmed += 1;
        }
        if (r.deliveryState === 'Pending') g.pending += 1;
        if (r.deliveryState === 'Unconfirmed') g.unconfirmedPast += 1;
        if (r.attribution === 'Cancelled') g.cancelled += 1;
        if (r.attribution === 'Substitute') g.substitute += 1;
        if (r.attribution === 'Makeup') g.makeup += 1;
        return acc;
      }, {})).map((g) => ({
        ...g,
        deliveredHours: round1(g.deliveredMinutes / 60),
        compliancePercent: g.planned ? Math.round((g.delivered / g.planned) * 100) : null
      })).sort((x, y) => String(x.subjectId).localeCompare(String(y.subjectId)) || x.section.localeCompare(y.section))
    },
    drilldown: { type: 'attendance_sessions', filters: ['subjectId', 'from', 'to', 'section'] }
  };
}

async function reportDepartmentWorkloadSummary(scope, filters, departmentIds, settings) {
  if (scope.role === 'faculty' || scope.role === 'student') throw forbidden('Department workload summary is not available for this role');
  let deptIds = departmentIds;
  if (deptIds === null) {
    const courses = await Course.find({ collegeId: scope.collegeMatch }).select('courseId -_id').lean();
    deptIds = courses.map((c) => c.courseId).filter(Boolean);
  }
  const courseMap = await loadCourseMap(scope);
  const period = dateWindow(filters, settings, 'week');
  const rows = [];
  for (const deptId of deptIds || []) {
    const faculty = await Faculty.find({ departmentId: deptId, collegeId: scope.collegeMatch })
      .select('facultyId name departmentId -_id').lean();
    const facultyScope = { faculty, map: Object.fromEntries(faculty.map((f) => [f.facultyId, f])), departmentIds: [deptId] };
    const computed = await computeScopedWorkload(scope, { ...filters, from: period.from, to: period.to }, [deptId], settings, facultyScope);
    const summaryRows = workloadSummaryRows(computed, facultyScope, settings, deptId);
    const total = (key) => summaryRows.reduce((n, r) => n + Number(r[key] || 0), 0);
    const expectedHours = round1(total('expectedHours'));
    const attributedHours = round1(total('totalAttributedHours'));
    const plannedClasses = total('scheduled') + total('substitute') + total('makeup');
    rows.push({
      departmentId: deptId,
      departmentName: courseMap[deptId]?.name || deptId,
      faculty: summaryRows.length,
      allocated: total('allocated'),
      scheduled: total('scheduled'),
      delivered: total('delivered'),
      cancelled: total('cancelled'),
      rescheduled: total('rescheduled'),
      substitute: total('substitute'),
      makeup: total('makeup'),
      moved: total('moved'),
      blocked: total('blocked'),
      deliveryConfirmed: total('deliveryConfirmed'),
      unconfirmed: total('unconfirmed'),
      pending: total('pending'),
      unconfirmedPast: total('unconfirmedPast'),
      compliancePercent: plannedClasses > 0 ? Math.round((total('delivered') / plannedClasses) * 100) : null,
      scheduledMinutes: total('scheduledMinutes'),
      deliveredMinutes: total('deliveredMinutes'),
      scheduledHours: round1(total('scheduledHours')),
      deliveredHours: round1(total('deliveredHours')),
      totalAttributedHours: attributedHours,
      expectedHours,
      utilisationPercent: expectedHours > 0 ? round1((attributedHours / expectedHours) * 100) : null,
      periodFrom: period.from,
      periodTo: period.to,
      _drilldown: {
        report: 'faculty_workload_summary',
        filters: { departmentId: deptId, from: period.from, to: period.to }
      }
    });
  }
  rows.sort((a, b) => a.departmentName.localeCompare(b.departmentName));
  const columns = [
    { key: 'departmentId', label: 'Department ID', width: 12 },
    { key: 'departmentName', label: 'Department', width: 22 },
    { key: 'faculty', label: 'Faculty', width: 7, align: 'right', type: 'number' },
    { key: 'allocated', label: 'Allocated', width: 8, align: 'right', type: 'number' },
    { key: 'scheduled', label: 'Scheduled', width: 8, align: 'right', type: 'number' },
    { key: 'delivered', label: 'Delivered', width: 8, align: 'right', type: 'number' },
    { key: 'cancelled', label: 'Cancelled', width: 8, align: 'right', type: 'number' },
    { key: 'rescheduled', label: 'Rescheduled', width: 9, align: 'right', type: 'number' },
    { key: 'substitute', label: 'Substitute', width: 8, align: 'right', type: 'number' },
    { key: 'makeup', label: 'Makeup', width: 8, align: 'right', type: 'number' },
    { key: 'scheduledMinutes', label: 'Sched. min', width: 8, align: 'right', type: 'number' },
    { key: 'deliveredMinutes', label: 'Deliv. min', width: 8, align: 'right', type: 'number' },
    { key: 'scheduledHours', label: 'Sched. hrs', width: 8, align: 'right', type: 'number' },
    { key: 'deliveredHours', label: 'Deliv. hrs', width: 8, align: 'right', type: 'number' },
    { key: 'totalAttributedHours', label: 'Attributed hrs', width: 9, align: 'right', type: 'number' },
    { key: 'expectedHours', label: 'Expected hrs', width: 9, align: 'right', type: 'number' },
    { key: 'utilisationPercent', label: 'Utilisation %', width: 9, align: 'right', type: 'percentage' },
    { key: 'periodFrom', label: 'From', width: 10 },
    { key: 'periodTo', label: 'To', width: 10 }
  ];
  const sum = (key) => rows.reduce((n, r) => n + Number(r[key] || 0), 0);
  return {
    ...REPORT_CATALOG.department_workload_summary,
    columns, rows,
    summary: {
      period,
      departments: rows.length,
      scheduled: sum('scheduled'),
      delivered: sum('delivered'),
      cancelled: sum('cancelled'),
      rescheduled: sum('rescheduled'),
      substitute: sum('substitute'),
      makeup: sum('makeup'),
      totalAttributedHours: round1(sum('totalAttributedHours')),
      expectedHours: round1(sum('expectedHours'))
    },
    drilldown: { type: 'faculty_workload_summary', filters: ['departmentId', 'from', 'to'] }
  };
}

async function resolveReportOccurrences(scope, filters, departmentIds, settings, mode = 'week') {
  const period = dateWindow(filters, settings, mode);
  const subjectIds = await allowedSubjectsForDepartments(scope, departmentIds);
  if (scope.role === 'faculty') {
    if (filters.subjectId && !(scope.facultyTeaching || new Map()).has(filters.subjectId)) {
      throw forbidden('Subject is outside your teaching scope');
    }
    if (filters.facultyId && filters.facultyId !== scope.facultyId) throw forbidden('Faculty filter is outside your scope');
  } else if (subjectIds !== null && filters.subjectId && !subjectIds.includes(filters.subjectId)) {
    throw forbidden('Subject is outside your reporting scope');
  }
  if (scope.role === 'student' && filters.subjectId) {
    const subject = await Subject.findOne({ subjectId: filters.subjectId }).select('semesterId -_id').lean();
    if (!subject || !studentSemesterIds(scope.student).includes(subject.semesterId)) {
      throw forbidden('Subject is not part of your enrolment');
    }
  }
  if (scope.role === 'faculty' && filters.semesterId) {
    // Simply verify the semester belongs to a subject they teach.
    const taught = [...(scope.facultyTeaching || new Map()).keys()];
    const count = await Subject.countDocuments({ subjectId: { $in: taught }, semesterId: filters.semesterId });
    if (!count) throw forbidden('Semester is outside your teaching scope');
  }
  const deptList = scope.role === 'student'
    ? [scope.departmentId].filter(Boolean)
    : (departmentIds === null ? [''] : departmentIds);
  if (!deptList.length) return { occurrences: [], period, subjectMap: {}, facultyMap: {} };
  const map = new Map();
  for (const deptId of deptList) {
    const resolved = await resolveOccurrences({
      collegeId: scope.collegeId,
      departmentId: deptId || '',
      semesterId: filters.semesterId || (scope.role === 'student' ? scope.student.semesterId : ''),
      subjectId: filters.subjectId || '',
      from: period.from,
      to: period.to,
      settings,
      maxDays: 366
    });
    for (const occ of resolved.occurrences) {
      if (!map.has(occ.occurrenceKey)) map.set(occ.occurrenceKey, occ);
    }
  }
  let occurrences = [...map.values()];
  if (scope.role === 'student') {
    const st = scope.student;
    const subjectsForStudentIds = new Set();
    const subjectIdsFor = (await loadScopedSubjects(scope, {
      ...filters, semesterId: filters.semesterId || '', subjectId: filters.subjectId || ''
    }, departmentIds, settings)).subjects.map((s) => s.subjectId);
    subjectsForStudentIds.clear();
    for (const id of subjectIdsFor) subjectsForStudentIds.add(id);
    occurrences = occurrences.filter((occ) => {
      if (!subjectsForStudentIds.has(occ.subjectId)) return false;
      if (occ.section && str(occ.section).toUpperCase() !== str(st.section).toUpperCase()) return false;
      if (occ.labGroup && str(occ.labGroup).toUpperCase() !== str(st.labGroup).toUpperCase()) return false;
      if (filters.section && str(occ.section).toUpperCase() !== str(filters.section).toUpperCase()) return false;
      if (filters.facultyId && ![occ.facultyId, occ.originalFacultyId, occ.substituteFacultyId, ...(occ.facultyIds || [])].includes(filters.facultyId)) return false;
      return true;
    });
  } else if (scope.role === 'faculty') {
    occurrences = occurrences.filter((occ) => {
      const involved = occ.facultyId === scope.facultyId
        || (occ.facultyIds || []).includes(scope.facultyId)
        || occ.originalFacultyId === scope.facultyId
        || (occ.originalFacultyIds || []).includes(scope.facultyId)
        || occ.substituteFacultyId === scope.facultyId
        || (occ.substituteFacultyIds || []).includes(scope.facultyId);
      return involved;
    });
  }
  if (filters.facultyId) {
    occurrences = occurrences.filter((occ) => [
      occ.facultyId, occ.originalFacultyId, occ.substituteFacultyId, ...(occ.facultyIds || []), ...(occ.originalFacultyIds || [])
    ].includes(filters.facultyId));
  }
  if (filters.section) occurrences = occurrences.filter((occ) => str(occ.section).toUpperCase() === filters.section.toUpperCase());
  if (filters.labGroup) occurrences = occurrences.filter((occ) => str(occ.labGroup).toUpperCase() === filters.labGroup.toUpperCase());
  if (filters.status) occurrences = occurrences.filter((occ) => occ.status === filters.status || occ.occurrenceType === filters.status);
  occurrences.sort((a, b) => a.date.localeCompare(b.date) || (a.startMin ?? 9999) - (b.startMin ?? 9999) || a.occurrenceKey.localeCompare(b.occurrenceKey));
  const subjectMap = Object.fromEntries((await Subject.find({
    subjectId: { $in: [...new Set(occurrences.map((o) => o.subjectId).filter(Boolean))] }
  }).select('subjectId name -_id').lean()).map((s) => [s.subjectId, s]));
  const facultyMap = await loadFacultyMap(scope, null);
  return { occurrences, period, subjectMap, facultyMap };
}

function occurrenceRow(occ, subjectMap, facultyMap) {
  return {
    date: occ.date,
    day: occ.day || '',
    startTime: occ.startTime || '',
    endTime: occ.endTime || '',
    time: occ.time || '',
    subjectId: occ.subjectId || '',
    subjectName: subjectMap[occ.subjectId]?.name || occ.subjectId || '',
    semesterId: occ.semesterId || '',
    section: occ.section || '',
    labGroup: occ.labGroup || '',
    room: occ.room || '',
    facultyId: occ.facultyId || '',
    facultyName: facultyMap[occ.facultyId]?.name || occ.facultyId || '',
    originalFacultyId: occ.originalFacultyId || occ.originalFacultyIds?.[0] || '',
    substituteFacultyId: occ.substituteFacultyId || '',
    occurrenceKey: occ.occurrenceKey || '',
    occurrenceType: occ.occurrenceType || '',
    changeType: occ.changeType || '',
    changeId: occ.changeId || '',
    status: occ.status || '',
    allowed: Boolean(occ.allowed),
    blocked: Boolean(occ.blocked),
    blockCode: occ.blocked || '',
    originalDate: occ.originalDate || occ.date || '',
    movedToDate: occ.movedTo?.date || '',
    movedFrom: occ.movedFrom || '',
    durationMinutes: Number(occ.durationMinutes || 0),
    deliveryStatus: occ.deliveryStatus || occ.session?.status || 'Not submitted',
    delivered: Boolean(occ.session && ['Submitted', 'Finalized', 'Locked', 'Reopened'].includes(occ.session.status)),
    deliveryConfirmed: Boolean(occ.session?.deliveryConfirmed),
    sessionStatus: occ.session?.status || '',
    note: occ.note || occ.message || '',
    isHoliday: Boolean(occ.isHoliday),
    isNonWorkingDay: Boolean(occ.isNonWorkingDay)
  };
}

// Printable timetable built from the same scoped, effective occurrences as
// timetable_occurrences, with only the columns a reader of a timetable needs.
async function reportTimetableSchedule(scope, filters, departmentIds, settings) {
  const { occurrences, period, subjectMap, facultyMap } = await resolveReportOccurrences(scope, filters, departmentIds, settings, 'week');
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'day', label: 'Day', width: 10 },
    { key: 'time', label: 'Time', width: 13 },
    { key: 'subjectName', label: 'Subject', width: 24 },
    { key: 'classGroup', label: 'Class', width: 14 },
    { key: 'room', label: 'Room', width: 9 },
    { key: 'facultyName', label: 'Faculty', width: 18 },
    { key: 'occurrenceType', label: 'Type', width: 11 },
    { key: 'remark', label: 'Remark', width: 24 }
  ];
  const room = str(filters.room).toUpperCase();
  const rows = occurrences
    .map((occ) => occurrenceRow(occ, subjectMap, facultyMap))
    .filter((row) => !room || str(row.room).toUpperCase() === room)
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.section.localeCompare(b.section))
    .map((row) => ({
      date: row.date,
      day: row.day ? row.day.charAt(0) + row.day.slice(1).toLowerCase() : '',
      time: row.startTime && row.endTime ? `${row.startTime}-${row.endTime}` : row.time,
      subjectId: row.subjectId,
      subjectName: row.subjectName,
      semesterId: row.semesterId,
      section: row.section,
      labGroup: row.labGroup,
      classGroup: [row.semesterId, row.section && `Sec ${row.section}`, row.labGroup && `Lab ${row.labGroup}`].filter(Boolean).join(' '),
      room: row.room,
      facultyId: row.facultyId,
      facultyName: row.facultyName,
      occurrenceType: row.occurrenceType || 'Scheduled',
      status: row.status,
      remark: row.status === 'Cancelled' ? 'Cancelled'
        : row.occurrenceType === 'Substitute' ? `Substitute for ${facultyMap[row.originalFacultyId]?.name || row.originalFacultyId}`
          : row.movedFrom ? `Moved from ${row.originalDate}` : (row.blocked ? row.note : ''),
      _drilldown: {
        report: 'timetable_occurrences',
        filters: { subjectId: row.subjectId, from: row.date, to: row.date, section: row.section }
      }
    }));
  return {
    ...REPORT_CATALOG.timetable_schedule,
    columns, rows,
    summary: {
      period,
      classes: rows.length,
      cancelled: rows.filter((r) => r.status === 'Cancelled').length,
      rooms: [...new Set(rows.map((r) => r.room).filter(Boolean))].length,
      ...(room ? { room } : {})
    },
    drilldown: { type: 'timetable_occurrences', filters: ['subjectId', 'from', 'to', 'section'] }
  };
}

async function reportTimetableOccurrences(scope, filters, departmentIds, settings) {
  const { occurrences, period, subjectMap, facultyMap } = await resolveReportOccurrences(scope, filters, departmentIds, settings, 'week');
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'day', label: 'Day', width: 9 },
    { key: 'startTime', label: 'Start', width: 7 },
    { key: 'endTime', label: 'End', width: 7 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'semesterId', label: 'Semester', width: 10 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'labGroup', label: 'Lab', width: 7 },
    { key: 'room', label: 'Room', width: 8 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'facultyName', label: 'Faculty name', width: 16 },
    { key: 'originalFacultyId', label: 'Original faculty', width: 11 },
    { key: 'occurrenceType', label: 'Occurrence', width: 11 },
    { key: 'status', label: 'Status', width: 10 },
    { key: 'allowed', label: 'Allowed', width: 7 },
    { key: 'blockCode', label: 'Blocked', width: 9 },
    { key: 'changeId', label: 'Change', width: 14 },
    { key: 'durationMinutes', label: 'Minutes', width: 8, align: 'right', type: 'number' },
    { key: 'deliveryStatus', label: 'Delivery', width: 12 },
    { key: 'note', label: 'Note', width: 22 },
    { key: 'occurrenceKey', label: 'Occurrence key', width: 22 }
  ];
  const rows = occurrences.map((occ) => {
    const row = occurrenceRow(occ, subjectMap, facultyMap);
    return {
      ...row,
      _drilldown: {
        report: 'class_attendance_register',
        filters: { subjectId: row.subjectId, from: row.date, to: row.date, section: row.section }
      }
    };
  });
  const byType = rows.reduce((acc, row) => ({ ...acc, [row.occurrenceType || 'Unknown']: (acc[row.occurrenceType || 'Unknown'] || 0) + 1 }), {});
  return {
    ...REPORT_CATALOG.timetable_occurrences,
    columns, rows,
    summary: {
      period,
      occurrences: rows.length,
      byType,
      cancelled: rows.filter((r) => r.status === 'Cancelled').length,
      allowed: rows.filter((r) => r.allowed).length,
      delivered: rows.filter((r) => r.delivered).length
    },
    drilldown: { type: 'class_attendance_register', filters: ['subjectId', 'from', 'to', 'section'] }
  };
}

async function reportCancelledClasses(scope, filters, departmentIds, settings) {
  const { occurrences, period, subjectMap, facultyMap } = await resolveReportOccurrences(scope, filters, departmentIds, settings, 'month');
  const cancelled = occurrences.filter((occ) => occ.status === 'Cancelled'
    || occ.occurrenceType === 'Cancelled' || occ.changeType === 'Cancelled' || occ.cancelled);
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'day', label: 'Day', width: 9 },
    { key: 'startTime', label: 'Start', width: 7 },
    { key: 'endTime', label: 'End', width: 7 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 22 },
    { key: 'semesterId', label: 'Semester', width: 11 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'labGroup', label: 'Lab', width: 7 },
    { key: 'room', label: 'Room', width: 8 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'facultyName', label: 'Faculty name', width: 18 },
    { key: 'changeId', label: 'Change', width: 14 },
    { key: 'status', label: 'Status', width: 10 },
    { key: 'allowed', label: 'Allowed', width: 7 },
    { key: 'note', label: 'Reason / note', width: 26 }
  ];
  const rows = cancelled.map((occ) => ({
    ...occurrenceRow(occ, subjectMap, facultyMap),
    _drilldown: {
      report: 'timetable_occurrences',
      filters: { subjectId: occ.subjectId, from: occ.date, to: occ.date }
    }
  }));
  return {
    ...REPORT_CATALOG.cancelled_classes,
    columns, rows,
    summary: {
      period,
      cancelled: rows.length,
      subjectsAffected: new Set(rows.map((r) => r.subjectId)).size,
      dateFrom: period.from,
      dateTo: period.to
    },
    drilldown: { type: 'timetable_occurrences', filters: ['subjectId', 'from', 'to'] }
  };
}

async function reportRescheduledMakeup(scope, filters, departmentIds, settings) {
  const { occurrences, period, subjectMap, facultyMap } = await resolveReportOccurrences(scope, filters, departmentIds, settings, 'month');
  const list = occurrences.filter((occ) => ['Rescheduled', 'Moved', 'Makeup'].includes(occ.occurrenceType)
    || occ.status === 'Rescheduled'
    || ['Rescheduled', 'Makeup'].includes(occ.changeType));
  const columns = [
    { key: 'kind', label: 'Kind', width: 16 },
    { key: 'date', label: 'Effective date', width: 12 },
    { key: 'originalDate', label: 'Original date', width: 12 },
    { key: 'day', label: 'Day', width: 9 },
    { key: 'startTime', label: 'Start', width: 7 },
    { key: 'endTime', label: 'End', width: 7 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'semesterId', label: 'Semester', width: 10 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'labGroup', label: 'Lab', width: 7 },
    { key: 'room', label: 'Room', width: 8 },
    { key: 'facultyId', label: 'Faculty', width: 11 },
    { key: 'facultyName', label: 'Faculty name', width: 16 },
    { key: 'changeId', label: 'Change', width: 14 },
    { key: 'status', label: 'Status', width: 10 },
    { key: 'allowed', label: 'Allowed', width: 7 },
    { key: 'movedToDate', label: 'Moved to', width: 11 },
    { key: 'delivered', label: 'Delivered', width: 8 },
    { key: 'sessionStatus', label: 'Session status', width: 12 },
    { key: 'note', label: 'Note', width: 22 }
  ];
  const rows = list.map((occ) => {
    let kind = occ.occurrenceType || occ.changeType || 'Rescheduled';
    if (occ.occurrenceType === 'Makeup') kind = 'Makeup';
    else if (occ.occurrenceType === 'Moved') kind = occ.changeType === 'Makeup' ? 'Makeup' : 'Rescheduled (new date)';
    else if (occ.status === 'Rescheduled') kind = 'Rescheduled (original)';
    else if (occ.occurrenceType === 'Rescheduled') kind = 'Rescheduled (original)';
    const row = occurrenceRow(occ, subjectMap, facultyMap);
    return {
      ...row,
      kind,
      originalDate: occ.originalDate || occ.makeupFor?.date || '',
      _drilldown: {
        report: 'timetable_occurrences',
        filters: { subjectId: occ.subjectId, from: occ.originalDate || occ.date, to: occ.date }
      }
    };
  });
  return {
    ...REPORT_CATALOG.rescheduled_makeup_classes,
    columns, rows,
    summary: {
      period,
      total: rows.length,
      rescheduled: rows.filter((r) => r.kind.startsWith('Rescheduled')).length,
      makeup: rows.filter((r) => r.kind === 'Makeup').length,
      makeupPending: rows.filter((r) => r.kind === 'Makeup' && !r.delivered && r.status !== 'Cancelled').length,
      delivered: rows.filter((r) => r.delivered).length
    },
    drilldown: { type: 'timetable_occurrences', filters: ['subjectId', 'from', 'to'] }
  };
}

async function reportSubstitutions(scope, filters, departmentIds, settings) {
  const { occurrences, period, subjectMap, facultyMap } = await resolveReportOccurrences(scope, filters, departmentIds, settings, 'week');
  const list = occurrences.filter((occ) => occ.occurrenceType === 'Substitute' || occ.substitute
    || occ.substituteFacultyId || occ.changeType === 'Substitute');
  const columns = [
    { key: 'date', label: 'Date', width: 11 },
    { key: 'day', label: 'Day', width: 9 },
    { key: 'startTime', label: 'Start', width: 7 },
    { key: 'endTime', label: 'End', width: 7 },
    { key: 'subjectId', label: 'Subject', width: 12 },
    { key: 'subjectName', label: 'Subject name', width: 18 },
    { key: 'semesterId', label: 'Semester', width: 10 },
    { key: 'section', label: 'Section', width: 7 },
    { key: 'labGroup', label: 'Lab', width: 7 },
    { key: 'room', label: 'Room', width: 8 },
    { key: 'originalFacultyId', label: 'Original faculty', width: 12 },
    { key: 'originalFacultyName', label: 'Original name', width: 16 },
    { key: 'substituteFacultyId', label: 'Substitute', width: 12 },
    { key: 'substituteFacultyName', label: 'Substitute name', width: 16 },
    { key: 'changeId', label: 'Change', width: 14 },
    { key: 'status', label: 'Status', width: 10 },
    { key: 'allowed', label: 'Allowed', width: 7 },
    { key: 'deliveredFacultyId', label: 'Delivered by', width: 12 },
    { key: 'deliveryConfirmed', label: 'Confirmed', width: 8 },
    { key: 'durationMinutes', label: 'Minutes', width: 8, align: 'right', type: 'number' },
    { key: 'note', label: 'Note', width: 20 }
  ];
  const rows = list.map((occ) => {
    const row = occurrenceRow(occ, subjectMap, facultyMap);
    return {
      ...row,
      originalFacultyId: occ.originalFacultyId || occ.originalFacultyIds?.[0] || '',
      originalFacultyName: facultyMap[occ.originalFacultyId || occ.originalFacultyIds?.[0]]?.name || occ.originalFacultyId || '',
      substituteFacultyId: occ.substituteFacultyId || occ.facultyId || '',
      substituteFacultyName: facultyMap[occ.substituteFacultyId || occ.facultyId]?.name || occ.substituteFacultyId || occ.facultyId || '',
      deliveredFacultyId: occ.session?.facultyId || '',
      _drilldown: {
        report: 'attendance_sessions',
        filters: { subjectId: occ.subjectId, from: occ.date, to: occ.date, section: occ.section || '' }
      }
    };
  });
  return {
    ...REPORT_CATALOG.substitution_report,
    columns, rows,
    summary: {
      period,
      substitutions: rows.length,
      delivered: rows.filter((r) => r.delivered).length,
      confirmed: rows.filter((r) => r.deliveryConfirmed).length
    },
    drilldown: { type: 'attendance_sessions', filters: ['subjectId', 'from', 'to', 'section'] }
  };
}

async function reportFacultyCompliance(scope, filters, departmentIds, settings) {
  const facultyScope = await resolveFacultyScope(scope, filters, departmentIds, settings);
  const computed = await computeScopedWorkload(scope, filters, departmentIds, settings, facultyScope);
  const allowed = new Set(facultyScope.faculty.map((f) => f.facultyId));
  const lines = computed.lines.filter((line) => allowed.has(line.facultyId));
  const rows = facultyScope.faculty.map((f) => {
    const workload = workloadPublicRow(f.facultyId, f.name, computed.stats[f.facultyId], settings, computed.period);
    const mine = lines.filter((line) => line.facultyId === f.facultyId);
    const planned = mine.filter((line) => line.allowed && !['Cancelled', 'Rescheduled', 'Ad-hoc'].includes(line.attribution));
    const delivered = mine.filter((line) => line.delivered);
    const pending = planned.filter((line) => !line.delivered);
    const scheduled = workload.scheduled;
    const plannedTotal = scheduled + workload.substitute + workload.makeup;
    return {
      facultyId: f.facultyId,
      name: f.name || f.facultyId,
      departmentId: f.departmentId || '',
      periodFrom: computed.period.from,
      periodTo: computed.period.to,
      scheduled,
      delivered: workload.delivered,
      pending: pending.length,
      // Past planned classes with no submitted register (pending attendance).
      notSubmitted: pending.filter((line) => line.deliveryState === 'Unconfirmed').length,
      cancelled: workload.cancelled,
      rescheduled: workload.rescheduled,
      substitute: workload.substitute,
      makeup: workload.makeup,
      deliveryConfirmed: workload.deliveryConfirmed,
      unconfirmed: workload.unconfirmed,
      adHocDelivered: mine.filter((line) => line.attribution === 'Ad-hoc').length,
      compliancePercent: plannedTotal > 0 ? Math.round((workload.delivered / plannedTotal) * 100) : null,
      scheduledMinutes: workload.scheduledMinutes,
      deliveredMinutes: workload.deliveredMinutes,
      scheduledHours: workload.scheduledHours,
      deliveredHours: workload.deliveredHours,
      totalAttributedHours: workload.totalAttributedHours,
      expectedHours: workload.expectedHours,
      utilisationPercent: workload.utilisationPercent,
      _drilldown: {
        report: 'faculty_workload_detail',
        filters: { facultyId: f.facultyId, from: computed.period.from, to: computed.period.to }
      }
    };
  }).sort((a, b) => String(a.departmentId).localeCompare(String(b.departmentId)) || a.name.localeCompare(b.name));
  const columns = [
    { key: 'facultyId', label: 'Faculty ID', width: 11 },
    { key: 'name', label: 'Faculty name', width: 18 },
    { key: 'departmentId', label: 'Department', width: 11 },
    { key: 'periodFrom', label: 'From', width: 10 },
    { key: 'periodTo', label: 'To', width: 10 },
    { key: 'scheduled', label: 'Scheduled', width: 8, align: 'right', type: 'number' },
    { key: 'delivered', label: 'Delivered', width: 8, align: 'right', type: 'number' },
    { key: 'pending', label: 'Pending', width: 8, align: 'right', type: 'number' },
    { key: 'notSubmitted', label: 'Not submitted', width: 9, align: 'right', type: 'number' },
    { key: 'cancelled', label: 'Cancelled', width: 8, align: 'right', type: 'number' },
    { key: 'rescheduled', label: 'Rescheduled', width: 9, align: 'right', type: 'number' },
    { key: 'substitute', label: 'Substitute', width: 8, align: 'right', type: 'number' },
    { key: 'makeup', label: 'Makeup', width: 8, align: 'right', type: 'number' },
    { key: 'deliveryConfirmed', label: 'Confirmed', width: 8, align: 'right', type: 'number' },
    { key: 'unconfirmed', label: 'Unconfirmed', width: 9, align: 'right', type: 'number' },
    { key: 'compliancePercent', label: 'Compliance %', width: 9, align: 'right', type: 'percentage' },
    { key: 'scheduledHours', label: 'Sched. hrs', width: 8, align: 'right', type: 'number' },
    { key: 'deliveredHours', label: 'Deliv. hrs', width: 8, align: 'right', type: 'number' },
    { key: 'totalAttributedHours', label: 'Attributed hrs', width: 9, align: 'right', type: 'number' },
    { key: 'utilisationPercent', label: 'Utilisation %', width: 9, align: 'right', type: 'percentage' }
  ];
  const total = (key) => rows.reduce((n, r) => n + Number(r[key] || 0), 0);
  const scheduledTotal = total('scheduled');
  const deliveredTotal = total('delivered');
  return {
    ...REPORT_CATALOG.faculty_attendance_compliance,
    columns, rows,
    summary: {
      period: computed.period,
      faculty: rows.length,
      scheduled: scheduledTotal,
      delivered: deliveredTotal,
      pending: total('pending'),
      notSubmitted: total('notSubmitted'),
      cancelled: total('cancelled'),
      compliancePercent: scheduledTotal > 0 ? Math.round((deliveredTotal / scheduledTotal) * 100) : null,
      confirmed: total('deliveryConfirmed'),
      unconfirmed: total('unconfirmed')
    },
    drilldown: { type: 'faculty_workload_detail', filters: ['facultyId', 'from', 'to'] }
  };
}

async function departmentAttendanceRows(scope, filters, departmentIds, settings) {
  const data = await buildAttendanceDataset(scope, filters, departmentIds, settings);
  const courseMap = data.courseMap;
  const deptSet = new Set();
  if (departmentIds === null) {
    for (const id of Object.keys(courseMap)) deptSet.add(id);
    for (const entry of data.results.values()) if (entry.student.courseId) deptSet.add(entry.student.courseId);
  } else {
    for (const id of departmentIds) deptSet.add(id);
  }
  const subjectDepartment = {};
  for (const subject of data.subjects) {
    const sem = data.semesterMap[subject.semesterId];
    subjectDepartment[subject.subjectId] = sem?.courseId || '';
  }
  const rows = [];
  for (const deptId of [...deptSet].sort()) {
    let students = 0;
    let eligible = 0;
    let present = 0;
    let credited = 0;
    let absent = 0;
    let od = 0;
    let excluded = 0;
    let subjectsCount = new Set();
    const shortStudents = new Set();
    const entries = [...data.results.values()].filter((entry) => (entry.student.courseId || '') === deptId);
    for (const entry of entries) {
      students += 1;
      const shortAny = data.threshold !== null && entry.summary.overall.total > 0
        && entry.summary.overall.percentage < data.threshold;
      if (shortAny) shortStudents.add(entry.student.rollno);
      for (const subject of entry.summary.subjects) {
        if (!subject.available) continue;
        subjectsCount.add(subject.subjectId);
        eligible += subject.eligible || 0;
        present += subject.present || 0;
        credited += Math.round((subject.credited ?? subject.present ?? 0) * 100);
        absent += subject.absent || 0;
        od += subject.od || 0;
        excluded += subject.excluded || 0;
        if (subject.short) shortStudents.add(entry.student.rollno);
      }
    }
    const deptSubjects = Object.entries(subjectDepartment).filter(([, c]) => c === deptId).map(([id]) => id);
    const sessionQuery = { collegeId: scope.collegeMatch, subjectId: { $in: deptSubjects } };
    if (filters.from || filters.to) {
      sessionQuery.attendanceDate = {};
      if (filters.from) sessionQuery.attendanceDate.$gte = new Date(`${filters.from}T00:00:00.000Z`);
      if (filters.to) sessionQuery.attendanceDate.$lte = new Date(`${filters.to}T23:59:59.999Z`);
    }
    const [sessions, pendingCorrections, facultyCount] = await Promise.all([
      deptSubjects.length ? AttendanceSession.find(sessionQuery).select('status deliveryConfirmed durationMinutes -_id').lean() : [],
      deptSubjects.length ? AttendanceCorrection.countDocuments({
        collegeId: scope.collegeMatch, status: 'Pending', subjectId: { $in: deptSubjects }
      }) : 0,
      Faculty.countDocuments({ collegeId: scope.collegeMatch, departmentId: deptId })
    ]);
    const sessionCount = sessions.length;
    const submittedSessions = sessions.filter((s) => ['Submitted', 'Finalized', 'Locked', 'Reopened'].includes(s.status)).length;
    const finalizedSessions = sessions.filter((s) => ['Finalized', 'Locked'].includes(s.status)).length;
    const cancelledSessions = sessions.filter((s) => s.status === 'Cancelled').length;
    rows.push({
      departmentId: deptId,
      departmentName: courseMap[deptId]?.name || deptId,
      students,
      subjects: subjectsCount.size,
      faculty: facultyCount,
      eligible,
      present,
      absent,
      od,
      excluded,
      credited: credited / 100,
      percentage: eligible ? Math.round((credited / 100 / eligible) * 100) : null,
      threshold: data.threshold,
      shortageStudents: shortStudents.size,
      sessions: sessionCount,
      submittedSessions,
      finalizedSessions,
      cancelledSessions,
      pendingCorrections,
      _drilldown: {
        report: 'subject_attendance_summary',
        filters: { departmentId: deptId, ...(filters.from ? { from: filters.from } : {}), ...(filters.to ? { to: filters.to } : {}) }
      }
    });
  }
  return { rows, data };
}

async function reportDepartmentAttendanceSummary(scope, filters, departmentIds, settings) {
  if (scope.role === 'faculty' || scope.role === 'student') throw forbidden('Department attendance summary is not available for this role');
  const { rows, data } = await departmentAttendanceRows(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'departmentId', label: 'Department ID', width: 12 },
    { key: 'departmentName', label: 'Department', width: 22 },
    { key: 'students', label: 'Students', width: 8, align: 'right', type: 'number' },
    { key: 'subjects', label: 'Subjects', width: 8, align: 'right', type: 'number' },
    { key: 'faculty', label: 'Faculty', width: 7, align: 'right', type: 'number' },
    { key: 'eligible', label: 'Eligible', width: 8, align: 'right', type: 'number' },
    { key: 'present', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'absent', label: 'Absent', width: 8, align: 'right', type: 'number' },
    { key: 'percentage', label: '%', width: 8, align: 'right', type: 'percentage' },
    { key: 'threshold', label: 'Threshold', width: 9, align: 'right', type: 'number' },
    { key: 'shortageStudents', label: 'Shortage students', width: 10, align: 'right', type: 'number' },
    { key: 'sessions', label: 'Sessions', width: 8, align: 'right', type: 'number' },
    { key: 'submittedSessions', label: 'Submitted', width: 9, align: 'right', type: 'number' },
    { key: 'finalizedSessions', label: 'Finalized', width: 9, align: 'right', type: 'number' },
    { key: 'cancelledSessions', label: 'Cancelled', width: 9, align: 'right', type: 'number' },
    { key: 'pendingCorrections', label: 'Pending corrections', width: 11, align: 'right', type: 'number' }
  ];
  const total = (key) => rows.reduce((n, r) => n + Number(r[key] || 0), 0);
  const eligible = total('eligible');
  const present = total('present');
  return {
    ...REPORT_CATALOG.department_attendance_summary,
    columns, rows,
    summary: {
      departments: rows.length,
      students: total('students'),
      eligible,
      present,
      absent: total('absent'),
      credited: Math.round(total('credited') * 100) / 100,
      percentage: eligible ? Math.round((total('credited') / eligible) * 100) : null,
      threshold: data.threshold,
      shortageStudents: rows.reduce((n, r) => n + r.shortageStudents, 0),
      sessions: total('sessions'),
      finalizedSessions: total('finalizedSessions'),
      pendingCorrections: total('pendingCorrections')
    },
    drilldown: { type: 'subject_attendance_summary', filters: ['departmentId'] }
  };
}

async function reportInstitutionalOverview(scope, filters, departmentIds, settings) {
  if (!['admin', 'dean'].includes(scope.role)) throw forbidden('Institutional overview is restricted to Dean and Admin');
  const { rows, data } = await departmentAttendanceRows(scope, filters, departmentIds, settings);
  const columns = [
    { key: 'departmentId', label: 'Department ID', width: 12 },
    { key: 'departmentName', label: 'Department', width: 22 },
    { key: 'students', label: 'Students', width: 8, align: 'right', type: 'number' },
    { key: 'faculty', label: 'Faculty', width: 7, align: 'right', type: 'number' },
    { key: 'subjects', label: 'Subjects', width: 8, align: 'right', type: 'number' },
    { key: 'eligible', label: 'Eligible', width: 8, align: 'right', type: 'number' },
    { key: 'present', label: 'Present', width: 8, align: 'right', type: 'number' },
    { key: 'absent', label: 'Absent', width: 8, align: 'right', type: 'number' },
    { key: 'percentage', label: '%', width: 8, align: 'right', type: 'percentage' },
    { key: 'threshold', label: 'Threshold', width: 9, align: 'right', type: 'number' },
    { key: 'shortageStudents', label: 'Shortage students', width: 10, align: 'right', type: 'number' },
    { key: 'sessions', label: 'Sessions', width: 8, align: 'right', type: 'number' },
    { key: 'finalizedSessions', label: 'Finalized', width: 9, align: 'right', type: 'number' },
    { key: 'cancelledSessions', label: 'Cancelled', width: 9, align: 'right', type: 'number' },
    { key: 'pendingCorrections', label: 'Pending corrections', width: 11, align: 'right', type: 'number' }
  ];
  const total = (key) => rows.reduce((n, r) => n + Number(r[key] || 0), 0);
  const eligible = total('eligible');
  const present = total('present');
  return {
    ...REPORT_CATALOG.institutional_attendance_overview,
    columns, rows,
    summary: {
      collegeId: scope.collegeId,
      schoolId: scope.schoolId || '',
      departments: rows.length,
      students: total('students'),
      faculty: total('faculty'),
      subjects: total('subjects'),
      eligible,
      present,
      absent: total('absent'),
      credited: Math.round(total('credited') * 100) / 100,
      percentage: eligible ? Math.round((total('credited') / eligible) * 100) : null,
      threshold: data.threshold,
      shortageStudents: rows.reduce((n, r) => n + r.shortageStudents, 0),
      sessions: total('sessions'),
      finalizedSessions: total('finalizedSessions'),
      cancelledSessions: total('cancelledSessions'),
      pendingCorrections: total('pendingCorrections')
    },
    drilldown: { type: 'department_attendance_summary', filters: ['departmentId'] }
  };
}

const REPORT_BUILDERS = {
  student_attendance_summary: reportStudentAttendanceSummary,
  student_attendance_detail: reportStudentAttendanceDetail,
  student_shortage_report: reportStudentShortage,
  subject_attendance_summary: reportSubjectAttendanceSummary,
  class_attendance_register: reportClassAttendanceRegister,
  daily_attendance_summary: reportDailyAttendanceSummary,
  attendance_defaulters: reportAttendanceDefaulters,
  attendance_corrections: reportAttendanceCorrections,
  attendance_sessions: reportAttendanceSessions,
  attendance_audit: reportAttendanceAudit,
  faculty_workload_summary: reportFacultyWorkloadSummary,
  faculty_workload_detail: reportFacultyWorkloadDetail,
  department_workload_summary: reportDepartmentWorkloadSummary,
  timetable_occurrences: reportTimetableOccurrences,
  timetable_schedule: reportTimetableSchedule,
  cancelled_classes: reportCancelledClasses,
  rescheduled_makeup_classes: reportRescheduledMakeup,
  substitution_report: reportSubstitutions,
  faculty_attendance_compliance: reportFacultyCompliance,
  department_attendance_summary: reportDepartmentAttendanceSummary,
  institutional_attendance_overview: reportInstitutionalOverview
};

/** Build one role-scoped report with validated filters and authoritative rows. */
export async function buildReport(req, type, rawFilters = {}) {
  const meta = REPORT_CATALOG[type];
  if (!meta) throw new ReportError('Unknown report type', 404, 'REPORT_NOT_FOUND');
  const settings = await getSettings();
  const filters = parseReportFilters(rawFilters, settings);
  const scope = await resolveReportScope(req);
  if (!meta.roles.includes(scope.role)) throw forbidden('This report is not available for your role');
  const builder = REPORT_BUILDERS[type];
  const departmentIds = await resolveDepartmentFilter(scope, filters, req);
  const result = await builder(scope, filters, departmentIds, settings);
  const publicScope = {
    role: scope.role,
    collegeId: scope.collegeId,
    departmentId: scope.departmentId || '',
    departmentIds: departmentIds === null ? null : departmentIds,
    schoolId: scope.schoolId || '',
    facultyId: scope.facultyId || '',
    rollno: scope.rollno || '',
    isActing: scope.isActing,
    actingAssignmentId: scope.actingAssignmentId || ''
  };
  return {
    ...result,
    type,
    generatedAt: new Date().toISOString(),
    generatedBy: scope.identifier,
    scope: publicScope,
    filters,
    appliedFilters: filterSummary(filters)
  };
}

export { dateWindow, filterSummary };



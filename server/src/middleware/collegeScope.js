import Course from '../models/Course.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Admin from '../models/Admin.js';

// Legacy records created before collegeId existed belong to the founding MAIN
// college. MAIN is a normal isolated college: it never grants access to another
// college's records, and a missing college context falls back to MAIN rather
// than to an unfiltered (global) query.
export const DEFAULT_COLLEGE = 'MAIN';

export function resolveCollegeId(value) {
  return String(value || '').trim() || DEFAULT_COLLEGE;
}

// Every admin action is scoped to its own college. The authenticated account
// (not the request body/query) is the source of truth.
export function collegeScope(req, res, next) {
  req.collegeId = resolveCollegeId(req.user?.collegeId ?? req.collegeId);
  next();
}

export function collegeIdQuery(collegeId = DEFAULT_COLLEGE) {
  const id = resolveCollegeId(collegeId);
  return id === DEFAULT_COLLEGE ? { $in: [DEFAULT_COLLEGE, '', null] } : id;
}

export function collegeQuery(req) {
  return collegeIdQuery(req.collegeId ?? req.user?.collegeId);
}

// True when a record's collegeId belongs to the given institutional college.
// Records without a collegeId are legacy MAIN rows.
export function collegeOwns(collegeId, recordCollegeId) {
  const id = resolveCollegeId(collegeId);
  const record = String(recordCollegeId || '').trim();
  if (id === DEFAULT_COLLEGE) return !record || record === DEFAULT_COLLEGE;
  return record === id;
}

// Record-level ownership guard for writes and single-record reads.
export function sameCollege(req, recordCollegeId) {
  return collegeOwns(req.collegeId ?? req.user?.collegeId, recordCollegeId);
}

// Filter object for queries on a college-owned collection.
export function collegeFilter(req) {
  return { collegeId: collegeQuery(req) };
}

// Course ids belonging to the caller's college. Courses are the authoritative
// link between a college and its departments/semesters.
export async function collegeCourseIds(req) {
  const id = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
  const rows = await Course.find({ collegeId: collegeIdQuery(id) }).select('courseId -_id').lean();
  return rows.map((row) => row.courseId);
}

// Semester ids reached through the caller's college courses. Legacy MAIN
// semesters without a courseId are included for the MAIN college.
export async function collegeSemesterIds(req) {
  const id = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
  const courseIds = await collegeCourseIds(req);
  if (id === DEFAULT_COLLEGE) courseIds.push('', null);
  const rows = await Semester.find({ courseId: { $in: courseIds } }).select('semesterId -_id').lean();
  return rows.map((row) => row.semesterId);
}

// Owning college of an academic identifier. Semester -> Course.collegeId,
// Subject -> Semester -> Course.collegeId, Student -> own collegeId (falling
// back to its course's college for legacy rows), Course -> collegeId.
// Returns null when the identifier does not exist.
export async function academicCollegeFor(kind, identifier) {
  if (!identifier) return null;
  if (kind === 'course') {
    const course = await Course.findOne({ courseId: identifier }).select('collegeId -_id').lean();
    return course ? resolveCollegeId(course.collegeId) : null;
  }
  if (kind === 'semester') {
    const semester = await Semester.findOne({ semesterId: identifier }).select('courseId -_id').lean();
    if (!semester) return null;
    // Course is authoritative when it exists; older fixtures may omit it, in
    // which case the students placed in the semester reveal its college.
    const courseCollege = semester.courseId
      ? await academicCollegeFor('course', semester.courseId)
      : null;
    if (courseCollege) return courseCollege;
    const studentColleges = await Student.distinct('collegeId', { semesterId: identifier });
    const known = [...new Set(studentColleges.map(resolveCollegeId))];
    if (known.length === 1) return known[0];
    return DEFAULT_COLLEGE;
  }
  if (kind === 'subject') {
    const subject = await Subject.findOne({ subjectId: identifier }).select('semesterId -_id').lean();
    if (!subject) return null;
    return academicCollegeFor('semester', subject.semesterId);
  }
  if (kind === 'student') {
    const student = await Student.findOne({ rollno: identifier }).select('collegeId courseId -_id').lean();
    if (!student) return null;
    if (student.collegeId) return resolveCollegeId(student.collegeId);
    return student.courseId
      ? ((await academicCollegeFor('course', student.courseId)) ?? DEFAULT_COLLEGE)
      : DEFAULT_COLLEGE;
  }
  throw new Error(`Unsupported academic identifier kind: ${kind}`);
}

// Shared guard for semesterId / subjectId / rollno-keyed academic handlers.
// Unknown identifiers and records owned by another college both produce 404,
// so a caller cannot probe the existence of another college's records.
export async function assertAcademicCollege(req, kind, identifier, label = kind) {
  const college = await academicCollegeFor(kind, identifier);
  if (college === null || !sameCollege(req, college)) {
    throw Object.assign(new Error(`${label} not found`), { status: 404 });
  }
  return college;
}

const PEOPLE = {
  student: [Student, 'rollno'],
  faculty: [Faculty, 'facultyId'],
  hod: [Hod, 'hodId'],
  dean: [Dean, 'deanId'],
  admin: [Admin, 'username']
};

// Identifiers of the people (students, staff) who belong to a college.
export async function collegePeople(collegeId, kinds = ['student']) {
  const college = collegeIdQuery(collegeId);
  const lists = await Promise.all(kinds.filter((k) => PEOPLE[k])
    .map((k) => PEOPLE[k][0].distinct(PEOPLE[k][1], { collegeId: college })));
  return [...new Set(lists.flat().filter(Boolean))];
}

// Filter for a request collection that stores its college (collegeId) but has
// older records saved before it did. A stored college must be the caller's;
// a record without one is matched through the person it belongs to (`field`
// holds that person's identifier). So a college keeps seeing its own older
// requests and never sees another college's.
export async function requestCollegeFilter(req, field, kinds = ['student']) {
  const id = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
  const people = await collegePeople(id, kinds);
  return { $or: [{ collegeId: id }, { collegeId: { $in: ['', null] }, [field]: { $in: people } }] };
}

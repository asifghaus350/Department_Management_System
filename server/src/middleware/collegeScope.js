import Course from '../models/Course.js';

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

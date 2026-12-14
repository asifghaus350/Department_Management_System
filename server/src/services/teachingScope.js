import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';

const activeOn = (row, now) => (!row.startDate || new Date(row.startDate) <= now)
  && (!row.endDate || new Date(row.endDate) >= now);

/** Authoritative, currently effective approved allocations for a faculty member. */
export async function activeAllocations(facultyId, { subjectId, now = new Date() } = {}) {
  const query = { facultyId, status: 'Approved' };
  if (subjectId) query.subjectId = subjectId;
  const rows = await TeachingAllocation.find(query).lean();
  return rows.filter((row) => activeOn(row, now));
}

/**
 * Keep the legacy FacultySubject relationship in sync without ever deleting a
 * relationship that another valid allocation still needs. Idempotent.
 */
export async function syncFacultySubject(allocation) {
  if (!allocation?.facultyId || !allocation?.subjectId) return null;
  await FacultySubject.updateOne(
    { facultyId: allocation.facultyId, subjectId: allocation.subjectId },
    {
      $setOnInsert: {
        facultyId: allocation.facultyId,
        subjectId: allocation.subjectId,
        semesterId: allocation.semesterId || '',
        courseId: allocation.courseId || '',
        syncedFromAllocation: String(allocation._id || '')
      }
    },
    { upsert: true }
  );
  return FacultySubject.findOne({ facultyId: allocation.facultyId, subjectId: allocation.subjectId }).lean();
}

/**
 * Central allocation creation. Reuses an existing record for the same source
 * request/scope and always synchronizes the legacy relationship.
 */
export async function ensureAllocation(data) {
  const existing = data.sourceRequestId
    ? await TeachingAllocation.findOne({ sourceRequestId: data.sourceRequestId }).lean()
    : await TeachingAllocation.findOne({
      facultyId: data.facultyId, subjectId: data.subjectId,
      semesterId: data.semesterId, section: data.section || '',
      labGroup: data.labGroup || '', batch: data.batch || '', status: 'Approved'
    }).lean();
  if (existing) {
    if (existing.status === 'Approved') await syncFacultySubject(existing);
    return { allocation: existing, created: false };
  }
  const faculty = await Faculty.findOne({ facultyId: data.facultyId }).select('name departmentId collegeId schoolId accountStatus -_id').lean();
  if (!faculty) throw Object.assign(new Error('Faculty account not found'), { status: 404 });
  if (faculty.accountStatus === 'Inactive') throw Object.assign(new Error('Faculty account is inactive'), { status: 403 });
  const allocation = await TeachingAllocation.create({
    facultyId: data.facultyId,
    facultyName: data.facultyName || faculty.name,
    courseId: data.courseId || faculty.departmentId || '',
    schoolId: data.schoolId || faculty.schoolId || '',
    collegeId: data.collegeId || faculty.collegeId || 'MAIN',
    semesterId: data.semesterId,
    section: data.section || '',
    labGroup: data.labGroup || '',
    batch: data.batch || '',
    subjectId: data.subjectId,
    subjectName: data.subjectName || '',
    status: data.status || 'Approved',
    startDate: data.startDate || new Date(),
    endDate: data.endDate || null,
    approvedBy: data.approvedBy || '',
    approvedAt: new Date(),
    createdBy: data.createdBy || '',
    sourceRequestId: data.sourceRequestId || null,
    remark: data.remark || ''
  });
  if (allocation.status === 'Approved') await syncFacultySubject(allocation);
  return { allocation, created: true };
}

/** Faculty may enter marks only through an effective approved allocation. */
export async function marksAuthority(user, subjectId, { allocationId, section, labGroup, batch } = {}) {
  if (user.role === 'admin') return { allowed: true, source: 'admin' };
  if (user.role !== 'faculty') return { allowed: false, reason: 'Faculty role required' };
  const allocations = await activeAllocations(user.identifier, { subjectId });
  if (!allocations.length) {
    // A revoked/pending/expired allocation explicitly overrides legacy grants.
    const anyAllocation = await TeachingAllocation.exists({ facultyId: user.identifier, subjectId });
    if (anyAllocation) return { allowed: false, reason: 'Your teaching allocation for this subject is not currently effective.' };
    const legacy = await FacultySubject.exists({ facultyId: user.identifier, subjectId });
    return legacy
      ? { allowed: true, source: 'FacultySubject (legacy)', allocations: [] }
      : { allowed: false, reason: 'No active teaching allocation was found.' };
  }
  let chosen = allocations;
  if (allocationId) chosen = allocations.filter((a) => String(a._id) === String(allocationId));
  else if (section) chosen = allocations.filter((a) => (a.section || '') === String(section));
  if (labGroup) chosen = chosen.filter((a) => (a.labGroup || '') === String(labGroup));
  if (batch) chosen = chosen.filter((a) => (a.batch || '') === String(batch));
  if (!chosen.length) return { allowed: false, reason: 'You are not authorized for this teaching scope.' };
  return { allowed: true, source: 'TeachingAllocation', allocations: chosen, allocation: chosen[0] };
}

import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';
import { reference } from '../utils/authority.js';

const activeOn = (row, now) => (!row.startDate || new Date(row.startDate) <= now)
  && (!row.endDate || new Date(row.endDate) >= now);
const norm = (value) => String(value ?? '').trim().toUpperCase();
const datePart = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

/** Stable identity for one effective teaching scope (no dates = overlap safe). */
export function allocationIdentity(data, faculty = {}) {
  const component = norm(data.teachingComponent
    || (/lab|practical/i.test(data.subjectType || '') ? 'Lab' : 'Theory'));
  const parts = [
    data.collegeId || faculty.collegeId || 'MAIN',
    data.schoolId || faculty.schoolId || '',
    data.courseId || faculty.departmentId || '',
    data.academicYear || '',
    data.batch || '',
    data.semesterId || '',
    data.section || '',
    data.labGroup || '',
    data.subjectId || '',
    data.facultyId || '',
    component
  ].map(norm);
  return {
    identityCore: parts.join('|'),
    identityKey: `${parts.join('|')}|${datePart(data.startDate)}`,
    academicYear: data.academicYear || '',
    teachingComponent: component === 'LAB' ? 'Lab' : component === 'ELECTIVE' ? 'Elective' : 'Theory',
    effectiveFrom: datePart(data.startDate)
  };
}

/** One logical allocation even when legacy duplicate documents exist. */
export function dedupeAllocations(rows) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = row.identityCore || [
      row.collegeId || '', row.courseId || '', row.academicYear || '', row.batch || '',
      row.semesterId || '', row.section || '', row.labGroup || '', row.subjectId || '',
      row.facultyId || '', row.teachingComponent || 'Theory'
    ].map(norm).join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Authoritative, currently effective approved allocations for a faculty member. */
export async function activeAllocations(facultyId, { subjectId, collegeId, now = new Date() } = {}) {
  const query = { facultyId, status: 'Approved' };
  if (subjectId) query.subjectId = subjectId;
  if (collegeId) query.collegeId = collegeIdQuery(collegeId);
  const rows = await TeachingAllocation.find(query).lean();
  return dedupeAllocations(rows.filter((row) => activeOn(row, now)));
}

/**
 * One trusted way to ask "may this user teach this subject right now?".
 * Every academic action (attendance, files, marks, materials, assignments)
 * must call this rather than matching a subject id on its own. A legacy
 * FacultySubject is only consulted when no TeachingAllocation exists at all,
 * so a revoked or expired allocation can never be resurrected by it.
 */
export async function canTeach(user, subjectId, options = {}) {
  if (user?.role === 'admin') return { allowed: true, source: 'admin' };
  if (user?.role !== 'faculty') return { allowed: false, reason: 'Faculty role required' };
  return marksAuthority(user, subjectId, {
    ...options,
    collegeId: options.collegeId ?? user.collegeId
  });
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

function legacyScopeQuery(data) {
  return {
    facultyId: data.facultyId,
    subjectId: data.subjectId,
    semesterId: data.semesterId,
    section: data.section || '',
    labGroup: data.labGroup || '',
    batch: data.batch || ''
  };
}

/**
 * Central allocation creation. Detects existing effective allocations from ANY
 * source (HOD, Dean/shared request, Admin, bulk) before creating a new one.
 * The partial unique index on (collegeId, identityCore) for Approved rows makes
 * this concurrency-safe: a racing create fails with E11000 and is re-read.
 */
export async function ensureAllocation(data, { conflictOnDuplicate = false } = {}) {
  const faculty = await Faculty.findOne({ facultyId: data.facultyId })
    .select('name departmentId collegeId schoolId accountStatus -_id').lean();
  if (!faculty) throw Object.assign(new Error('Faculty account not found'), { status: 404 });
  if (faculty.accountStatus === 'Inactive') {
    throw Object.assign(new Error('Faculty account is inactive'), { status: 403, code: 'FACULTY_INACTIVE' });
  }

  const identity = allocationIdentity({ ...data, subjectType: data.subjectType || '' }, faculty);
  const byRequest = data.sourceRequestId
    ? await TeachingAllocation.findOne({ sourceRequestId: data.sourceRequestId }).lean()
    : null;
  const existing = byRequest
    || await TeachingAllocation.findOne({ collegeId: identity.identityCore.split('|')[0], identityCore: identity.identityCore, status: 'Approved' }).lean()
    || await TeachingAllocation.findOne({ ...legacyScopeQuery(data), status: 'Approved' }).lean();

  if (existing) {
    // A different request that resolves to the same effective allocation is
    // safely linked to it instead of creating a second record.
    if (data.sourceRequestId && !existing.sourceRequestId) {
      await TeachingAllocation.updateOne(
        { _id: existing._id },
        { $set: {
          sourceRequestId: data.sourceRequestId,
          remark: `${existing.remark || ''} Linked shared request ${data.sourceRequestId}`.trim()
        } }
      );
      existing.sourceRequestId = data.sourceRequestId;
    }
    if (existing.status === 'Approved') await syncFacultySubject(existing);
    if (conflictOnDuplicate && !byRequest) {
      throw Object.assign(new Error(
        `This faculty is already assigned to ${data.subjectId}, ${data.semesterId}, section ${data.section || 'all'} for the current academic session.`
      ), { status: 409, code: 'DUPLICATE_TEACHING_ALLOCATION', allocation: existing });
    }
    return { allocation: existing, created: false, duplicate: true };
  }

  const pending = await TeachingAllocation.findOne({
    identityCore: identity.identityCore, status: { $in: ['Pending', 'Proposed'] }
  }).lean();
  if (pending) {
    throw Object.assign(new Error('A pending allocation already exists for this teaching scope.'), {
      status: 409, code: 'PENDING_TEACHING_ALLOCATION', allocation: pending
    });
  }

  const fields = {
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
    allocationReference: data.allocationReference || reference('TA'),
    academicSession: data.academicSession || data.batch || '',
    lectureHours: Number(data.lectureHours) || 0,
    practicalHours: Number(data.practicalHours) || 0,
    tutorialHours: Number(data.tutorialHours) || 0,
    weeklyHours: Number(data.weeklyHours) || 0,
    status: data.status || 'Approved',
    startDate: data.startDate || new Date(),
    endDate: data.endDate || null,
    approvedBy: data.approvedBy || '',
    approvedAt: data.status === 'Approved' ? new Date() : null,
    createdBy: data.createdBy || '',
    sourceRequestId: data.sourceRequestId || null,
    remark: data.remark || '',
    ...identity
  };

  let allocation;
  try {
    allocation = await TeachingAllocation.create(fields);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const raced = await TeachingAllocation.findOne({
      identityCore: identity.identityCore, status: 'Approved'
    }).lean() || await TeachingAllocation.findOne({ ...legacyScopeQuery(data), status: 'Approved' }).lean();
    if (!raced) throw error;
    if (conflictOnDuplicate && !byRequest) {
      throw Object.assign(new Error('This faculty is already assigned to the selected teaching scope.'), {
        status: 409, code: 'DUPLICATE_TEACHING_ALLOCATION', allocation: raced
      });
    }
    await syncFacultySubject(raced);
    return { allocation: raced, created: false, duplicate: true };
  }
  if (allocation.status === 'Approved') await syncFacultySubject(allocation);
  return { allocation, created: true, duplicate: false };
}

/** Faculty may enter marks/teach only through an effective approved allocation. */
export async function marksAuthority(user, subjectId, {
  allocationId, section, labGroup, batch, semesterId, collegeId
} = {}) {
  if (user.role === 'admin') return { allowed: true, source: 'admin' };
  if (user.role !== 'faculty') return { allowed: false, reason: 'Faculty role required' };
  const allocations = await activeAllocations(user.identifier, { subjectId, collegeId });
  if (!allocations.length) {
    // A revoked / rejected / expired / future allocation must never be
    // overridden by an older subject-level FacultySubject grant.
    const anyAllocation = await TeachingAllocation.exists({ facultyId: user.identifier, subjectId });
    if (anyAllocation) return { allowed: false, reason: 'Your teaching allocation for this subject is not currently effective.' };
    const legacy = await FacultySubject.exists({ facultyId: user.identifier, subjectId });
    return legacy
      ? { allowed: true, source: 'FacultySubject (legacy)', allocations: [] }
      : { allowed: false, reason: 'No active teaching allocation was found.' };
  }
  let chosen = allocations;
  if (allocationId) chosen = chosen.filter((a) => String(a._id) === String(allocationId));
  if (section) chosen = chosen.filter((a) => (a.section || '') === String(section));
  if (labGroup) chosen = chosen.filter((a) => (a.labGroup || '') === String(labGroup));
  if (batch) chosen = chosen.filter((a) => (a.batch || '') === String(batch));
  if (semesterId) chosen = chosen.filter((a) => (a.semesterId || '') === String(semesterId));
  if (!chosen.length) return { allowed: false, reason: 'You are not authorized for this teaching scope.' };
  return { allowed: true, source: 'TeachingAllocation', allocations: chosen, allocation: chosen[0] };
}

/**
 * De-duplicated allocation-level workload. Combined classes, shared teaching
 * and overlapping legacy rows are counted once; delivered (timetable/attendance)
 * workload is deliberately not part of this calculation.
 */
export function workloadSummary(rows) {
  const unique = dedupeAllocations(rows || []);
  return {
    allocations: unique.length,
    subjects: new Set(unique.map((a) => a.subjectId)).size,
    sections: new Set(unique.map((a) => a.section).filter(Boolean)).size,
    lectureHours: unique.reduce((sum, a) => sum + (Number(a.lectureHours) || 0), 0),
    practicalHours: unique.reduce((sum, a) => sum + (Number(a.practicalHours) || 0), 0),
    tutorialHours: unique.reduce((sum, a) => sum + (Number(a.tutorialHours) || 0), 0),
    weeklyHours: unique.reduce((sum, a) => sum + (Number(a.weeklyHours) || 0), 0),
    allocationIds: unique.map((a) => String(a._id))
  };
}

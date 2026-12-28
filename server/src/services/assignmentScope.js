import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import Student from '../models/Student.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';

// Sentinel the UI uses for "all sections this faculty is approved to teach".
export const ALL_ASSIGNED = '__ALL_ASSIGNED__';

const uniq = (rows) => [...new Set(rows.filter((v) => v !== undefined && v !== null && v !== '').map(String))];
export const activeOn = (allocation, now) => {
  if (allocation.startDate && new Date(allocation.startDate) > now) return false;
  if (allocation.endDate && new Date(allocation.endDate) < now) return false;
  return true;
};

const denied = (message, status = 403) => ({ error: { status, message } });

/**
 * Authoritative scope for one faculty / subject / semester.
 *
 * Approved, currently effective TeachingAllocation records are the source of
 * truth. A legacy FacultySubject is only used when NO TeachingAllocation for
 * that faculty+subject exists at all — it is a sectionless subject-level grant
 * and never overrides a real allocation. Missing scope is never treated as
 * unrestricted access to every section of the semester.
 */
export async function scopeFor({ facultyId, subjectId, semesterId, now = new Date(), action = 'publication' }) {
  const all = await TeachingAllocation.find({ facultyId, subjectId }).lean();
  const relevant = all.filter((a) => !semesterId || a.semesterId === semesterId);

  if (all.length && !relevant.length) {
    return denied('No active teaching allocation was found for the selected semester.', 403);
  }

  if (relevant.length) {
    const approved = relevant.filter((a) => a.status === 'Approved' && activeOn(a, now));
    if (!approved.length) {
      const anyApproved = relevant.some((a) => a.status === 'Approved');
      const anyEffective = relevant.some((a) => a.status === 'Approved' && activeOn(a, now));
      if (!anyApproved) return denied('Your teaching allocation for this subject is not approved. This action is blocked.');
      if (!anyEffective) return denied('Your teaching allocation for this subject is not currently effective. This action is blocked.');
      return denied('No active teaching allocation was found for the selected subject.');
    }
    const sections = uniq(approved.map((a) => a.section));
    const labGroups = uniq(approved.map((a) => a.labGroup));
    const courseIds = uniq(approved.map((a) => a.courseId));
    const batches = uniq(approved.map((a) => a.batch));
    const sectionless = sections.length === 0 && labGroups.length === 0;
    return {
      source: 'TeachingAllocation',
      sections, labGroups, courseIds, batches, sectionless,
      allocations: approved
    };
  }

  // Legacy fallback — only when there is no allocation record at all.
  const legacy = await FacultySubject.findOne({ facultyId, subjectId }).lean();
  if (!legacy) return denied('You are not assigned to this subject.');
  if (legacy.semesterId && semesterId && legacy.semesterId !== semesterId) {
    return denied('You are not assigned to this semester for this subject.');
  }
  return {
    source: 'FacultySubject (legacy)',
    sections: [], labGroups: [],
    courseIds: uniq([legacy.courseId]), batches: [],
    sectionless: true,
    allocations: []
  };
}

/**
 * Resolve the exact student recipients for an assignment request.
 * Returns {error} or a deterministic, de-duplicated recipient list.
 */
export async function resolveRecipients({
  facultyId, subjectId, semesterId, collegeId,
  section = '', labGroup = '', batch = '', rollnos = null,
  isElective = false, electiveGroup = '', now = new Date(), action = 'publication'
}) {
  const scope = await scopeFor({ facultyId, subjectId, semesterId, now, action });
  if (scope.error) return scope;

  const requestedSection = String(section || '').trim();
  const requestedLab = String(labGroup || '').trim();
  let selectedSections = [];
  let selectedLabGroups = [];

  if (!scope.sectionless) {
    if (requestedSection === ALL_ASSIGNED) {
      selectedSections = scope.sections;
    } else if (requestedSection) {
      if (!scope.sections.includes(requestedSection)) {
        return denied('You are not authorized for this section.');
      }
      selectedSections = [requestedSection];
    } else if (scope.sections.length === 1) {
      // Single-section faculty: auto-resolve to the one approved section.
      selectedSections = scope.sections;
    } else if (scope.sections.length > 1) {
      return denied('Please select an assigned section.', 400);
    }
    // A lab-only approved allocation has no section scope; recipients are
    // narrowed by lab group below.
  } else if (requestedSection && requestedSection !== ALL_ASSIGNED) {
    selectedSections = [requestedSection]; // explicit narrowing of a sectionless grant
  }

  if (scope.labGroups.length) {
    if (requestedLab === ALL_ASSIGNED) {
      selectedLabGroups = scope.labGroups;
    } else if (requestedLab) {
      if (!scope.labGroups.includes(requestedLab)) {
        return denied('You are not authorized for this lab group.');
      }
      selectedLabGroups = [requestedLab];
    } else if (scope.labGroups.length === 1) {
      // Single lab group: auto-resolve, like the single-section workflow.
      selectedLabGroups = scope.labGroups;
    } else {
      return denied('Please select an assigned lab group.', 400);
    }
  } else if (requestedLab && requestedLab !== ALL_ASSIGNED) {
    selectedLabGroups = [requestedLab]; // explicit narrowing of a sectionless grant
  }

  const query = { semesterId };
  if (collegeId !== undefined) query.collegeId = collegeIdQuery(collegeId);
  if (selectedSections.length) query.section = { $in: selectedSections };
  if (selectedLabGroups.length) query.labGroup = { $in: selectedLabGroups };
  if (scope.courseIds.length) query.courseId = { $in: scope.courseIds };
  // The semesterId is the authoritative academic scope. Allocation batch
  // metadata can be stale, so it is only a caller-supplied narrowing hint.
  if (batch) query.session = String(batch).trim();
  // Only active, already-effective enrolments are eligible on the assessment date.
  query.enrolmentStatus = { $in: ['Active', 'Provisional'] };
  query.$or = [{ enrolledOn: { $exists: false } }, { enrolledOn: null }, { enrolledOn: { $lte: now } }];

  let rollnoFilter = Array.isArray(rollnos)
    ? uniq(rollnos)
    : (rollnos ? uniq(String(rollnos).split(',')) : null);
  if (isElective) {
    const registrationQuery = { subjectId, status: 'Approved' };
    if (electiveGroup) registrationQuery.electiveGroup = electiveGroup;
    const approved = await ElectiveRegistration.distinct('rollno', registrationQuery);
    rollnoFilter = rollnoFilter ? rollnoFilter.filter((r) => approved.includes(r)) : approved;
  }
  if (rollnoFilter) {
    if (!rollnoFilter.length) return { ...scope, sections: selectedSections, labGroups: selectedLabGroups, students: [] };
    query.rollno = { $in: rollnoFilter };
  }

  const rows = await Student.find(query).select('rollno name courseId semesterId section labGroup session enrolmentStatus -_id').lean();
  const byRoll = new Map();
  rows.forEach((s) => { if (!byRoll.has(s.rollno)) byRoll.set(s.rollno, s); });

  return {
    ...scope,
    sections: selectedSections,
    labGroups: selectedLabGroups,
    students: [...byRoll.values()],
    rollnos: [...byRoll.keys()]
  };
}

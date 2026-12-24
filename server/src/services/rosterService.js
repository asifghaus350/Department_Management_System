/**
 * Step 04.7 — authoritative roster eligibility.
 *
 * Resolves which students belong on a subject/section/lab-group register on a
 * specific academic date, using historical placement (transfers/promotions),
 * enrolment date, withdrawal/graduation status and elective approval. The
 * result is used by attendance registers, lifecycle endpoints and reports so
 * an ineligible or withdrawn student can never be marked present by accident.
 */
import Student from '../models/Student.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';
import { academicDateKey } from './academicOccurrence.js';

const same = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
const blank = (v) => !String(v || '').trim();

export const DEFAULT_ELIGIBLE_STATUSES = ['Active', 'Provisional'];

export function eligibleStatuses(settings = {}) {
  const configured = Array.isArray(settings.attendanceEligibilityStatuses)
    ? settings.attendanceEligibilityStatuses.filter(Boolean)
    : [];
  return configured.length ? configured : DEFAULT_ELIGIBLE_STATUSES;
}

/**
 * Placement effective on a date. semesterHistory rows store the PRIOR
 * placement with `until` (and often `effectiveDate`) equal to the transfer /
 * promotion effective date, so a date before that cut-off belongs to the
 * earliest history entry ending after it; afterwards the current placement.
 */
export function placementForDate(student, dateKey) {
  const key = String(dateKey || '').slice(0, 10);
  const history = (student.semesterHistory || [])
    .map((h) => ({
      ...h,
      untilKey: academicDateKey(h.until || h.effectiveDate || '')
    }))
    .filter((h) => h.untilKey && h.semesterId)
    .filter((h) => h.untilKey > key)
    .sort((a, b) => a.untilKey.localeCompare(b.untilKey));
  if (history.length) {
    const old = history[0];
    return {
      semesterId: old.semesterId,
      section: old.section || '',
      labGroup: old.labGroup || '',
      fromHistory: true,
      historyRef: old.decisionRef || '',
      until: old.untilKey
    };
  }
  return {
    semesterId: student.semesterId || '',
    section: student.section || '',
    labGroup: student.labGroup || '',
    fromHistory: false,
    historyRef: '',
    until: ''
  };
}

/**
 * Never throws on missing student context; returns a structured decision with
 * a human-readable reason so reports can explain exclusions.
 */
export function evaluateEligibility(student, subject, slotOrFilter = {}, dateKey = '', settings = {}) {
  const key = String(dateKey || '').slice(0, 10) || academicDateKey(new Date());
  const enrolledOnKey = student.enrolledOn ? academicDateKey(student.enrolledOn) : '';
  if (enrolledOnKey && key < enrolledOnKey) {
    return { eligible: false, reason: `Before enrolment date (${enrolledOnKey})`, placement: placementForDate(student, key) };
  }
  const placement = placementForDate(student, key);
  const statuses = eligibleStatuses(settings);
  const status = student.enrolmentStatus || 'Active';
  const exitedKey = student.exitedOn ? academicDateKey(student.exitedOn) : '';
  // A student who exited after this historical date is still part of that
  // date's historical roster; a currently withdrawn student without an exit
  // date is excluded from new marking (fail closed).
  const historicalExitAllows = exitedKey && key < exitedKey;
  if (!statuses.includes(status) && !historicalExitAllows) {
    return { eligible: false, reason: `Enrolment status is ${status}`, placement };
  }
  if (placement.semesterId !== subject.semesterId) {
    return { eligible: false, reason: `Not enrolled in semester ${subject.semesterId} on ${key}`, placement };
  }
  const filter = slotOrFilter || {};
  if (!blank(filter.section) && !same(placement.section, filter.section)) {
    return { eligible: false, reason: `Placed in section ${placement.section || 'unassigned'}, not ${filter.section}`, placement };
  }
  if (!blank(filter.labGroup) && !same(placement.labGroup, filter.labGroup)) {
    return { eligible: false, reason: `Placed in lab group ${placement.labGroup || 'unassigned'}, not ${filter.labGroup}`, placement };
  }
  const placementBatch = placement.batch || placement.batchId || student.batchId || '';
  if (!blank(filter.batch) && !blank(placementBatch) && !same(placementBatch, filter.batch)) {
    return { eligible: false, reason: `Batch ${placementBatch} does not match ${filter.batch}`, placement };
  }
  const placementProgramme = placement.programmeId || placement.programmeApprovalId || student.programmeApprovalId || '';
  if (!blank(filter.programmeId) && !blank(placementProgramme) && !same(placementProgramme, filter.programmeId)) {
    return { eligible: false, reason: 'Programme/approval does not match the class', placement };
  }
  return { eligible: true, reason: '', placement };
}

/**
 * Return the eligible roster and the excluded students with reasons.
 * `subject` is a Subject document, `dateKey` a YYYY-MM-DD string.
 */
export async function resolveRoster({
  subject, date, section = '', labGroup = '', batch = '', programmeId = '',
  collegeId = 'MAIN', settings = {}, includeExcluded = true, extraQuery = {}
} = {}) {
  if (!subject) throw new Error('Subject is required to resolve a roster');
  const dateKey = String(date || academicDateKey(new Date())).slice(0, 10);
  const query = {
    collegeId: collegeIdQuery(collegeId),
    ...extraQuery
  };
  // Fetch all candidates in the subject's semester (history may place them
  // there even if their current semester has since changed), then evaluate.
  const semesterIds = new Set([subject.semesterId]);
  const students = await Student.find({
    ...query,
    $or: [
      { semesterId: subject.semesterId },
      { 'semesterHistory.semesterId': subject.semesterId }
    ]
  }).select('rollno name enroll semesterId section labGroup batchId programmeApprovalId enrolledOn enrolmentStatus exitedOn semesterHistory -_id')
    .sort({ rollno: 1 }).lean();

  let approvedElective = null;
  if (subject.type === 'Elective') {
    const approved = await ElectiveRegistration.distinct('rollno', {
      subjectId: subject.subjectId, status: 'Approved'
    });
    approvedElective = new Set(approved);
  }
  const slotFilter = { section, labGroup, batch, programmeId };
  const eligible = [];
  const excluded = [];
  for (const student of students) {
    if (approvedElective && !approvedElective.has(student.rollno)) {
      if (includeExcluded) excluded.push({ rollno: student.rollno, name: student.name, reason: 'Elective registration not approved' });
      continue;
    }
    const decision = evaluateEligibility(student, subject, slotFilter, dateKey, settings);
    if (!decision.eligible) {
      if (includeExcluded) excluded.push({ rollno: student.rollno, name: student.name, reason: decision.reason });
      continue;
    }
    eligible.push({
      rollno: student.rollno,
      name: student.name,
      enroll: student.enroll || '',
      semesterId: decision.placement.semesterId,
      section: decision.placement.section || '',
      labGroup: decision.placement.labGroup || '',
      fromHistory: decision.placement.fromHistory,
      historyRef: decision.placement.historyRef || '',
      eligibility: 'Eligible'
    });
  }
  return {
    date: dateKey,
    subjectId: subject.subjectId,
    semesterId: subject.semesterId,
    eligible,
    excluded,
    eligibleRollnos: eligible.map((s) => s.rollno)
  };
}

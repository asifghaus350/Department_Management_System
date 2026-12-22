import Course from '../models/Course.js';
import Hod from '../models/Hod.js';
import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import ActingAssignment from '../models/ActingAssignment.js';
import AcademicEscalation from '../models/AcademicEscalation.js';
import { assertAcademicAuthority, ACADEMIC_PERMISSIONS as P } from '../services/effectiveAuthority.js';
import { isPublished } from '../services/effectiveTimetable.js';
import { collegeIdQuery, resolveCollegeId } from '../middleware/collegeScope.js';
import { dedupeAllocations } from '../services/teachingScope.js';
import { sendError } from '../utils/crud.js';

/**
 * Step 04.5 — Permanent Dean & Acting Dean TIMETABLE OVERSIGHT.
 * Read-only monitoring across authorized school/departments. Monitoring never
 * grants departmental editing, approval or publication authority.
 */

async function oversightContext(req) {
  const authority = await assertAcademicAuthority(req, P.MONITORING_VIEW_DEPARTMENTAL_REPORTS, { role: 'dean' });
  const college = resolveCollegeId(authority.collegeId);
  const schoolId = authority.schoolId || req.user.schoolId || '';
  if (!schoolId) {
    const error = new Error('Dean school scope is required');
    error.status = 403;
    throw error;
  }
  const departments = await Course.find({
    schoolId, collegeId: collegeIdQuery(college)
  }).select('courseId name schoolId collegeId -_id').lean();
  return { authority, college, schoolId, departments };
}

const matchQuery = (req, base = {}) => {
  const q = { ...base };
  if (req.query.departmentId) q.courseId = String(req.query.departmentId);
  if (req.query.semesterId) q.semesterId = String(req.query.semesterId);
  if (req.query.programmeId) q.programmeId = String(req.query.programmeId);
  if (req.query.academicSession) q.academicSession = String(req.query.academicSession);
  if (req.query.facultyId) q.facultyId = String(req.query.facultyId);
  if (req.query.subjectId) q.subjectId = String(req.query.subjectId);
  if (req.query.status) q.status = String(req.query.status);
  return q;
};

export async function timetableOversight(req, res) {
  try {
    const { authority, college, schoolId, departments } = await oversightContext(req);
    const departmentIds = departments.map((d) => d.courseId);
    const dateFrom = String(req.query.dateFrom || '');
    const dateTo = String(req.query.dateTo || '');
    const inRange = (date) => (!dateFrom || String(date || '') >= dateFrom)
      && (!dateTo || String(date || '') <= dateTo);

    const [allSlots, allAllocations, allChanges, hods, acting, escalations, faculty, subjects, semesters] =
      await Promise.all([
        Timetable.find({
          collegeId: collegeIdQuery(college),
          courseId: { $in: departmentIds },
          ...(req.query.departmentId ? { courseId: String(req.query.departmentId) } : {}),
          ...(req.query.semesterId ? { semesterId: String(req.query.semesterId) } : {}),
          ...(req.query.subjectId ? { subjectId: String(req.query.subjectId) } : {}),
          ...(req.query.status ? { status: String(req.query.status) } : {})
        }).lean(),
        TeachingAllocation.find({
          collegeId: collegeIdQuery(college),
          courseId: { $in: departmentIds }
        }).lean(),
        TimetableChange.find({
          collegeId: collegeIdQuery(college),
          courseId: { $in: departmentIds },
          ...(dateFrom || dateTo ? { $or: [{ date: { $gte: dateFrom, $lte: dateTo || '9999-12-31' } },
            { newDate: { $gte: dateFrom || '0000-01-01', $lte: dateTo || '9999-12-31' } }] } : {})
        }).lean(),
        Hod.find({ collegeId: collegeIdQuery(college), departmentId: { $in: departmentIds } })
          .select('hodId name departmentId -_id').lean(),
        ActingAssignment.find({
          collegeId: collegeIdQuery(college), role: 'hod',
          departmentId: { $in: departmentIds }
        }).sort({ createdAt: -1 }).lean(),
        AcademicEscalation.find({
          collegeId: collegeIdQuery(college), schoolId,
          status: { $in: ['Pending', 'Under Review', 'Returned'] }
        }).lean(),
        Faculty.find({ collegeId: collegeIdQuery(college), departmentId: { $in: departmentIds } })
          .select('facultyId name departmentId accountStatus -_id').lean(),
        Subject.find({ collegeId: collegeIdQuery(college) })
          .select('subjectId name semesterId -_id').lean(),
        Semester.find({ collegeId: collegeIdQuery(college) })
          .select('semesterId courseId session -_id').lean()
      ]);

    const activeActing = acting.filter((a) => a.status === 'Active' && a.acceptedAt
      && !a.suspended && new Date(a.until) > new Date());
    const slots = allSlots.filter((s) => inRange(s.effectiveFrom || s.createdAt));
    const allocations = dedupeAllocations(allAllocations);
    const changes = allChanges.filter((c) => inRange(c.newDate || c.date));
    const effectiveChanges = changes.filter((c) => c.active !== false
      && ['Approved', 'Completed'].includes(c.status));
    const conflicts = slots.filter((s) => Number(s.conflictCount) > 0).length;

    const summaryRows = departments
      .filter((d) => !req.query.departmentId || d.courseId === String(req.query.departmentId))
      .map((dept) => {
        const deptSlots = slots.filter((s) => s.courseId === dept.courseId);
        const published = deptSlots.filter(isPublished);
        const pendingSlots = deptSlots.filter((s) => s.status === 'Pending' || (s.status === 'Approved' && !s.publishedAt));
        const deptChanges = changes.filter((c) => c.courseId === dept.courseId);
        const deptAllocations = allocations.filter((a) => a.courseId === dept.courseId);
        const deptFaculty = faculty.filter((f) => f.departmentId === dept.courseId);
        const assignedSubjects = new Set(deptAllocations.map((a) => a.subjectId));
        const deptSemesters = semesters.filter((s) => s.courseId === dept.courseId);
        const deptSubjectRows = subjects.filter((s) => deptSemesters.some((sem) => sem.semesterId === s.semesterId));
        const actingRow = activeActing.find((a) => a.departmentId === dept.courseId) || null;
        return {
          departmentId: dept.courseId,
          departmentName: dept.name || dept.courseId,
          hod: actingRow ? `${actingRow.name || actingRow.identifier} (Acting)` :
            (hods.find((h) => h.departmentId === dept.courseId)?.name || 'Not assigned'),
          actingHod: actingRow ? {
            reference: actingRow.reference, identifier: actingRow.identifier,
            from: actingRow.from, until: actingRow.until,
            delegatedPermissions: actingRow.delegatedPermissions || null
          } : null,
          publishedClasses: published.length,
          pendingSlots: pendingSlots.length,
          pendingDecisions: pendingSlots.length
            + deptChanges.filter((c) => ['Pending', 'Returned', 'AwaitingSubstituteAcceptance'].includes(c.status)).length
            + deptAllocations.filter((a) => a.status === 'Proposed').length,
          pendingAllocations: deptAllocations.filter((a) => a.status === 'Proposed').length,
          cancellationCount: deptChanges.filter((c) => c.type === 'Cancelled' && ['Approved', 'Completed'].includes(c.status)).length,
          rescheduledCount: deptChanges.filter((c) => c.type === 'Rescheduled' && ['Approved', 'Completed'].includes(c.status)).length,
          substituteCount: deptChanges.filter((c) => c.substituteFacultyId && ['Approved', 'Completed', 'AwaitingSubstituteAcceptance'].includes(c.status)).length,
          makeupCount: deptChanges.filter((c) => c.type === 'Makeup' && ['Approved', 'Completed'].includes(c.status)).length,
          conflictCount: deptSlots.filter((s) => Number(s.conflictCount) > 0).length,
          facultyCount: deptFaculty.length,
          workload: deptFaculty.length ? Math.round((deptAllocations.length / deptFaculty.length) * 10) / 10 : 0,
          unallocatedSubjects: deptSubjectRows.filter((s) => !assignedSubjects.has(s.subjectId)).length,
          publicationStatus: published.length ? 'Published' : pendingSlots.length ? 'Pending publication' : 'No slots'
        };
      });

    const cards = {
      assignedDepartments: summaryRows.length,
      publishedTimetables: slots.filter(isPublished).length,
      pendingApprovals: summaryRows.reduce((n, r) => n + r.pendingSlots, 0),
      pendingAllocations: summaryRows.reduce((n, r) => n + r.pendingAllocations, 0),
      unresolvedConflicts: conflicts,
      cancelledClasses: changes.filter((c) => c.type === 'Cancelled' && ['Approved', 'Completed'].includes(c.status)).length,
      rescheduledClasses: changes.filter((c) => c.type === 'Rescheduled' && ['Approved', 'Completed'].includes(c.status)).length,
      substituteArrangements: changes.filter((c) => c.substituteFacultyId && ['Approved', 'Completed', 'AwaitingSubstituteAcceptance'].includes(c.status)).length,
      makeupClasses: changes.filter((c) => c.type === 'Makeup' && ['Approved', 'Completed'].includes(c.status)).length,
      pendingEscalations: escalations.length,
      actingHodAssignments: activeActing.length
    };

    res.json({
      collegeId: college,
      schoolId,
      acting: authority.isActing ? {
        reference: authority.actingAssignmentRef,
        assignmentId: authority.actingAssignmentId,
        effectiveStart: authority.effectiveStart,
        effectiveEnd: authority.effectiveEnd,
        delegatedPermissions: authority.delegatedPermissions
      } : null,
      filters: {
        departments: departments.map((d) => ({ id: d.courseId, name: d.name || d.courseId })),
        semesters: semesters.map((s) => ({ id: s.semesterId, courseId: s.courseId, session: s.session })),
        faculty: faculty.map((f) => ({ id: f.facultyId, name: f.name })),
        subjects: subjects.map((s) => ({ id: s.subjectId, name: s.name }))
      },
      cards,
      departments: summaryRows,
      actingHodStatus: activeActing.map((a) => ({
        reference: a.reference, identifier: a.identifier, name: a.name,
        departmentId: a.departmentId, from: a.from, until: a.until,
        status: a.status, delegatedPermissions: a.delegatedPermissions || null
      })),
      pendingEscalations: escalations,
      effectiveChangeCount: effectiveChanges.length
    });
  } catch (error) {
    sendError(res, error, 'Could not load timetable oversight');
  }
}

export async function departmentOversightDetail(req, res) {
  try {
    const { authority, college, schoolId, departments } = await oversightContext(req);
    const departmentId = String(req.params.departmentId || '');
    if (!departments.some((d) => d.courseId === departmentId)) {
      return res.status(404).json({ message: 'Department not found in your school' });
    }
    const [slots, allocations, changes, acting, escalations] = await Promise.all([
      Timetable.find(matchQuery(req, { collegeId: collegeIdQuery(college), courseId: departmentId })).lean(),
      TeachingAllocation.find(matchQuery(req, { collegeId: collegeIdQuery(college), courseId: departmentId })).lean(),
      TimetableChange.find(matchQuery(req, { collegeId: collegeIdQuery(college), courseId: departmentId })).lean(),
      ActingAssignment.find({
        collegeId: collegeIdQuery(college), role: 'hod', departmentId, status: 'Active'
      }).sort({ createdAt: -1 }).lean(),
      AcademicEscalation.find({
        collegeId: collegeIdQuery(college), departmentId,
        status: { $in: ['Pending', 'Under Review', 'Returned', 'Approved', 'Rejected', 'Resolved'] }
      }).sort({ createdAt: -1 }).lean()
    ]);
    res.json({
      collegeId: college,
      schoolId,
      departmentId,
      actingHod: acting[0] || null,
      slots,
      allocations: dedupeAllocations(allocations),
      changes,
      escalations,
      conflicts: slots.filter((s) => Number(s.conflictCount) > 0),
      monitoringOnly: true,
      delegatedPermissions: authority.permissions
    });
  } catch (error) {
    sendError(res, error, 'Could not load department oversight detail');
  }
}

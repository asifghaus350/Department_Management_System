import TeachingAllocation from '../models/TeachingAllocation.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import Notification from '../models/Notification.js';
import AttendanceReminder from '../models/AttendanceReminder.js';
import MarkSheetReview from '../models/MarkSheetReview.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import Course from '../models/Course.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import Attendance from '../models/Attendance.js';
import Announcement from '../models/Announcement.js';
import MarkSheet from '../models/MarkSheet.js';
import ResultScheme from '../models/ResultScheme.js';
import LeaveRequest from '../models/LeaveRequest.js';
import CertificateRequest from '../models/CertificateRequest.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import {
  assertAcademicCollege, collegeQuery, collegeIdQuery, collegeSemesterIds, sameCollege, resolveCollegeId
} from '../middleware/collegeScope.js';
import { recordAuthority, collegeOf } from '../utils/authority.js';
import AttendanceSession from '../models/AttendanceSession.js';
import ResultPublication from '../models/ResultPublication.js';
import { storePublication, notifyResultChanges } from '../services/resultPublication.js';
import { inDepartment } from '../middleware/hodAccess.js';
import DeanPermission from '../models/DeanPermission.js';
import ResultApproval from '../models/ResultApproval.js';
import { defaultScheme } from '../utils/grades.js';
import { sendError } from '../utils/crud.js';
import { findClash, rangeOf } from '../utils/clash.js';
import { ensureAllocation, dedupeAllocations, workloadSummary } from '../services/teachingScope.js';
import { validateSchedule, conflictResponse, withScheduleGuard } from '../services/timetableConflictService.js';
import Batch from '../models/Batch.js';
import LabGroup from '../models/LabGroup.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { DAY_KEYS } from '../utils/schedule.js';
import { facultyWorkloadBreakdown, buildSchedule, ymd } from '../services/effectiveTimetable.js';
import { computeWorkload, workloadPublicRow } from '../services/workloadService.js';
import { getSettings } from '../utils/settings.js';
import { buildCsv } from '../utils/csv.js';
import { notifyRecipient } from '../utils/notify.js';
import { emitSync } from '../realtime/index.js';
import { assertAcademicAuthority, isSameEmployee, ACADEMIC_PERMISSIONS as P } from '../services/effectiveAuthority.js';
import { routeToAlternativeReviewer } from '../services/authorityLifecycle.js';

const statusPermissionForAllocation = (status) => {
  if (status === 'Approved') return P.ALLOCATION_APPROVE;
  if (status === 'Replaced') return P.ALLOCATION_TRANSFER;
  if (status === 'Returned') return P.ALLOCATION_MODIFY;
  return P.ALLOCATION_REVOKE;
};

const todayStart = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};
const dateParam = (value) => (value ? new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`) : todayStart());
// Monday..Sunday of the current week (local calendar, inclusive YYYY-MM-DD).
function currentWeekRange() {
  const now = new Date();
  const day = now.getDay();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((day + 6) % 7));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { from: ymd(monday), to: ymd(sunday) };
}

// Record-level guard: changing an ID in the URL must never expose another department.
function assertDept(value, departmentId, label) {
  if (!inDepartment(value, departmentId)) {
    const error = new Error(`${label} does not belong to your department`);
    error.status = 403;
    throw error;
  }
}

async function deptContext(req) {
  const departmentId = req.user.departmentId;
  const rawCollegeId = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
  const collegeId = collegeIdQuery(rawCollegeId);
  const ownedSemesterIds = await collegeSemesterIds(req);
  const semesters = await Semester.find({ courseId: departmentId, semesterId: { $in: ownedSemesterIds } })
    .select('semesterId name courseId -_id')
    .lean();
  const semesterIds = semesters.map((s) => s.semesterId);
  const subjects = await Subject.find({ semesterId: { $in: semesterIds } }).lean();
  const subjectIds = subjects.map((s) => s.subjectId);
  const subjectMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
  const faculty = await Faculty.find({ departmentId, collegeId })
    .select('facultyId name qualification -_id')
    .lean();
  const facultyMap = Object.fromEntries(faculty.map((f) => [f.facultyId, f.name]));
  return { departmentId, collegeId, rawCollegeId, semesters, semesterIds, subjects, subjectIds, subjectMap, faculty, facultyMap };
}

async function departmentProfileRequests(req, departmentId) {
  const collegeId = collegeQuery(req);
  const [students, faculty] = await Promise.all([
    Student.distinct('_id', { courseId: departmentId, collegeId }),
    Faculty.distinct('_id', { departmentId, collegeId })
  ]);
  return ProfileChangeRequest.find({
    status: 'pending',
    $or: [
      { role: 'student', userId: { $in: students } },
      { role: 'faculty', userId: { $in: faculty } }
    ]
  }).lean();
}

const decorateAllocation = (a, ctx) => ({
  ...a,
  facultyName: a.facultyName || ctx.facultyMap[a.facultyId] || a.facultyId,
  subjectName: a.subjectName || ctx.subjectMap[a.subjectId]?.name || a.subjectId
});

// Allocation decisions reach the affected Faculty directly. The notification
// is college/department specific because it is written by the acting HOD's
// protected request and addressed only to the allocated employee.
async function notifyAllocation(allocation, title, message, actor) {
  await notifyRecipient({
    recipient: allocation.facultyId, audience: 'faculty', title, message,
    category: 'general', link: '/faculty/subjects', recordId: String(allocation._id),
    createdBy: actor || 'system',
    collegeId: allocation.collegeId || 'MAIN',
    departmentId: allocation.courseId || ''
  });
}

/* ---------------- Overview: the three HOD questions ---------------- */

export async function hodOverview(req, res) {
  try {
    const ctx = await deptContext(req);
    const date = dateParam(req.query.date);
    const filters = {
      term: String(req.query.term || ''),
      semesterId: String(req.query.semesterId || ''),
      batch: String(req.query.batch || ''),
      section: String(req.query.section || ''),
      subjectId: String(req.query.subjectId || '')
    };

    // Academic year / term narrows the semester set before anything else.
    if (filters.term) {
      const termSemesters = await Semester.find({
        courseId: ctx.departmentId,
        session: filters.term
      }).select('semesterId -_id').lean();
      ctx.semesterIds = ctx.semesterIds.filter((id) => termSemesters.some((s) => s.semesterId === id));
    }
    if (filters.semesterId) {
      ctx.semesterIds = ctx.semesterIds.filter((id) => id === filters.semesterId);
    }
    ctx.subjects = ctx.subjects.filter(
      (s) => ctx.semesterIds.includes(s.semesterId) && (!filters.subjectId || s.subjectId === filters.subjectId)
    );
    ctx.subjectIds = ctx.subjects.map((s) => s.subjectId);

    const allocationQuery = {
      courseId: ctx.departmentId,
      status: 'Approved',
      semesterId: { $in: ctx.semesterIds }
    };
    if (filters.batch) allocationQuery.batch = filters.batch;
    if (filters.section) allocationQuery.section = filters.section;
    if (filters.subjectId) allocationQuery.subjectId = filters.subjectId;

    const [allocations, pendingAllocations, timetable, pendingTimetable, corrections, pendingLeaves, pendingCertificates, scopedProfileRequests, pendingTimetableChanges] =
      await Promise.all([
        TeachingAllocation.find({ ...allocationQuery, collegeId: ctx.collegeId }).lean(),
        TeachingAllocation.countDocuments({ courseId: ctx.departmentId, status: 'Proposed', collegeId: ctx.collegeId }),
        Timetable.find({ courseId: ctx.departmentId, semesterId: { $in: ctx.semesterIds }, collegeId: ctx.collegeId }).lean(),
        Timetable.countDocuments({ courseId: ctx.departmentId, status: 'Pending', collegeId: ctx.collegeId }),
        AttendanceCorrection.find({ status: 'Pending' }).lean(),
        LeaveRequest.find({ departmentId: ctx.departmentId, status: 'Pending' }).lean(),
        CertificateRequest.find({ courseId: ctx.departmentId, status: 'Pending' }).lean(),
        departmentProfileRequests(req, ctx.departmentId),
        TimetableChange.find({
          courseId: ctx.departmentId,
          status: { $in: ['Pending', 'Returned', 'AwaitingSubstituteAcceptance'] },
          collegeId: ctx.collegeId
        }).lean()
      ]);

    const decorated = allocations.map((a) => decorateAllocation(a, ctx));

    // Who teaches whom — grouped by semester -> section -> subject.
    const teachingMap = {};
    decorated.forEach((a) => {
      const sem = a.semesterId || 'Unassigned';
      const sec = a.section || 'All';
      (teachingMap[sem] ||= {});
      (teachingMap[sem][sec] ||= []).push(a);
    });
    const classesPerFaculty = {};
    decorated.forEach((a) => {
      classesPerFaculty[a.facultyId] = (classesPerFaculty[a.facultyId] || 0) + 1;
    });
    const allocatedSubjectIds = new Set(decorated.map((a) => a.subjectId));
    const vacantSubjects = ctx.subjects.filter((s) => !allocatedSubjectIds.has(s.subjectId));

    // Pending work: registers not submitted today, missing marksheets, timetable to review.
    const registerStatus = await Promise.all(
      decorated.map(async (a) => {
        const studentsInScope = await Student.countDocuments({
          semesterId: a.semesterId,
          collegeId: ctx.collegeId,
          ...(a.section ? { section: a.section } : {})
        });
        const marked = await Attendance.countDocuments({
          subjectId: a.subjectId,
          attendanceDate: { $gte: date, $lt: new Date(date.getTime() + 86400000) }
        });
        return {
          ...a,
          students: studentsInScope,
          marked,
          status: studentsInScope === 0 ? 'No students' : marked >= studentsInScope ? 'Submitted' : 'Pending'
        };
      })
    );
    const pendingRegisters = registerStatus.filter((r) => r.status === 'Pending' && r.students > 0);

    const sheets = await MarkSheet.find({ subjectId: { $in: ctx.subjectIds } }).lean();
    const submittedSubjects = new Set(sheets.filter((s) => s.status === 'Submitted').map((s) => s.subjectId));
    const missingMarks = ctx.subjects.filter((s) => !submittedSubjects.has(s.subjectId));
    const returnedSheets = await MarkSheetReview.find({ action: 'Returned', subjectId: { $in: ctx.subjectIds } })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    // Concrete approval items with labels for the dashboard.
    const approvals = [
      ...(await TeachingAllocation.find({ courseId: ctx.departmentId, status: 'Proposed', collegeId: ctx.collegeId }).lean())
        .map((a) => ({ type: 'Teaching allocation', id: a._id, label: `${decorateAllocation(a, ctx).facultyName} → ${decorateAllocation(a, ctx).subjectName}`, detail: `${a.semesterId} · ${a.section || 'All'}` })),
      ...(await Timetable.find({ courseId: ctx.departmentId, status: 'Pending', collegeId: ctx.collegeId }).lean())
        .map((t) => ({ type: 'Timetable', id: t._id, label: `${ctx.subjectMap[t.subjectId]?.name || t.subjectId}`, detail: `${t.day} ${t.time} · Room ${t.roomno || '—'}` })),
      ...pendingTimetableChanges.map((c) => ({
        type: 'Timetable change', id: c._id,
        label: `${ctx.subjectMap[c.original?.subjectId]?.name || c.original?.subjectId || 'Class'} — ${c.type}`,
        detail: `${c.date}${c.newDate ? ` → ${c.newDate}` : ''} · ${c.status}`
      })),
      ...corrections.map((c) => ({ type: 'Attendance correction', id: c._id, label: `${c.rollno} · ${c.oldStatus} → ${c.newStatus}`, detail: c.reason })),
      ...pendingLeaves.map((r) => ({ type: 'Leave / OD', id: r._id, label: `${r.applicantName}`, detail: r.reason })),
      ...pendingCertificates.map((r) => ({ type: 'Certificate', id: r._id, label: `${r.studentName} · ${r.type}`, detail: r.purpose || '' })),
      ...scopedProfileRequests.map((r) => ({ type: 'Profile change', id: r._id, label: `${r.identifier} · ${r.field}`, detail: r.reason || '' }))
    ];

    const q = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v))).toString();
    res.json({
      department: (await Course.findOne({ courseId: ctx.departmentId }).select('name -_id').lean())?.name || ctx.departmentId,
      date: date.toISOString().slice(0, 10),
      filters,
      drilldown: {
        allocations: `/hod/allocations${q ? `?${q}` : ''}`,
        timetable: `/hod/timetable${q ? `?${q}` : ''}`,
        attendance: `/hod/attendance${q ? `?${q}` : ''}`,
        marks: `/hod/marks${q ? `?${q}` : ''}`,
        requests: '/hod/leave'
      },
      teachingMap,
      classesPerFaculty,
      vacantSubjects,
      allocations: decorated,
      pendingRegisters,
      missingMarks,
      returnedSheets,
      approvals,
      stats: {
        faculty: ctx.faculty.length,
        students: await Student.countDocuments({ courseId: ctx.departmentId, collegeId: ctx.collegeId }),
        subjects: ctx.subjects.length,
        labs: await Timetable.countDocuments({ courseId: ctx.departmentId, classType: 'Lab', collegeId: ctx.collegeId }),
        pendingAllocations,
        pendingTimetable,
        pendingTimetableChanges: pendingTimetableChanges.length,        pendingRegisters: pendingRegisters.length,
        pendingCorrections: corrections.length,
        missingMarks: missingMarks.length,
        approvals: approvals.length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load HOD overview');
  }
}

/* ---------------- Teaching allocation ---------------- */

export async function listAllocations(req, res) {
  try {
    const ctx = await deptContext(req);
    const query = { courseId: ctx.departmentId, collegeId: ctx.collegeId };
    if (req.query.status) query.status = req.query.status;
    const rows = await TeachingAllocation.find(query).sort({ createdAt: -1 }).lean();
    res.json(dedupeAllocations(rows).map((a) => decorateAllocation(a, ctx)));
  } catch (error) {
    sendError(res, error, 'Could not fetch allocations');
  }
}

export async function createAllocation(req, res) {
  try {
    const authority = await assertAcademicAuthority(req, P.ALLOCATION_CREATE, { role: 'hod' });
    const ctx = await deptContext(req);
    const body = req.body;
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    if (!body.facultyId || !body.subjectId || !body.semesterId) {
      return res.status(400).json({ message: 'facultyId, subjectId and semesterId are required' });
    }
    // A department may host shared faculty from another department, but its
    // allocations must reference subjects/semesters owned by this department.
    if (!ctx.subjectIds.includes(body.subjectId)) {
      return res.status(403).json({ message: 'Subject is outside your department' });
    }
    if (!ctx.semesterIds.includes(body.semesterId)) {
      return res.status(403).json({ message: 'Semester is outside your department' });
    }
    const subject = ctx.subjectMap[body.subjectId];
    // Subject and semester are both validated against the HOD's department
    // above. Legacy fixtures intentionally reuse a subject across semesters,
    // so the pair is not forced to a single catalogue semester here.
    // Faculty must exist in the authenticated college and have a live account.
    const faculty = await Faculty.findOne({ facultyId: body.facultyId, collegeId: collegeIdQuery(college) })
      .select('facultyId name accountStatus departmentId -_id').lean();
    if (!faculty) return res.status(404).json({ message: 'Faculty not found in your college' });
    if (faculty.accountStatus !== 'Active') {
      return res.status(403).json({ message: 'Faculty account is inactive' });
    }

    // Academic structure validation: batch → programme/session → section → lab group.
    // Legacy fixtures use batch/lab labels without structured setup records.
    // When structured records do exist they are authoritative and are enforced.
    if (body.batch) {
      const batch = await Batch.findOne({ batchId: String(body.batch), collegeId: collegeIdQuery(college) }).lean();
      if (batch) {
        if (subject.batchId && batch.programmeApprovalId && subject.batchId !== batch.batchId) {
          return res.status(409).json({ message: 'Batch does not match the subject curriculum' });
        }
        if (body.section && Array.isArray(batch.sections) && batch.sections.length
            && !batch.sections.map(String).includes(String(body.section))) {
          return res.status(409).json({ message: 'Section does not belong to the selected batch' });
        }
      }
    }
    if (body.labGroup) {
      const labs = await LabGroup.find({ collegeId: collegeIdQuery(college) })
        .select('code batchId -_id').lean();
      if (labs.length) {
        const lab = labs.find((l) => String(l.code) === String(body.labGroup));
        if (!lab) return res.status(404).json({ message: 'Lab group not found in your college' });
        if (body.batch && lab.batchId && String(lab.batchId) !== String(body.batch)) {
          return res.status(409).json({ message: 'Lab group does not belong to the selected batch' });
        }
      }
    }

    const startDate = body.startDate ? new Date(body.startDate) : new Date();
    const endDate = body.endDate ? new Date(body.endDate) : null;
    if (Number.isNaN(startDate.getTime()) || (endDate && Number.isNaN(endDate.getTime()))) {
      return res.status(400).json({ message: 'Invalid effective dates' });
    }
    if (endDate && endDate < startDate) {
      return res.status(400).json({ message: 'Effective end date cannot be before the start date' });
    }
    // Approval is a separate decision. Data-entry permission never implies it:
    // an HOD whose department explicitly disabled approve can only create drafts.
    const requested = String(body.status || 'Proposed');
    const status = requested === 'Approved' && !authority.permissions.includes(P.ALLOCATION_APPROVE)
      ? 'Proposed' : requested;
    if (status === 'Approved') {
      // Self-approval prevention on allocation approval.
      if (isSameEmployee(req, body.facultyId, body.createdByEmployeeId)) {
        const routed = await routeToAlternativeReviewer({
          req, change: { courseId: ctx.departmentId, _id: 'allocation-self' },
          reason: 'Self-approval blocked on own allocation', slot: null
        });
        return res.status(403).json({
          message: 'You cannot approve your own teaching allocation',
          code: 'SELF_APPROVAL_BLOCKED', routedTo: routed?.hodId || ''
        });
      }
    }
    const { allocation: doc } = await ensureAllocation({
      ...body,
      subjectType: subject.type || '',
      courseId: ctx.departmentId,
      collegeId: college,
      facultyName: faculty.name || body.facultyName || body.facultyId,
      subjectName: subject.name || body.subjectName || body.subjectId,
      batch: String(body.batch || ''),
      section: String(body.section || ''),
      labGroup: String(body.labGroup || ''),
      academicSession: body.academicSession || String(body.batch || ''),
      academicYear: body.academicYear || '',
      teachingComponent: body.teachingComponent || (subject.type === 'Lab' ? 'Lab' : 'Theory'),
      lectureHours: body.lectureHours, practicalHours: body.practicalHours,
      tutorialHours: body.tutorialHours, weeklyHours: body.weeklyHours,
      status,
      createdBy: req.user.identifier,
      createdByEmployeeId: authority.employeeId || null,
      startDate,
      endDate,
      approvedBy: status === 'Approved' ? req.user.identifier : ''
    }, { conflictOnDuplicate: status === 'Approved' });
    const plain = doc.toObject ? doc.toObject() : doc;
    await recordAuthority(req, {
      action: 'allocation.created', entityType: 'TeachingAllocation', entityId: String(plain._id),
      decisionBy: plain.status === 'Approved' ? req.user.identifier : '',
      fromStatus: 'None', toStatus: plain.status,
      comment: `${plain.subjectId} · ${plain.semesterId} · section ${plain.section || 'all'} · ${plain.facultyId}`
    });
    emitSync(plain.status === 'Approved' ? 'allocation.approved' : 'allocation.created', {
      users: [plain.facultyId], roles: ['hod', 'dean']
    }, { resourceId: plain._id, version: 1 });
    await notifyAllocation(plain,
      plain.status === 'Approved' ? 'Teaching allocation approved' : 'Teaching allocation submitted',
      `${plain.subjectId} · ${plain.semesterId} · section ${plain.section || 'all'} · ${plain.status}`);
    res.status(201).json({ ...plain, facultyName: plain.facultyName, subjectName: plain.subjectName });
  } catch (error) {
    sendError(res, error, 'Could not create allocation');
  }
}

async function syncFacultySubject(allocation) {
  await FacultySubject.findOneAndUpdate(
    { facultyId: allocation.facultyId, subjectId: allocation.subjectId },
    {
      $set: {
        facultyId: allocation.facultyId,
        subjectId: allocation.subjectId,
        semesterId: allocation.semesterId,
        courseId: allocation.courseId
      }
    },
    { upsert: true, new: true }
  );
}

export async function reviewAllocation(req, res) {
  try {
    const required = statusPermissionForAllocation(req.body.status);
    const authority = await assertAcademicAuthority(req, required, { role: 'hod' });
    const { status, remark, startDate, endDate } = req.body;
    if (!['Approved', 'Rejected', 'Replaced', 'Returned', 'Revoked'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    if (['Rejected', 'Revoked'].includes(status) && !String(remark || '').trim()) {
      return res.status(400).json({ message: 'A reason is required to reject or revoke an allocation' });
    }
    const allocation = await TeachingAllocation.findById(req.params.id);
    if (!allocation) return res.status(404).json({ message: 'Allocation not found' });
    if (!sameCollege(req, allocation.collegeId)) return res.status(404).json({ message: 'Allocation not found' });
    assertDept(allocation.courseId, req.user.departmentId, 'Allocation');
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);

    if (['Approved', 'Rejected', 'Returned'].includes(status)
        && isSameEmployee(req, allocation.facultyId, allocation.createdByEmployeeId)) {
      const routed = await routeToAlternativeReviewer({
        req, change: { _id: allocation._id, courseId: allocation.courseId },
        reason: 'Self-approval blocked on own allocation decision'
      });
      return res.status(403).json({
        message: 'You cannot decide your own teaching allocation',
        code: 'SELF_APPROVAL_BLOCKED', routedTo: routed?.hodId || ''
      });
    }

    if (status === 'Approved') {
      if (allocation.status === 'Approved') {
        allocation.endDate = new Date();
      }
      await TeachingAllocation.updateMany(
        {
          _id: { $ne: allocation._id },
          courseId: allocation.courseId,
          collegeId: collegeIdQuery(college),
          facultyId: allocation.facultyId,
          subjectId: allocation.subjectId,
          section: allocation.section || '',
          status: 'Approved'
        },
        { $set: { status: 'Replaced' } }
      );
      await syncFacultySubject(allocation);
    }
    if (['Replaced', 'Returned', 'Rejected', 'Revoked'].includes(status) && !allocation.endDate) {
      allocation.endDate = new Date();
    }
    const wasApproved = allocation.status === 'Approved';
    const previousStatus = allocation.status;
    allocation.status = status;
    allocation.remark = remark || '';
    if (status === 'Rejected') {
      allocation.rejectedBy = req.user.identifier;
      allocation.rejectedAt = new Date();
      allocation.rejectionReason = String(remark || '').trim();
    }
    if (['Replaced', 'Returned', 'Revoked'].includes(status)) {
      allocation.revokedBy = req.user.identifier;
      allocation.revokedAt = new Date();
      allocation.revocationReason = String(remark || '').trim();
    }
    allocation.approvedBy = req.user.identifier;
    allocation.approvedByEmployeeId = authority.employeeId || null;
    allocation.actingAssignmentId = authority.actingAssignmentId || '';
    allocation.actingAssignmentRef = authority.actingAssignmentRef || '';
    allocation.approvedAt = new Date();
    if (startDate) allocation.startDate = new Date(startDate);
    if (endDate) allocation.endDate = new Date(endDate);
    await allocation.save();
    await recordAuthority(req, {
      action: `allocation.${status.toLowerCase()}`, entityType: 'TeachingAllocation',
      entityId: String(allocation._id),
      decisionBy: req.user.identifier, fromStatus: previousStatus, toStatus: status,
      comment: remark || `${allocation.subjectId} · ${allocation.semesterId} · ${allocation.facultyId}`
    });
    // A withdrawn allocation must disappear from the faculty and student views.
    if (wasApproved && status !== 'Approved') {
      const stillTeaching = await TeachingAllocation.exists({
        facultyId: allocation.facultyId, subjectId: allocation.subjectId, status: 'Approved',
        collegeId: collegeIdQuery(college)
      });
      if (!stillTeaching) await FacultySubject.deleteOne({ facultyId: allocation.facultyId, subjectId: allocation.subjectId });
    }
    emitSync(status === 'Approved' ? 'allocation.approved' : 'allocation.revoked', {
      users: [allocation.facultyId], roles: ['hod', 'dean']
    }, { resourceId: allocation._id, version: Date.now() });
    await notifyAllocation(allocation, `Teaching allocation ${status.toLowerCase()}`,
      `${allocation.subjectId} · ${allocation.semesterId} · ${remark || status}`);
    res.json(allocation);
  } catch (error) {
    sendError(res, error, 'Could not review allocation');
  }
}

export async function removeAllocation(req, res) {
  try {
    const authority = await assertAcademicAuthority(req, P.ALLOCATION_REVOKE, { role: 'hod' });
    const existing = await TeachingAllocation.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Allocation not found' });
    if (!sameCollege(req, existing.collegeId)) return res.status(404).json({ message: 'Allocation not found' });
    assertDept(existing.courseId, req.user.departmentId, 'Allocation');
    if (isSameEmployee(req, existing.facultyId, existing.createdByEmployeeId)) {
      return res.status(403).json({
        message: 'You cannot revoke your own teaching allocation',
        code: 'SELF_APPROVAL_BLOCKED'
      });
    }
    const college = collegeIdQuery(req.collegeId ?? req.user?.collegeId);
    // Revocation is a status transition, not a deletion: historical records
    // (attendance, marks, submissions) keep their allocation reference.
    const doc = await TeachingAllocation.findOneAndUpdate(
      { _id: existing._id, collegeId: college },
      { $set: {
        status: 'Revoked', endDate: new Date(), revokedBy: req.user.identifier,
        revokedAt: new Date(), revocationReason: String(req.body?.reason || '').trim()
      } },
      { new: true }
    );
    if (!doc) return res.status(404).json({ message: 'Allocation not found' });
    const stillTeaching = await TeachingAllocation.exists({
      facultyId: doc.facultyId, subjectId: doc.subjectId, status: 'Approved',
      collegeId: collegeIdQuery(college)
    });
    if (!stillTeaching) {
      await FacultySubject.deleteOne({ facultyId: doc.facultyId, subjectId: doc.subjectId });
    }
    await recordAuthority(req, {
      action: 'allocation.revoked', entityType: 'TeachingAllocation', entityId: String(doc._id),
      decisionBy: req.user.identifier, fromStatus: existing.status, toStatus: 'Revoked',
      comment: req.body?.reason || `${doc.subjectId} · ${doc.semesterId} · ${doc.facultyId}`
    });
    emitSync('allocation.revoked', {
      users: [doc.facultyId], roles: ['hod', 'dean']
    }, { resourceId: doc._id, version: Date.now() });
    await notifyAllocation(doc, 'Teaching allocation revoked',
      `${doc.subjectId} · ${doc.semesterId} · ${req.body?.reason || 'No reason recorded'}`);
    res.json({ message: 'Allocation revoked', allocation: doc });
  } catch (error) {
    sendError(res, error, 'Could not revoke allocation');
  }
}

// Faculty view: the trusted "My Teaching Allocations" read model. Only
// approved allocations grant authority; other states are returned separately
// as requests so the portal can show status without widening access.
export async function facultyAllocations(req, res) {
  try {
    const college = collegeIdQuery(req.collegeId ?? req.user?.collegeId);
    const facultyId = req.user.identifier;
    const now = new Date();
    const [allRows, slots] = await Promise.all([
      TeachingAllocation.find({ facultyId, collegeId: college }).lean(),
      Timetable.find({
        facultyId, status: 'Approved', publishedAt: { $ne: null }, collegeId: college
      }).lean()
    ]);
    const approved = dedupeAllocations(allRows.filter((a) => a.status === 'Approved'));
    const effective = approved.filter((a) => (!a.startDate || new Date(a.startDate) <= now)
      && (!a.endDate || new Date(a.endDate) >= now));
    const subjectIds = [...new Set(approved.map((a) => a.subjectId))];
    const [subjects, courses] = await Promise.all([
      Subject.find({ subjectId: { $in: subjectIds } })
        .select('subjectId name credits type programmeApprovalId batchId -_id').lean(),
      Course.find({ courseId: { $in: [...new Set(approved.map((a) => a.courseId))] } })
        .select('courseId name -_id').lean()
    ]);
    const subjectMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    const courseMap = Object.fromEntries(courses.map((c) => [c.courseId, c.name]));
    const dayIndex = new Date().getDay();
    const dayName = DAY_KEYS[dayIndex];
    const allRollnos = new Set();

    const allocations = await Promise.all(approved.map(async (a) => {
      const subject = subjectMap[a.subjectId] || {};
      const rosterQuery = {
        collegeId: college, semesterId: a.semesterId,
        enrolmentStatus: { $in: ['Active', 'Provisional'] },
        $or: [{ enrolledOn: null }, { enrolledOn: { $exists: false } }, { enrolledOn: { $lte: now } }]
      };
      if (a.courseId) rosterQuery.courseId = a.courseId;
      if (a.section) rosterQuery.section = a.section;
      if (a.labGroup) rosterQuery.labGroup = a.labGroup;
      if (subject.type === 'Elective') {
        const registered = await ElectiveRegistration.distinct('rollno', { subjectId: a.subjectId, status: 'Approved' });
        rosterQuery.rollno = { $in: registered };
      }
      const students = await Student.find(rosterQuery).select('rollno -_id').lean();
      students.forEach((s) => allRollnos.add(s.rollno));
      const published = await Timetable.exists({
        $or: [{ teachingAllocationId: a._id }, { subjectId: a.subjectId, facultyId }],
        status: 'Approved', publishedAt: { $ne: null }, collegeId: college
      });
      return {
        ...a,
        subjectCode: subject.subjectId || a.subjectId,
        credits: subject.credits ?? null,
        departmentName: courseMap[a.courseId] || a.courseId || '',
        teachingType: a.teachingComponent || 'Theory',
        academicSession: a.academicSession || a.batch || '',
        eligibleStudents: students.length,
        timetablePublished: Boolean(published),
        effectiveNow: (!a.startDate || new Date(a.startDate) <= now) && (!a.endDate || new Date(a.endDate) >= now)
      };
    }));

    const workload = workloadSummary(approved);
    res.json({
      allocations,
      requests: dedupeAllocations(allRows.filter((a) => a.status !== 'Approved')),
      slots,
      summary: {
        totalAssignedSubjects: workload.subjects,
        totalAssignedSections: workload.sections,
        totalEligibleStudents: allRollnos.size,
        weeklyAllocatedTeachingHours: workload.weeklyHours,
        lectureHours: workload.lectureHours,
        practicalHours: workload.practicalHours,
        tutorialHours: workload.tutorialHours,
        activeAllocations: effective.length,
        todayClasses: slots.filter((s) => s.day === dayName).length,
        upcomingClasses: slots.filter((s) => DAY_KEYS.indexOf(s.day) >= dayIndex).length,
        timetablePublished: slots.length > 0
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load your subjects');
  }
}

/* ---------------- Timetable & labs (review + clash detection) ---------------- */

export async function hodTimetable(req, res) {
  try {
    const ctx = await deptContext(req);
    const [slots, allocations] = await Promise.all([
      Timetable.find({
        courseId: ctx.departmentId,
        semesterId: { $in: ctx.semesterIds },
        collegeId: ctx.collegeId
      }).lean(),
      TeachingAllocation.find({ courseId: ctx.departmentId, status: 'Approved', collegeId: ctx.collegeId }).lean()
    ]);
    const facultyBySubject = {};
    allocations.forEach((a) => {
      (facultyBySubject[a.subjectId] ||= []).push(a.facultyId);
    });

    const enriched = slots.map((slot) => ({
      ...slot,
      subjectName: ctx.subjectMap[slot.subjectId]?.name || slot.subjectId || '—',
      facultyName: (facultyBySubject[slot.subjectId] || [])
        .map((id) => ctx.facultyMap[id] || id)
        .join(', ') || 'Not allotted'
    }));

    // Clashes: same day+time+room, or same day+time+section with different subjects.
    const clashes = [];
    const roomMap = {};
    const sectionMap = {};
    enriched.forEach((slot) => {
      const roomKey = `${slot.day}|${slot.time}|${String(slot.roomno || '').toUpperCase()}`;
      if (slot.roomno) {
        (roomMap[roomKey] ||= []).push(slot);
      }
      const secKey = `${slot.day}|${slot.time}|${slot.semesterId}|${String(slot.section || '').toUpperCase()}`;
      (sectionMap[secKey] ||= []).push(slot);
    });
    Object.values(roomMap).forEach((group) => {
      if (group.length > 1 && new Set(group.map((s) => s.subjectId)).size > 1) {
        clashes.push({ kind: 'Room clash', detail: `${group[0].day} ${group[0].time} · Room ${group[0].roomno}`, slots: group.map((s) => s._id) });
      }
    });
    Object.values(sectionMap).forEach((group) => {
      if (group.length > 1 && new Set(group.map((s) => s.subjectId)).size > 1) {
        clashes.push({ kind: 'Section clash', detail: `${group[0].day} ${group[0].time} · ${group[0].semesterId} ${group[0].section || ''}`, slots: group.map((s) => s._id) });
      }
    });

    const order = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
    enriched.sort((a, b) => order.indexOf(a.day) - order.indexOf(b.day) || a.time.localeCompare(b.time));

    res.json({
      slots: enriched,
      clashes,
      stats: {
        total: enriched.length,
        labs: enriched.filter((s) => s.classType === 'Lab').length,
        pending: enriched.filter((s) => s.status === 'Pending').length,
        approved: enriched.filter((s) => s.status === 'Approved').length,
        published: enriched.filter((s) => s.status === 'Approved' && s.publishedAt).length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load department timetable');
  }
}

export async function reviewTimetableSlot(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Pending', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    const required = status === 'Approved' ? P.TIMETABLE_APPROVE
      : status === 'Rejected' ? P.TIMETABLE_REJECT : P.TIMETABLE_RETURN;
    const authority = await assertAcademicAuthority(req, required, { role: 'hod' });
    const existing = await Timetable.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Timetable slot not found' });
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    // Cross-college ids are hidden as not found.
    if (!sameCollege(req, existing.collegeId)) {
      return res.status(404).json({ message: 'Timetable slot not found' });
    }
    assertDept(existing.courseId, req.user.departmentId, 'Timetable slot');
    if (existing.status === 'Approved' && existing.publishedAt) {
      return res.status(409).json({ message: 'Published timetable slots are locked; create a revision draft instead' });
    }
    if (existing.status === 'Rejected' && status === 'Approved') {
      return res.status(409).json({ message: 'Rejected timetable slots must be corrected and resubmitted before approval' });
    }
    const note = String(remark || '').trim();
    if (status === 'Rejected' && !note) {
      return res.status(400).json({ message: 'A rejection reason is required' });
    }
    if (status === 'Approved') {
      const check = await validateSchedule(existing, { collegeId: college, excludeId: existing._id, stage: 'publish' });
      if (!check.ok) {
        await recordAuthority(req, {
          action: 'timetable-conflict-detected', entityType: 'Timetable', entityId: String(existing._id),
          decisionBy: req.user.identifier, fromStatus: existing.status, toStatus: existing.status,
          comment: `Approval blocked: ${check.conflicts.map((c) => c.type).join(', ')}`,
          departmentId: req.user.departmentId || ''
        });
        return res.status(409).json({ ...conflictResponse(check, 'Cannot approve: timetable conflict detected') });
      }
    }
    const now = new Date();
    const doc = await Timetable.findOneAndUpdate(
      { _id: existing._id, collegeId: collegeIdQuery(college) },
      {
        $set: {
          status,
          remark: note,
          approvedBy: status === 'Approved' ? req.user.identifier : '',
          approvedByEmployeeId: status === 'Approved' ? (authority.employeeId || null) : null,
          approvedAt: status === 'Approved' ? now : null,
          actingAssignmentRef: authority.actingAssignmentRef || '',
          // Review never publishes; only publishTimetableSlot sets publication data.
          publishedBy: '',
          publishedAt: null
        }
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Timetable slot not found' });
    await recordAuthority(req, {
      action: status === 'Approved'
        ? 'timetable-approved'
        : status === 'Rejected' ? 'timetable-rejected' : 'timetable-returned',
      entityType: 'Timetable',
      entityId: String(doc._id),
      decisionBy: req.user.identifier,
      fromStatus: existing.status,
      toStatus: status,
      comment: note || (status === 'Approved' ? 'Timetable slot approved; awaiting publication' : 'Timetable slot returned for correction'),
      departmentId: req.user.departmentId || ''
    });
    emitSync('timetable.updated', {
      departments: [doc.courseId || req.user.departmentId], roles: ['faculty', 'student', 'hod']
    }, { resourceId: doc._id, version: Date.now() });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review timetable slot');
  }
}

// Publish only after the shared conflict validator passes. Publication is
// serialized per college/weekday by a database-backed guard so two concurrent
// requests cannot both pass a read-before-save check.
export async function publishTimetableSlot(req, res) {
  try {
    await assertAcademicAuthority(req, P.TIMETABLE_PUBLISH, { role: 'hod' });
    const slot = await Timetable.findById(req.params.id);
    if (!slot) return res.status(404).json({ message: 'Timetable slot not found' });
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    if (!sameCollege(req, slot.collegeId)) {
      return res.status(404).json({ message: 'Timetable slot not found' });
    }
    assertDept(slot.courseId, req.user.departmentId, 'Timetable slot');

    if (slot.status === 'Rejected') {
      return res.status(400).json({ message: 'Rejected timetable slots cannot be published; correct and resubmit first' });
    }
    if (slot.status === 'Approved' && slot.publishedAt) {
      // Idempotent repeated publication — never creates a duplicate live record.
      if (!slot.publishedBy) {
        slot.publishedBy = req.user.identifier;
        await slot.save();
      }
      return res.json({ ...slot.toObject(), message: 'Timetable already published' });
    }
    if (!['Pending', 'Approved'].includes(slot.status)) {
      return res.status(400).json({ message: 'Only Pending or Approved timetable slots may be published' });
    }

    const guard = await withScheduleGuard({
      collegeId: college, day: slot.day, owner: `${req.user.identifier}:${Date.now()}:${Math.random()}`
    }, async () => {
      // Revalidate authority inside the publication guard so expiry or
      // revocation during an open approval modal cannot publish the slot.
      let liveAuthority;
      try {
        liveAuthority = await assertAcademicAuthority(req, P.TIMETABLE_PUBLISH, { role: 'hod' });
      } catch (error) {
        return { authorityError: error };
      }
      const check = await validateSchedule(slot, {
        collegeId: college, excludeId: slot._id, stage: 'publish'
      });
      if (!check.ok) {
        await recordAuthority(req, {
          action: 'timetable-publication-blocked', entityType: 'Timetable', entityId: String(slot._id),
          decisionBy: req.user.identifier, fromStatus: slot.status, toStatus: slot.status,
          comment: `Publication blocked: ${check.conflicts.map((c) => c.type).join(', ')}`,
          departmentId: req.user.departmentId || ''
        });
        return { error: conflictResponse(check, 'Cannot publish: overlapping slot with another published class') };
      }
      const now = new Date();
      const previousStatus = slot.status;
      const approvedNow = previousStatus !== 'Approved' || !slot.approvedBy || !slot.approvedAt;
      if (previousStatus !== 'Approved' || !slot.approvedBy) slot.approvedBy = req.user.identifier;
      if (previousStatus !== 'Approved' || !slot.approvedAt) slot.approvedAt = now;
      slot.status = 'Approved';
      slot.publishedBy = req.user.identifier;
      slot.publishedAt = now;
      if (liveAuthority?.actingAssignmentId) slot.actingAssignmentRef = liveAuthority.actingAssignmentRef;
      await slot.save();
      return { previousStatus, approvedNow, now };
    });

    if (!guard.acquired) {
      return res.status(409).json({
        success: false, message: 'Another publication is in progress for this day; try again',
        conflicts: [{ type: 'CONCURRENT_PUBLICATION', severity: 'BLOCKING', field: 'day',
          message: 'A concurrent publication owns this schedule day.' }]
      });
    }
    if (guard.result?.authorityError) {
      return res.status(guard.result.authorityError.status || 403).json({
        message: guard.result.authorityError.message,
        code: guard.result.authorityError.code || 'AUTHORITY_EXPIRED'
      });
    }
    if (guard.result?.error) return res.status(409).json(guard.result.error);

    const { previousStatus, approvedNow } = guard.result;
    if (approvedNow) {
      await recordAuthority(req, {
        action: 'timetable-approved', entityType: 'Timetable', entityId: String(slot._id),
        decisionBy: req.user.identifier, fromStatus: previousStatus, toStatus: 'Approved',
        comment: 'Approved by HOD as part of publication', departmentId: req.user.departmentId || ''
      });
    }
    await recordAuthority(req, {
      action: 'timetable-published', entityType: 'Timetable', entityId: String(slot._id),
      decisionBy: req.user.identifier, fromStatus: previousStatus, toStatus: 'Approved',
      comment: `Timetable slot published by ${req.user.identifier} (approved by ${slot.approvedBy})`,
      departmentId: req.user.departmentId || ''
    });
    emitSync('timetable.published', {
      departments: [slot.courseId || req.user.departmentId], roles: ['faculty', 'student', 'hod']
    }, { resourceId: slot._id, version: Date.now() });
    res.json({ ...slot.toObject(), message: 'Timetable published' });
  } catch (error) {
    sendError(res, error, 'Could not publish timetable slot');
  }
}

/* ---------------- Attendance registers, reminders and corrections ---------------- */

export async function attendanceRegisters(req, res) {
  try {
    const ctx = await deptContext(req);
    const date = dateParam(req.query.date);
    const allocations = await TeachingAllocation.find({
      courseId: ctx.departmentId,
      status: 'Approved',
      collegeId: ctx.collegeId
    }).lean();

    const rows = await Promise.all(allocations.map(async (a) => {
      const studentQuery = { semesterId: a.semesterId, collegeId: ctx.collegeId };
      if (a.section) studentQuery.section = a.section;
      const [students, marked] = await Promise.all([
        Student.countDocuments(studentQuery),
        Attendance.countDocuments({
          subjectId: a.subjectId,
          attendanceDate: { $gte: date, $lt: new Date(date.getTime() + 86400000) }
        })
      ]);
      const allocation = decorateAllocation(a, ctx);
      return {
        ...allocation,
        students,
        marked,
        status: students === 0 ? 'No students' : marked >= students ? 'Submitted' : 'Pending'
      };
    }));

    const reminders = await AttendanceReminder.find({ date, sentBy: req.user.identifier })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();
    res.json({ date: date.toISOString().slice(0, 10), rows, reminders });
  } catch (error) {
    sendError(res, error, 'Could not load attendance registers');
  }
}

export async function listAttendanceSessions(req, res) {
  try {
    const ctx = await deptContext(req);
    const date = dateParam(req.query.date);
    const sessions = await AttendanceSession.find({
      subjectId: { $in: ctx.subjectIds },
      attendanceDate: { $gte: date, $lt: new Date(date.getTime() + 86400000) }
    }).lean();
    res.json(sessions);
  } catch (error) {
    sendError(res, error, 'Could not fetch attendance sessions');
  }
}

export async function scheduleAttendance(req, res) {
  try {
    const ctx = await deptContext(req);
    const { subjectId, semesterId, section, batch, facultyId, date } = req.body;
    if (!subjectId || !date) return res.status(400).json({ message: 'subjectId and date are required' });
    if (!ctx.subjectIds.includes(subjectId)) return res.status(403).json({ message: 'Subject is outside your department' });
    const doc = await AttendanceSession.findOneAndUpdate(
      { subjectId, attendanceDate: dateParam(date), section: section || '' },
      {
        $set: {
          subjectId, semesterId: semesterId || '', section: section || '', batch: batch || '',
          facultyId: facultyId || '', attendanceDate: dateParam(date), status: 'Scheduled',
          scheduledBy: req.user.identifier, remark: ''
        }
      },
      { upsert: true, new: true, runValidators: true }
    ).lean();
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not schedule session');
  }
}

export async function cancelAttendanceSession(req, res) {
  try {
    const ctx = await deptContext(req);
    const session = await AttendanceSession.findById(req.params.id);
    if (!session) return res.status(404).json({ message: 'Session not found' });
    if (!ctx.subjectIds.includes(session.subjectId)) {
      return res.status(403).json({ message: 'Session is outside your department' });
    }
    session.status = 'Cancelled';
    session.cancelledBy = req.user.identifier;
    session.remark = req.body.remark || 'Cancelled by HOD';
    await session.save();
    res.json(session);
  } catch (error) {
    sendError(res, error, 'Could not cancel session');
  }
}

export async function remindAttendance(req, res) {
  try {
    const ctx = await deptContext(req);
    const { allocationId, date, message } = req.body;
    const allocation = await TeachingAllocation.findById(allocationId);
    if (!allocation || allocation.courseId !== ctx.departmentId || !sameCollege(req, allocation.collegeId)) {
      return res.status(404).json({ message: 'Allocation not found in your department' });
    }
    const doc = await AttendanceReminder.create({
      facultyId: allocation.facultyId,
      facultyName: ctx.facultyMap[allocation.facultyId] || allocation.facultyId,
      subjectId: allocation.subjectId,
      semesterId: allocation.semesterId,
      section: allocation.section || '',
      date: dateParam(date),
      message: message || 'Please submit the attendance register for this class.',
      sentBy: req.user.identifier
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not send reminder');
  }
}

export async function listCorrections(req, res) {
  try {
    const ctx = await deptContext(req);
    const query = {};
    if (req.query.status) query.status = req.query.status;
    const facultyIds = new Set(ctx.faculty.map((f) => f.facultyId));
    // Student requests reach the HOD only after the faculty has verified them.
    query.stage = { $ne: 'Faculty' };
    query.collegeId = ctx.collegeId;
    const rows = (await AttendanceCorrection.find(query).sort({ createdAt: -1 }).lean())
      .filter((c) => facultyIds.has(c.facultyId) || ctx.subjectIds.includes(c.subjectId));
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch corrections');
  }
}

export async function reviewCorrection(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    const doc = await AttendanceCorrection.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Correction request not found' });
    const ctx = await deptContext(req);
    if (!ctx.subjectIds.includes(doc.subjectId) && !ctx.faculty.some((f) => f.facultyId === doc.facultyId)) {
      return res.status(403).json({ message: 'Correction is outside your department' });
    }
    if (doc.status !== 'Pending') {
      return res.status(400).json({ message: 'This request is already reviewed' });
    }
    if (doc.stage === 'Faculty') {
      return res.status(409).json({ message: 'The faculty has not verified this request yet' });
    }
    if (status === 'Rejected' && String(remark || '').trim().length < 3) {
      return res.status(400).json({ message: 'Give a reason for rejecting' });
    }
    doc.history = doc.history || [];
    doc.history.push({
      action: 'Submitted',
      reason: doc.reason,
      user: doc.facultyId,
      remark: '',
      at: doc.createdAt
    });
    if (status === 'Approved') {
      await Attendance.findOneAndUpdate(
        doc.attendanceId
          ? { _id: doc.attendanceId, rollno: doc.rollno }
          : { rollno: doc.rollno, subjectId: doc.subjectId, attendanceDate: doc.attendanceDate },
        { $set: { status: doc.newStatus } },
        { sort: { createdAt: -1 } }
      );
    }
    doc.stage = 'Closed';
    doc.status = status;
    doc.remark = remark || '';
    doc.reviewedBy = req.user.identifier;
    doc.reviewedAt = new Date();
    doc.history.push({
      action: status,
      reason: doc.reason,
      user: req.user.identifier,
      remark: remark || '',
      at: new Date()
    });
    await doc.save();
    if (doc.raisedBy === 'student') {
      await Notification.create({
        title: 'Attendance correction update',
        message: `Your correction for ${doc.subjectId} on ${new Date(doc.attendanceDate).toISOString().slice(0, 10)} was ${status.toLowerCase()} by the HOD.${remark ? ` ${remark}` : ''}`,
        audience: 'student',
        recipient: doc.rollno,
        collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
        createdBy: req.user.identifier
      });
    }
    emitSync('attendance.corrected', {
      users: [doc.rollno], roles: ['faculty', 'hod']
    }, { resourceId: doc._id, version: Date.now() });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review correction');
  }
}

// Faculty raises a correction request with a reason — HOD decision is recorded.
export async function requestCorrection(req, res) {
  try {
    const { rollno, subjectId, attendanceDate, oldStatus, newStatus, reason, semesterId, section } = req.body;
    if (!rollno || !subjectId || !attendanceDate || !oldStatus || !newStatus || !reason) {
      return res.status(400).json({ message: 'All correction fields are required' });
    }
    const faculty = await Faculty.findOne({ facultyId: req.user.identifier }).select('name -_id').lean();
    const doc = await AttendanceCorrection.create({
      facultyId: req.user.identifier,
      facultyName: faculty?.name || req.user.name,
      rollno,
      subjectId,
      semesterId: semesterId || '',
      section: section || '',
      attendanceDate: new Date(attendanceDate),
      oldStatus,
      newStatus,
      reason
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit correction request');
  }
}

export async function myCorrections(req, res) {
  try {
    res.json(await AttendanceCorrection.find({
      facultyId: req.user.identifier,
      collegeId: collegeIdQuery(resolveCollegeId(req.collegeId ?? req.user?.collegeId))
    }).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch your correction requests');
  }
}

/* ---------------- Internal exams & marks ---------------- */

export async function marksOverview(req, res) {
  try {
    const ctx = await deptContext(req);
    const sheets = await MarkSheet.find({ subjectId: { $in: ctx.subjectIds } }).lean();
    const reviews = await MarkSheetReview.find({ subjectId: { $in: ctx.subjectIds } })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    const submittedIds = new Set(sheets.filter((s) => s.status === 'Submitted').map((s) => s.subjectId));
    const schemes = await ResultScheme.find({ semesterId: { $in: ctx.semesterIds } }).lean();
    const schemeMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s]));

    const rows = ctx.subjects.map((subject) => {
      const sheet = sheets.find((s) => s.subjectId === subject.subjectId);
      const scheme = schemeMap[subject.semesterId] || defaultScheme(subject.semesterId);
      let blank = 0;
      let zero = 0;
      const evaluated = (sheet?.entries || []).map((entry) => {
        const max = scheme.components.reduce((n, c) => n + c.max, 0);
        const parts = scheme.components.map((c) => {
          const raw = entry?.scores?.get ? entry.scores.get(c.key) : entry?.scores?.[c.key];
          if (raw === null || raw === undefined) blank++;
          else if (Number(raw) === 0) zero++;
          return { key: c.key, score: raw ?? null };
        });
        const total = parts.reduce((n, p) => n + (Number(p.score) || 0), 0);
        return { total, percentage: max ? Math.round((total / max) * 1000) / 10 : 0 };
      });
      const absent = (sheet?.entries || []).filter((e) => e.absent).length;
      const latestReview = reviews.find((r) => r.subjectId === subject.subjectId);
      return {
        subjectId: subject.subjectId,
        subjectName: subject.name,
        semesterId: subject.semesterId,
        section: subject.section || '',
        status: sheet?.status || 'Not started',
        entered: sheet?.entries?.length || 0,
        blank,
        zero,
        absent,
        average: evaluated.length
          ? Math.round((evaluated.reduce((n, e) => n + e.percentage, 0) / evaluated.length) * 10) / 10
          : 0,
        submittedAt: sheet?.submittedAt,
        lastReview: latestReview || null,
        internalPublished: Boolean(scheme.internalPublished)
      };
    }).sort((a, b) => String(a.semesterId).localeCompare(String(b.semesterId), undefined, { numeric: true }) || a.subjectId.localeCompare(b.subjectId));

    res.json({
      rows,
      reviews,
      stats: {
        submitted: rows.filter((r) => r.status === 'Submitted').length,
        missing: rows.filter((r) => r.status === 'Not started').length,
        returned: rows.filter((r) => r.lastReview?.action === 'Returned').length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load marks overview');
  }
}

export async function verifyMarksheet(req, res) {
  try {
    const { subjectId, semesterId, action, comment, allocationId, section, labGroup, batch } = req.body;
    if (!subjectId || !semesterId || !['Verified', 'Returned'].includes(action)) {
      return res.status(400).json({ message: 'subjectId, semesterId and action are required' });
    }
    const ctx = await deptContext(req);
    if (!ctx.subjectIds.includes(subjectId)) {
      return res.status(403).json({ message: 'Mark sheet is outside your department' });
    }
    await assertAcademicCollege(req, 'subject', subjectId, 'Subject');
    const query = { subjectId };
    if (allocationId) query.allocationId = String(allocationId);
    else {
      if (section) query.section = String(section);
      if (labGroup) query.labGroup = String(labGroup);
      if (batch) query.batch = String(batch);
    }
    const sheet = await MarkSheet.findOne(query) || await MarkSheet.findOne({ subjectId });
    if (!sheet) return res.status(404).json({ message: 'Mark sheet not found' });
    if (action === 'Returned') {
      sheet.status = 'Draft';
      sheet.submittedAt = null;
      await sheet.save();
    }
    const review = await MarkSheetReview.create({
      subjectId,
      semesterId,
      facultyId: sheet.facultyId || sheet.updatedBy || '',
      allocationId: sheet.allocationId || '',
      section: sheet.section || '',
      labGroup: sheet.labGroup || '',
      batch: sheet.batch || '',
      action,
      comment: comment || '',
      reviewedBy: req.user.identifier,
      snapshot: {
        status: sheet.status,
        entries: (sheet.entries || []).map((e) => ({
          rollno: e.rollno,
          scores: e.scores ? Object.fromEntries(e.scores) : {},
          absent: Boolean(e.absent)
        })),
        at: new Date()
      }
    });
    res.status(201).json({ ...review.toObject(), sheetStatus: sheet.status });
  } catch (error) {
    sendError(res, error, 'Could not review mark sheet');
  }
}

export async function publishInternalResults(req, res) {
  try {
    const { semesterId, publish } = req.body;
    if (!semesterId) return res.status(400).json({ message: 'semesterId is required' });
    const ctx = await deptContext(req);
    if (!ctx.semesterIds.includes(semesterId)) {
      return res.status(403).json({ message: 'Semester is outside your department' });
    }
    await assertAcademicCollege(req, 'semester', semesterId, 'Semester');
    const value = publish !== false;
    if (value) {
      const dept = await Course.findOne({ courseId: req.user.departmentId }).select('schoolId -_id').lean();
      const policy = dept?.schoolId
        ? await DeanPermission.findOne({ schoolId: dept.schoolId }).select('resultApprovalRequired -_id').lean()
        : null;
      if (!policy || policy.resultApprovalRequired !== false) {
        const existing = await ResultApproval.findOne({
          schoolId: dept?.schoolId || '',
          departmentId: req.user.departmentId,
          semesterId,
          status: 'Pending'
        });
        if (!existing) {
          await ResultApproval.create({
            schoolId: dept?.schoolId || '',
            departmentId: req.user.departmentId,
            semesterId,
            submittedBy: req.user.identifier,
            reason: 'HOD verified — awaiting Dean approval'
          });
        }
        return res.json({ message: 'Sent to Dean for approval', status: 'Pending' });
      }
    }
    const doc = await ResultScheme.findOneAndUpdate(
      { semesterId },
      {
        $set: {
          internalPublished: value,
          internalPublishedAt: value ? new Date() : null
        }
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();

    if (value) {
      const sheets = await MarkSheet.find({ semesterId, status: 'Submitted' }).lean();
      const scheme = doc.components || defaultScheme(semesterId).components;
      const max = scheme.reduce((n, c) => n + c.max, 0);
      const students = await Student.find({ semesterId, collegeId: collegeIdQuery(resolveCollegeId(ctx.rawCollegeId)) })
        .select('rollno name -_id').lean();
      const nameMap = Object.fromEntries(students.map((s) => [s.rollno, s.name]));
      const rows = [];
      sheets.forEach((sheet) => {
        (sheet.entries || []).forEach((entry) => {
          const scores = entry.scores ? Object.fromEntries(entry.scores) : {};
          const marks = Object.values(scores).reduce((n, v) => n + (Number(v) || 0), 0);
          const percentage = max ? Math.round((marks / max) * 1000) / 10 : 0;
          rows.push({
            rollno: entry.rollno,
            name: nameMap[entry.rollno] || entry.rollno,
            subjectId: sheet.subjectId,
            subjectName: ctx.subjectMap[sheet.subjectId]?.name || sheet.subjectId,
            marks,
            max,
            percentage,
            grade: percentage >= 90 ? 'O' : percentage >= 80 ? 'A+' : percentage >= 70 ? 'A' : percentage >= 60 ? 'B+' : percentage >= 50 ? 'B' : percentage >= doc.passPercent ? 'P' : 'F',
            passed: percentage >= doc.passPercent && !entry.absent,
            absent: Boolean(entry.absent)
          });
        });
      });
      const prev = await ResultPublication.findOne({ semesterId }).lean();
      const saved = await storePublication({
            semesterId,
            version: (prev?.version || 0) + 1,
            scope: 'internal',
            publishedBy: req.user.identifier,
            publishedAt: new Date(),
            rows,
            schemeSnapshot: { components: scheme, passPercent: doc.passPercent }
      }, prev);
      // X2: students are told about their internal result.
      await notifyResultChanges(prev, saved, { createdBy: req.user.identifier, collegeId: req.collegeId || req.user?.collegeId || 'MAIN' });
    }
    if (!value) await ResultPublication.updateOne({ semesterId, scope: 'internal' }, { $set: { published: false } });

    res.json({ ...doc, message: value ? 'Internal results published' : 'Internal results unpublished' });
  } catch (error) {
    sendError(res, error, 'Could not publish internal results');
  }
}

/* ---------------- Notices and requests ---------------- */

export async function listHodNotices(req, res) {
  try {
    const rows = await Announcement.find({
      collegeId: collegeIdQuery(collegeOf(req)),
      published: { $ne: false },
      $and: [
        { $or: [{ audienceScope: 'all' }, { schoolId: req.user.schoolId, departmentId: req.user.departmentId }] },
        { $or: [{ publishDate: { $exists: false } }, { publishDate: null }, { publishDate: { $lte: new Date() } }] },
        { $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: new Date() } }] }
      ]
    }).sort({ date: -1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch notices');
  }
}

export async function createHodNotice(req, res) {
  try {
    const { title, content, scope = 'department', batch = '', section = '', date, expiresAt } = req.body;
    if (!content) return res.status(400).json({ message: 'Content is required' });
    if (!['department', 'batch', 'section'].includes(scope)) return res.status(400).json({ message: 'Invalid notice audience' });
    if (scope === 'batch' && !batch) return res.status(400).json({ message: 'Select a semester for a batch notice' });
    if (scope === 'section' && (!batch || !section)) return res.status(400).json({ message: 'Select a semester and section' });
    const semester = batch ? await Semester.findOne({ semesterId: batch, courseId: req.user.departmentId }).lean() : null;
    if (batch && !semester) return res.status(400).json({ message: 'Selected semester is outside your department' });
    if (scope === 'section' && semester.section && semester.section !== section) {
      return res.status(400).json({ message: 'Selected section does not belong to the semester' });
    }
    const publishDate = date ? new Date(date) : new Date();
    const expiry = expiresAt ? new Date(expiresAt) : null;
    if (Number.isNaN(publishDate.getTime()) || (expiry && Number.isNaN(expiry.getTime()))) {
      return res.status(400).json({ message: 'Invalid notice date' });
    }
    if (expiry && expiry <= publishDate) return res.status(400).json({ message: 'Expiry must be after publication' });
    const doc = await Announcement.create({
      collegeId: collegeOf(req),
      title: title || 'Department notice',
      content,
      schoolId: req.user.schoolId || (await Course.findOne({ courseId: req.user.departmentId }).select('schoolId -_id').lean())?.schoolId || '',
      courseId: req.user.departmentId,
      audienceScope: scope,
      departmentId: req.user.departmentId,
      batch,
      section,
      publishDate,
      date: publishDate,
      published: true,
      expiresAt: expiry
    });
    emitSync('notice.published', {
      departments: [doc.departmentId], roles: ['faculty', 'student'], schools: [req.user.schoolId]
    }, { resourceId: doc._id, version: 1 });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not publish notice');
  }
}

export async function facultyWorkload(req, res) {
  try {
    const ctx = await deptContext(req);
    const allocations = await TeachingAllocation.find({
      courseId: ctx.departmentId,
      status: 'Approved',
      collegeId: ctx.collegeId
    }).lean();
    const range = currentWeekRange();
    const settings = await getSettings();
    const computed = await computeWorkload({
      collegeId: ctx.rawCollegeId || 'MAIN',
      departmentIds: [ctx.departmentId],
      facultyIds: ctx.faculty.map((f) => f.facultyId),
      from: range.from,
      to: range.to,
      settings
    });
    const rows = ctx.faculty.map((f) => {
      const mine = allocations.filter((a) => a.facultyId === f.facultyId);
      const w = workloadPublicRow(f.facultyId, f.name, computed.stats[f.facultyId], settings, range);
      return {
        ...w,
        classes: mine.length,
        allocated: mine.length,
        workload: {
          allocated: mine.length,
          scheduled: w.scheduled,
          delivered: w.delivered,
          cancelled: w.cancelled,
          rescheduled: w.rescheduled,
          substitute: w.substitute,
          makeup: w.makeup,
          moved: w.moved,
          blocked: w.blocked,
          deliveryConfirmed: w.deliveryConfirmed,
          unconfirmed: w.unconfirmed,
          scheduledMinutes: w.scheduledMinutes,
          deliveredMinutes: w.deliveredMinutes,
          scheduledHours: w.scheduledHours,
          deliveredHours: w.deliveredHours,
          totalAttributedHours: w.totalAttributedHours,
          expectedHours: w.expectedHours,
          utilisationPercent: w.utilisationPercent,
          fullTimeWeeklyHours: w.fullTimeWeeklyHours
        },
        period: range,
        subjects: mine.map((a) => a.subjectId),
        sections: [...new Set(mine.map((a) => a.section).filter(Boolean))]
      };
    }).sort((a, b) => b.classes - a.classes);
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not compute workload');
  }
}

export async function allocationOptions(req, res) {
  try {
    const ctx = await deptContext(req);
    const semesterId = String(req.query.semesterId || '');
    const section = String(req.query.section || '');
    const labGroup = String(req.query.labGroup || '');
    const candidates = ctx.subjects.filter((s) => !semesterId || s.semesterId === semesterId);
    const assigned = await TeachingAllocation.find({
      courseId: ctx.departmentId,
      status: 'Approved',
      collegeId: ctx.collegeId,
      ...(semesterId ? { semesterId } : {}),
      ...(section ? { section } : {}),
      ...(labGroup ? { labGroup } : {})
    }).lean();
    const assignedIds = new Set(assigned.map((a) => a.subjectId));
    const workloads = await facultyWorkloadData(ctx);
    res.json({
      subjects: candidates.filter((s) => !assignedIds.has(s.subjectId)),
      faculty: workloads,
      batches: [...new Set((await Semester.find({ courseId: ctx.departmentId }).select('session -_id').lean()).map((s) => s.session).filter(Boolean))]
    });
  } catch (error) {
    sendError(res, error, 'Could not load allocation options');
  }
}

async function facultyWorkloadData(ctx) {
  const allocations = await TeachingAllocation.find({
    courseId: ctx.departmentId,
    status: 'Approved',
    collegeId: ctx.collegeId
  }).lean();
  const range = currentWeekRange();
  const settings = await getSettings();
  const computed = await computeWorkload({
    collegeId: ctx.rawCollegeId || 'MAIN',
    departmentIds: [ctx.departmentId],
    facultyIds: ctx.faculty.map((f) => f.facultyId),
    from: range.from,
    to: range.to,
    settings
  });
  return ctx.faculty.map((f) => {
    const mine = allocations.filter((a) => a.facultyId === f.facultyId);
    const w = workloadPublicRow(f.facultyId, f.name, computed.stats[f.facultyId], settings, range);
    return {
      ...w,
      classes: mine.length,
      allocated: mine.length,
      workload: {
        allocated: mine.length,
        scheduled: w.scheduled,
        delivered: w.delivered,
        cancelled: w.cancelled,
        rescheduled: w.rescheduled,
        substitute: w.substitute,
        makeup: w.makeup,
        moved: w.moved,
        blocked: w.blocked,
        deliveryConfirmed: w.deliveryConfirmed,
        unconfirmed: w.unconfirmed,
        scheduledMinutes: w.scheduledMinutes,
        deliveredMinutes: w.deliveredMinutes,
        scheduledHours: w.scheduledHours,
        deliveredHours: w.deliveredHours,
        totalAttributedHours: w.totalAttributedHours,
        expectedHours: w.expectedHours,
        utilisationPercent: w.utilisationPercent,
        fullTimeWeeklyHours: w.fullTimeWeeklyHours
      },
      period: range,
      subjects: mine.map((a) => a.subjectId),
      sections: [...new Set(mine.map((a) => a.section).filter(Boolean))]
    };
  });
}

/**
 * GET /api/hod/timetable/effective?from=YYYY-MM-DD&days=14
 * Department-wide effective sessions (published weekly timetable + approved
 * occurrence changes) from the central resolver, scoped to the HOD department.
 */
export async function hodEffectiveTimetable(req, res) {
  try {
    const ctx = await deptContext(req);
    const from = req.query.from && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
      ? new Date(`${req.query.from}T00:00:00`) : new Date();
    const days = Math.min(42, Math.max(1, Number(req.query.days) || 14));
    const slots = await Timetable.find({
      courseId: ctx.departmentId,
      status: 'Approved',
      publishedAt: { $ne: null },
      collegeId: ctx.collegeId
    }).select('_id semesterId section labGroup batch programmeId').lean();
    const slotIds = new Set(slots.map((s) => String(s._id)));
    const placements = new Map();
    for (const slot of slots) {
      const key = [slot.semesterId, slot.section || '', slot.labGroup || '', slot.batch || '', slot.programmeId || ''].join('|');
      if (!placements.has(key)) {
        placements.set(key, {
          semesterId: slot.semesterId,
          section: slot.section || '',
          labGroup: slot.labGroup || '',
          batch: slot.batch || '',
          programmeId: slot.programmeId || ''
        });
      }
    }
    const sessions = [];
    let range = { from: '', to: '' };
    for (const placement of placements.values()) {
      const schedule = await buildSchedule(placement, {
        from, days, collegeId: req.collegeId || req.user?.collegeId || 'MAIN'
      });
      range = { from: schedule.from, to: schedule.to };
      for (const session of schedule.sessions) {
        if (slotIds.has(String(session.slotId))) sessions.push(session);
      }
    }
    const unique = [...new Map(sessions.map((s) => [s.occurrenceId, s])).values()];
    unique.sort((a, b) => a.date.localeCompare(b.date) || (a.startMin ?? 9999) - (b.startMin ?? 9999));
    res.json({ ...range, sessions: unique, days });
  } catch (error) {
    sendError(res, error, 'Could not load effective department timetable');
  }
}

export async function permissionSettings(req, res) {
  try {
    const { default: HodPermission } = await import('../models/HodPermission.js');
    let doc = await HodPermission.findOne({ departmentId: req.user.departmentId }).lean();
    if (!doc) doc = await HodPermission.create({ departmentId: req.user.departmentId });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not load permissions');
  }
}

export async function updatePermissionSettings(req, res) {
  try {
    const { default: HodPermission } = await import('../models/HodPermission.js');
    const allowed = ['view', 'assign', 'approve', 'publish', 'export'];
    const data = {};
    allowed.forEach((key) => { if (req.body[key] !== undefined) data[key] = Boolean(req.body[key]); });
    const departmentId = req.user.role === 'admin'
      ? (req.body.departmentId || req.user.departmentId)
      : req.user.departmentId;
    if (!departmentId) return res.status(400).json({ message: 'departmentId is required' });
    const doc = await HodPermission.findOneAndUpdate(
      { departmentId },
      { $set: { ...data, updatedBy: req.user.identifier } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update permissions');
  }
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export async function exportHodReport(req, res) {
  try {
    const ctx = await deptContext(req);
    const type = String(req.query.type || 'workload');
    const semesterId = String(req.query.semesterId || '');
    let header = [];
    let rows = [];

    if (type === 'workload') {
      header = ['Faculty', 'ID', 'Classes', 'Subjects', 'Scheduled Hours', 'Delivered Hours', 'Attributed Hours', 'Utilisation %'];
      const workloads = await facultyWorkloadData(ctx);
      rows = workloads.map((w) => [w.name, w.facultyId, w.classes, w.subjects?.join('; ') || '',
        w.scheduledHours ?? '', w.deliveredHours ?? '', w.totalAttributedHours ?? '', w.utilisationPercent ?? '']);
    } else if (type === 'unassigned') {
      header = ['Subject', 'Code', 'Semester'];
      const assignedIds = new Set((await TeachingAllocation.find({ courseId: ctx.departmentId, status: 'Approved', collegeId: ctx.collegeId }).lean()).map((a) => a.subjectId));
      rows = ctx.subjects.filter((s) => !assignedIds.has(s.subjectId) && (!semesterId || s.semesterId === semesterId))
        .map((s) => [s.name, s.subjectId, s.semesterId]);
    } else if (type === 'attendance') {
      header = ['Subject', 'Faculty', 'Semester', 'Section', 'Marked', 'Students', 'Status', 'Date'];
      const date = dateParam(req.query.date);
      const allocations = await TeachingAllocation.find({ courseId: ctx.departmentId, status: 'Approved', collegeId: ctx.collegeId }).lean();
      rows = await Promise.all(allocations.filter((a) => !semesterId || a.semesterId === semesterId).map(async (a) => {
        const students = await Student.countDocuments({ semesterId: a.semesterId, collegeId: ctx.collegeId, ...(a.section ? { section: a.section } : {}) });
        const marked = await Attendance.countDocuments({ subjectId: a.subjectId, attendanceDate: { $gte: date, $lt: new Date(date.getTime() + 86400000) } });
        return [a.subjectName || a.subjectId, a.facultyName || a.facultyId, a.semesterId, a.section || '', marked, students, students === 0 ? 'No students' : marked >= students ? 'Submitted' : 'Pending', date.toISOString().slice(0, 10)];
      }));
    } else if (type === 'marks') {
      header = ['Subject', 'Semester', 'Status', 'Entered', 'Blank', 'Zero', 'Absent', 'Average'];
      const sheets = await MarkSheet.find({ subjectId: { $in: ctx.subjectIds } }).lean();
      rows = ctx.subjects.map((s) => {
        const sheet = sheets.find((x) => x.subjectId === s.subjectId);
        return [s.name, s.semesterId, sheet?.status || 'Not started', sheet?.entries?.length || 0, 0, 0, (sheet?.entries || []).filter((e) => e.absent).length, ''];
      });
    } else if (type === 'results') {
      header = ['Roll no', 'Name', 'Subject', 'Marks', 'Max', 'Percentage', 'Grade', 'Passed'];
      const semesterForFilter = semesterId || (ctx.semesterIds.length > 0 ? ctx.semesterIds[0] : '');
      const publication = await ResultPublication.findOne({ semesterId: semesterForFilter }).sort({ version: -1 }).lean();
      // Filter rows to only include students from HOD's department
      const filteredRows = publication?.rows || [];
      if (semesterForFilter) {
        const studentsInDept = await Student.find({ semesterId: semesterForFilter, courseId: ctx.departmentId }).select('rollno -_id').lean();
        const studentRollnos = new Set(studentsInDept.map((s) => s.rollno));
        rows = filteredRows.filter((r) => studentRollnos.has(r.rollno)).map((r) => [r.rollno, r.name, r.subjectName, r.marks, r.max, r.percentage, r.grade, r.passed]);
      } else {
        rows = filteredRows.map((r) => [r.rollno, r.name, r.subjectName, r.marks, r.max, r.percentage, r.grade, r.passed]);
      }
    }

    const columns = header.map((label, index) => ({ key: `c${index}`, label }));
    const records = rows.map((row) => Object.fromEntries(row.map((value, index) => [`c${index}`, value])));
    const csv = buildCsv({ columns, rows: records, bom: true });
    await recordAuthority(req, {
      action: 'report-export', entityType: 'Report', entityId: `hod-${type}`,
      toStatus: 'Exported', comment: `rows=${rows.length}`, departmentId: ctx.departmentId
    });
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('text/csv; charset=utf-8').attachment(`hod-${type}-${new Date().toISOString().slice(0, 10)}.csv`).send(csv);
  } catch (error) {
    sendError(res, error, 'Could not export report');
  }
}

export async function hodRequests(req, res) {
  try {
    const ctx = await deptContext(req);
    const facultyIds = new Set(ctx.faculty.map((f) => f.facultyId));
    const [leaves, certificates, profiles, corrections] = await Promise.all([
      LeaveRequest.find({ departmentId: ctx.departmentId, status: 'Pending' }).lean(),
      CertificateRequest.find({ courseId: ctx.departmentId, status: 'Pending' }).lean(),
      departmentProfileRequests(req, ctx.departmentId),
      AttendanceCorrection.find({ status: 'Pending' }).lean()
    ]);
    const correctionRows = corrections.filter((c) => facultyIds.has(c.facultyId) || ctx.subjectIds.includes(c.subjectId));

    res.json({
      leave: leaves,
      certificates,
      profiles,
      corrections: correctionRows
    });
  } catch (error) {
    sendError(res, error, 'Could not load department requests');
  }
}

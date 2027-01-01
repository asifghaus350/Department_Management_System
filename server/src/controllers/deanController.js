import School from '../models/School.js';
import Course from '../models/Course.js';
import Hod from '../models/Hod.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import SharedFacultyRequest from '../models/SharedFacultyRequest.js';
import ResourceRequest from '../models/ResourceRequest.js';
import LabBooking from '../models/LabBooking.js';
import ResultApproval from '../models/ResultApproval.js';
import ResultPublication from '../models/ResultPublication.js';
import { storePublication, notifyResultChanges } from '../services/resultPublication.js';
import ResultScheme from '../models/ResultScheme.js';
import MarkSheet from '../models/MarkSheet.js';
import DeanNotice from '../models/DeanNotice.js';
import DeanPermission from '../models/DeanPermission.js';
import AuditLog from '../models/AuditLog.js';
import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import Notification from '../models/Notification.js';
import Timetable from '../models/Timetable.js';
import { defaultScheme } from '../utils/grades.js';
import { sendError } from '../utils/crud.js';
import { ensureAllocation, dedupeAllocations } from '../services/teachingScope.js';
import { emitSync } from '../realtime/index.js';
import { inSchool } from '../middleware/deanAccess.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';
import { computeWorkload, workloadPublicRow } from '../services/workloadService.js';
import { getSettings } from '../utils/settings.js';
import { buildCsv } from '../utils/csv.js';

async function audit(req, action, entityType, entityId, fromStatus, toStatus, comment, departmentId = '') {
  await AuditLog.create({
    collegeId: req.collegeId || req.user.collegeId || 'MAIN',
    schoolId: req.authority?.schoolId || req.user.schoolId,
    departmentId,
    actor: req.user.identifier,
    role: req.user.role,
    actingRole: req.actingRole || req.user.role,
    effectiveRole: req.authority?.effectiveAcademicRole || req.actingRole || req.user.role,
    actingAssignmentId: req.authority?.actingAssignmentId || '',
    linkedRoleAssignmentId: req.authority?.linkedRoleAssignmentId || '',
    employeeId: req.authority?.employeeId || '',
    decisionBy: req.user.identifier,
    enteredBy: req.user.identifier,
    action,
    entityType,
    entityId: String(entityId || ''),
    fromStatus,
    toStatus,
    comment: comment || ''
  });
}

async function ensureView(req) {
  if ((req.actingRole || req.user.role) !== 'dean') return;
  const schoolId = req.authority?.schoolId || req.user.schoolId;
  const perm = await DeanPermission.findOne({ schoolId }).select('view -_id').lean();
  if (perm && perm.view === false) {
    const error = new Error('You do not have view permission');
    error.status = 403;
    throw error;
  }
}

async function schoolContext(req) {
  await ensureView(req);
  const schoolId = req.authority?.schoolId || req.user.schoolId;
  const school = await School.findOne({ schoolId }).lean();
  const departments = await Course.find({ schoolId }).lean();
  const departmentIds = departments.map((d) => d.courseId);
  const hods = await Hod.find({ departmentId: { $in: departmentIds } }).select('hodId name departmentId -_id').lean();
  return { school, departments, departmentIds, hods };
}

function assertSchool(value, schoolId, label) {
  if (!inSchool(value, schoolId)) {
    const error = new Error(`${label} does not belong to your school`);
    error.status = 403;
    throw error;
  }
}

const pushHistory = (doc, action, actor, role, comment, fromStatus, toStatus) => {
  doc.history = doc.history || [];
  doc.history.push({ action, actor, role, comment: comment || '', fromStatus, toStatus, at: new Date() });
};

/* ---------------- Dashboard ---------------- */

export async function deanDashboard(req, res) {
  try {
    const ctx = await schoolContext(req);
    const term = String(req.query.term || ctx.school?.currentTerm || '');
    const [shared, resources, results, bookings] = await Promise.all([
      SharedFacultyRequest.find({ schoolId: req.user.schoolId, status: 'Pending Dean' }).sort({ createdAt: -1 }).lean(),
      ResourceRequest.find({ schoolId: req.user.schoolId, status: 'Pending Dean' }).sort({ createdAt: -1 }).lean(),
      ResultApproval.find({ schoolId: req.user.schoolId, status: 'Pending' }).sort({ createdAt: -1 }).lean(),
      LabBooking.find({ schoolId: req.user.schoolId, status: 'Pending' }).sort({ createdAt: -1 }).lean()
    ]);

    const queue = [
      ...shared.map((r) => ({
        type: 'Shared faculty', id: r._id, department: r.fromDepartment,
        hod: ctx.hods.find((h) => h.departmentId === r.fromDepartment)?.name || r.fromDepartment,
        reason: r.reason || `${r.subjectName} · ${r.semesterId} ${r.section || ''}`,
        submittedAt: r.createdAt,
        expected: 'Approve / reject / request changes',
        path: `/dean/shared-requests/${r._id}`
      })),
      ...resources.map((r) => ({
        type: 'Resource / budget', id: r._id, department: r.departmentId,
        hod: ctx.hods.find((h) => h.departmentId === r.departmentId)?.name || r.departmentId,
        reason: r.title, submittedAt: r.createdAt,
        expected: 'Approve / reject / forward',
        path: `/dean/requests/${r._id}`
      })),
      ...results.map((r) => ({
        type: 'Result publish', id: r._id, department: r.departmentId,
        hod: ctx.hods.find((h) => h.departmentId === r.departmentId)?.name || r.departmentId,
        reason: `${r.semesterId} · version ${r.version}`, submittedAt: r.createdAt,
        expected: 'Approve / return',
        path: `/dean/results/${r._id}`
      })),
      ...bookings.map((r) => ({
        type: 'Lab booking', id: r._id, department: r.departmentId,
        hod: ctx.hods.find((h) => h.departmentId === r.departmentId)?.name || r.departmentId,
        reason: `${r.labName} · ${r.day} ${r.startTime}-${r.endTime}`, submittedAt: r.createdAt,
        expected: 'Approve / propose alternative',
        path: `/dean/bookings/${r._id}`
      }))
    ].sort((a, b) => new Date(a.submittedAt) - new Date(b.submittedAt));

    const departments = await Promise.all(ctx.departments.map(async (dept) => {
      const id = dept.courseId;
      const semesters = await Semester.find({ courseId: id }).lean();
      const semesterIds = semesters.map((s) => s.semesterId);
      const students = await Student.countDocuments({ courseId: id });
      const faculty = await Faculty.countDocuments({ departmentId: id });
      const allSubjects = await Subject.find({ semesterId: { $in: semesterIds } }).lean();
      const subjectIds = allSubjects.map((s) => s.subjectId);
      const [allocations, sheets, sessions] = await Promise.all([
        TeachingAllocation.find({ courseId: id, status: 'Approved' }).lean().then(dedupeAllocations),
        MarkSheet.find({ subjectId: { $in: subjectIds } }).lean(),
        AttendanceSession.find({ subjectId: { $in: subjectIds } }).lean()
      ]);
      const today = new Date().toISOString().slice(0, 10);
      const isToday = (d) => new Date(d).toISOString().slice(0, 10) === today;
      const pendingRegisters = sessions.filter((s) => isToday(s.attendanceDate) && s.status === 'Scheduled').length;
      const classesConducted = sessions.filter((s) => s.status !== 'Cancelled').length;
      const registersSubmitted = sessions.filter((s) => s.status === 'Submitted').length;
      // Shortage = students below 75% attendance in this department.
      const rollnos = (await Student.find({ courseId: id }).select('rollno -_id').lean()).map((s) => s.rollno);
      const attended = await Attendance.find({ rollno: { $in: rollnos } }).select('rollno status -_id').lean();
      const byStudent = {};
      attended.forEach((a) => {
        byStudent[a.rollno] ||= { total: 0, present: 0 };
        byStudent[a.rollno].total++;
        if (a.status === 'Present') byStudent[a.rollno].present++;
      });
      const shortage = Object.values(byStudent).filter((s) => s.total && (s.present / s.total) * 100 < 75).length;
      const assignedIds = new Set(allocations.map((a) => a.subjectId));
      const unassigned = allSubjects.filter((s) => !assignedIds.has(s.subjectId)).length;
      const workload = faculty ? Math.round((allocations.length / faculty) * 10) / 10 : 0;
      const submitted = sheets.filter((s) => s.status === 'Submitted').length;
      return {
        departmentId: id,
        name: dept.name,
        hod: ctx.hods.find((h) => h.departmentId === id)?.name || 'Not assigned',
        activeBatches: [...new Set(semesters.map((s) => s.session).filter(Boolean))].length || semesterIds.length,
        students,
        faculty,
        subjects: allSubjects.length,
        unassigned,
        workload,
        pendingRegisters,
        classesConducted,
        registersSubmitted,
        attendanceShortage: shortage,
        marksSubmitted: submitted,
        resultProgress: allSubjects.length ? Math.round((submitted / allSubjects.length) * 100) : 0
      };
    }));

    const totalStudents = departments.reduce((n, d) => n + d.students, 0);
    const weighted = (key) => totalStudents
      ? Math.round(departments.reduce((n, d) => n + (d[key] || 0) * d.students, 0) / totalStudents * 10) / 10
      : 0;

    res.json({
      school: ctx.school || { schoolId: req.user.schoolId, name: 'Assigned school' },
      term,
      queue,
      departments,
      stats: {
        departments: departments.length,
        students: totalStudents,
        faculty: departments.reduce((n, d) => n + d.faculty, 0),
        pendingDecisions: queue.length,
        schoolWorkload: weighted('workload'),
        schoolResultProgress: weighted('resultProgress'),
        pendingRegisters: departments.reduce((n, d) => n + d.pendingRegisters, 0),
        unassigned: departments.reduce((n, d) => n + d.unassigned, 0)
      },
      drilldown: {
        shared: '/dean/shared-requests?status=Pending Dean',
        resources: '/dean/requests?status=Pending Dean',
        results: '/dean/results?status=Pending',
        bookings: '/dean/bookings?status=Pending'
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load Dean dashboard');
  }
}

export async function deanDepartments(req, res) {
  try {
    const ctx = await schoolContext(req);
    const rows = await Promise.all(ctx.departments.map(async (d) => {
      const semesters = await Semester.find({ courseId: d.courseId }).lean();
      const subjects = await Subject.find({ semesterId: { $in: semesters.map((s) => s.semesterId) } }).lean();
      const allocations = dedupeAllocations(await TeachingAllocation.find({ courseId: d.courseId, status: 'Approved' }).lean());
      return {
        ...d,
        hod: ctx.hods.find((h) => h.departmentId === d.courseId)?.name || 'Not assigned',
        batches: [...new Set(semesters.map((s) => s.session).filter(Boolean))],
        semesters: semesters.map((s) => ({ id: s.semesterId, name: s.name, section: s.section })),
        sections: [...new Set(semesters.map((s) => s.section).filter(Boolean))],
        faculty: await Faculty.countDocuments({ departmentId: d.courseId }),
        students: await Student.countDocuments({ courseId: d.courseId }),
        subjects: subjects.length,
        unassigned: subjects.filter((s) => !allocations.some((a) => a.subjectId === s.subjectId)).length
      };
    }));
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load departments');
  }
}

export async function deanDepartmentDetail(req, res) {
  try {
    const ctx = await schoolContext(req);
    assertSchool(req.user.schoolId, req.user.schoolId, 'School');
    const dept = ctx.departments.find((d) => d.courseId === req.params.departmentId);
    if (!dept) return res.status(404).json({ message: 'Department not found in your school' });
    const semesters = await Semester.find({ courseId: dept.courseId }).lean();
    const subjects = await Subject.find({ semesterId: { $in: semesters.map((s) => s.semesterId) } }).lean();
    const [faculty, allocations, students] = await Promise.all([
      Faculty.find({ departmentId: dept.courseId }).select('facultyId name qualification -_id').lean(),
      TeachingAllocation.find({ courseId: dept.courseId, status: 'Approved' }).lean().then(dedupeAllocations),
      Student.find({ courseId: dept.courseId }).select('rollno name semesterId section -_id').limit(200).lean()
    ]);
    res.json({
      department: dept,
      hod: ctx.hods.find((h) => h.departmentId === dept.courseId) || null,
      batches: [...new Set(semesters.map((s) => s.session).filter(Boolean))],
      semesters,
      sections: [...new Set(semesters.map((s) => s.section).filter(Boolean))],
      faculty: faculty.map((f) => ({ ...f, classes: allocations.filter((a) => a.facultyId === f.facultyId).length })),
      subjects: subjects.map((s) => ({ ...s, assigned: allocations.some((a) => a.subjectId === s.subjectId) })),
      students,
      reports: {
        classes: allocations.length,
        unassigned: subjects.filter((s) => !allocations.some((a) => a.subjectId === s.subjectId)).length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load department');
  }
}

/* ---------------- Cross-department faculty sharing ---------------- */

export async function listSharedRequests(req, res) {
  try {
    const schoolId = req.user.role === 'dean'
      ? req.user.schoolId
      : (await resolveSchoolForHod(req)).schoolId;
    await ensureView(req);
    const query = { schoolId };
    if (req.user.role === 'hod') {
      query.$or = [
        { fromDepartment: req.user.departmentId },
        { toDepartment: req.user.departmentId }
      ];
    }
    if (req.query.status) query.status = req.query.status;
    if (req.query.direction === 'incoming') query.fromDepartment = { $ne: req.user.departmentId };
    if (req.query.direction === 'outgoing') query.toDepartment = { $ne: req.user.departmentId };
    res.json(await SharedFacultyRequest.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch shared faculty requests');
  }
}

// HOD-specific options. This deliberately does not expose the Dean's
// department catalogue endpoint or any departments outside the HOD's school.
export async function sharedRequestOptions(req, res) {
  try {
    if (req.user.role !== 'hod') return res.status(403).json({ message: 'HOD access required' });
    const { schoolId } = await resolveSchoolForHod(req);
    const departments = await Course.find({
      schoolId,
      status: { $ne: 'Archived' },
      courseId: { $ne: req.user.departmentId }
    }).select('courseId name schoolId -_id').sort({ name: 1 }).lean();
    const toDepartment = String(req.query.toDepartment || '');
    const faculty = toDepartment && departments.some((d) => d.courseId === toDepartment)
      ? await Faculty.find({ departmentId: toDepartment, schoolId, accountStatus: 'Active' })
        .select('facultyId name qualification departmentId -_id').sort({ name: 1 }).lean()
      : [];
    const semesters = await Semester.find({ courseId: req.user.departmentId })
      .select('semesterId name session section courseId -_id').sort({ semesterId: 1 }).lean();
    const subjects = await Subject.find({
      semesterId: { $in: semesters.map((s) => s.semesterId) },
      status: { $ne: 'Archived' }
    }).select('subjectId subjectCode name semesterId type credits -_id').sort({ name: 1 }).lean();
    res.json({ departments, faculty, semesters, subjects });
  } catch (error) {
    sendError(res, error, 'Could not load shared faculty options');
  }
}

export async function sharedRequestContext(req, res) {
  try {
    await ensureView(req);
    const doc = await SharedFacultyRequest.findById(req.params.id).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    assertSchool(doc.schoolId, req.user.schoolId, 'Request');
    const [faculty, classes, slots] = await Promise.all([
      Faculty.findOne({ facultyId: doc.proposedFacultyId }).select('name departmentId -_id').lean(),
      dedupeAllocations(await TeachingAllocation.find({ facultyId: doc.proposedFacultyId, status: 'Approved' }).lean()).length,
      Timetable.find({
        subjectId: doc.subjectId,
        collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId)
      }).sort({ day: 1, time: 1 }).lean()
    ]);
    res.json({
      facultyName: faculty?.name || doc.proposedFacultyName,
      facultyDepartment: faculty?.departmentId || doc.toDepartment,
      existingClasses: classes,
      publishedSlots: slots.filter((s) => s.publishedAt),
      pendingSlots: slots.filter((s) => !s.publishedAt)
    });
  } catch (error) {
    sendError(res, error, 'Could not load request context');
  }
}

export async function getSharedRequest(req, res) {
  try {
    await ensureView(req);
    const doc = await SharedFacultyRequest.findById(req.params.id).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    if (req.user.role === 'dean') assertSchool(doc.schoolId, req.user.schoolId, 'Request');
    else if (![doc.fromDepartment, doc.toDepartment].includes(req.user.departmentId)) {
      return res.status(403).json({ message: 'Request is outside your department' });
    }
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not load request');
  }
}

export async function resubmitSharedRequest(req, res) {
  try {
    const doc = await SharedFacultyRequest.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    if (doc.fromDepartment !== req.user.departmentId) {
      return res.status(403).json({ message: 'Only the requesting HOD can resubmit' });
    }
    if (doc.status !== 'Returned') return res.status(400).json({ message: 'Only a returned request can be resubmitted' });
    const from = doc.status;
    Object.assign(doc, {
      ...req.body,
      status: 'Pending HOD',
      deanComment: '',
      pendingWith: `${doc.toDepartment} HOD`
    });
    pushHistory(doc, 'Resubmitted', req.user.identifier, req.user.role, req.body.reason || '', from, 'Pending HOD');
    await doc.save();
    await audit(req, 'Resubmitted', 'SharedFacultyRequest', doc._id, from, 'Pending HOD', req.body.reason, doc.fromDepartment);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not resubmit request');
  }
}

export async function createSharedRequest(req, res) {
  try {
    const { schoolId } = await resolveSchoolForHod(req);
    const departments = await Course.find({ schoolId, status: { $ne: 'Archived' } })
      .select('courseId -_id').lean();
    const departmentIds = departments.map((d) => d.courseId);
    const body = { ...req.body };
    if (req.user.role === 'hod') {
      body.fromDepartment = req.user.departmentId;
      body.schoolId = schoolId;
    }
    if (!body.fromDepartment || !body.toDepartment || !body.subjectId) {
      return res.status(400).json({ message: 'fromDepartment, toDepartment and subjectId are required' });
    }
    if (!departmentIds.includes(body.fromDepartment) || !departmentIds.includes(body.toDepartment)) {
      return res.status(403).json({ message: 'Both departments must belong to your school' });
    }
    if (body.fromDepartment === body.toDepartment) {
      return res.status(400).json({ message: 'Receiving department must differ from your department' });
    }
    const [fromDepartment, toDepartment, semester, subject, proposedFaculty] = await Promise.all([
      Course.findOne({ courseId: body.fromDepartment, schoolId, status: { $ne: 'Archived' } }).lean(),
      Course.findOne({ courseId: body.toDepartment, schoolId, status: { $ne: 'Archived' } }).lean(),
      Semester.findOne({ semesterId: body.semesterId, courseId: body.fromDepartment }).lean(),
      Subject.findOne({ subjectId: body.subjectId, status: { $ne: 'Archived' } }).lean(),
      body.proposedFacultyId
        ? Faculty.findOne({ facultyId: body.proposedFacultyId, departmentId: body.toDepartment, schoolId, accountStatus: 'Active' }).lean()
        : null
    ]);
    if (!fromDepartment || !toDepartment) return res.status(400).json({ message: 'Departments are not active in your school' });
    if (!semester || !subject || subject.semesterId !== semester.semesterId) {
      return res.status(400).json({ message: 'Subject and semester must belong to the requesting department' });
    }
    if (body.proposedFacultyId && !proposedFaculty) {
      return res.status(400).json({ message: 'Selected faculty is not active in the receiving department' });
    }
    body.subjectName = subject.name;
    body.proposedFacultyName = proposedFaculty?.name || '';
    body.schoolId = schoolId;
    body.requiredHours = Number(body.requiredHours) || 0;
    const doc = await SharedFacultyRequest.create({
      requestId: `SFR-${Date.now()}`,
      schoolId: req.user.schoolId,
      ...body,
      status: 'Pending HOD',
      pendingWith: `${body.toDepartment} HOD`,
      history: [{
        action: 'Created', actor: req.user.identifier, role: req.user.role,
        comment: body.reason || '', fromStatus: '', toStatus: 'Pending HOD', at: new Date()
      }]
    });
    await audit(req, 'Created', 'SharedFacultyRequest', doc._id, '', 'Pending HOD', body.reason, body.fromDepartment);
    emitSync('sharedRequest.created', {
      departments: [doc.fromDepartment, doc.toDepartment],
      roles: ['hod', 'dean'], users: [doc.proposedFacultyId]
    }, { resourceId: doc._id, version: 1 });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create request');
  }
}

export async function mySharedRequests(req, res) {
  try {
    const query = { fromDepartment: req.user.departmentId };
    if (req.query.status) query.status = req.query.status;
    res.json(await SharedFacultyRequest.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch your requests');
  }
}

export async function myResourceRequests(req, res) {
  try {
    res.json(await ResourceRequest.find({ departmentId: req.user.departmentId }).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch your requests');
  }
}

export async function recommendSharedRequest(req, res) {
  try {
    const doc = await SharedFacultyRequest.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    assertSchool(doc.schoolId, req.user.schoolId, 'Request');
    if (doc.toDepartment !== req.user.departmentId) {
      return res.status(403).json({ message: 'Only the receiving HOD can recommend availability' });
    }
    if (doc.status !== 'Pending HOD' || doc.hodRecommendedBy) {
      return res.status(409).json({ message: 'This request is no longer awaiting a receiving HOD recommendation' });
    }
    const recommendation = String(req.body.recommendation || '').trim();
    if (recommendation.length < 3) {
      return res.status(400).json({ message: 'Recommendation remarks must be at least 3 characters' });
    }
    const from = doc.status;
    doc.hodRecommendation = recommendation;
    doc.hodRecommendedBy = req.user.identifier;
    doc.status = 'Pending Dean';
    doc.pendingWith = 'Dean';
    pushHistory(doc, 'Recommended', req.user.identifier, req.user.role, doc.hodRecommendation, from, 'Pending Dean');
    await doc.save();
    await audit(req, 'Recommended', 'SharedFacultyRequest', doc._id, from, 'Pending Dean', doc.hodRecommendation, doc.toDepartment);
    emitSync('sharedRequest.recommended', {
      departments: [doc.fromDepartment, doc.toDepartment], roles: ['hod', 'dean']
    }, { resourceId: doc._id, version: Date.now() });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not recommend request');
  }
}

export async function decideSharedRequest(req, res) {
  try {
    const { status, comment } = req.body;
    if (!['Approved', 'Rejected', 'Returned', 'Forwarded'].includes(status)) {
      return res.status(400).json({ message: 'Invalid decision' });
    }
    if (['Rejected', 'Returned'].includes(status) && !comment) {
      return res.status(400).json({ message: 'A reason is required for rejection or return' });
    }
    const doc = await SharedFacultyRequest.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    assertSchool(doc.schoolId, req.user.schoolId, 'Request');
    const from = doc.status;
    if (['Approved', 'Rejected'].includes(doc.status)) {
      if (doc.status === status) return res.json(doc);
      return res.status(409).json({ message: 'A completed request cannot be reopened' });
    }

    if (status === 'Approved' && !doc.allocationId) {
      if (!doc.hodRecommendedBy || !['Pending Dean', 'Forwarded'].includes(from)) {
        return res.status(409).json({ message: 'The receiving HOD must recommend this request before Dean approval' });
      }
      // Central allocation service: creates/reuses the allocation and syncs
      // the legacy FacultySubject relationship. Idempotent on retry.
      const { allocation } = await ensureAllocation({
        facultyId: doc.proposedFacultyId,
        facultyName: doc.proposedFacultyName,
        courseId: doc.fromDepartment,
        schoolId: doc.schoolId,
        collegeId: req.user.collegeId || 'MAIN',
        semesterId: doc.semesterId,
        section: doc.section || '',
        labGroup: doc.labGroup || '',
        batch: doc.batch || '',
        subjectId: doc.subjectId,
        subjectName: doc.subjectName,
        status: 'Approved',
        startDate: doc.startDate || new Date(),
        endDate: doc.endDate || null,
        approvedBy: req.user.identifier,
        createdBy: req.user.identifier,
        remark: `Approved via shared faculty request ${doc.requestId}`,
        sourceRequestId: doc._id,
        subjectType: (await Subject.findOne({ subjectId: doc.subjectId }).select('type -_id').lean())?.type || ''
      });
      doc.allocationId = allocation._id;
    }
    doc.status = status;
    doc.deanDecision = status;
    doc.deanComment = comment || '';
    if (status === 'Forwarded') doc.forwardedTo = req.body.forwardedTo || 'Finance';
    doc.pendingWith = status === 'Forwarded' ? doc.forwardedTo : status === 'Returned' ? `${doc.fromDepartment} HOD` : '';
    pushHistory(doc, status, req.user.identifier, req.user.role, comment, from, status);
    await doc.save();
    await audit(req, status, 'SharedFacultyRequest', doc._id, from, status, comment, doc.fromDepartment);
    emitSync(status === 'Approved' ? 'sharedRequest.approved'
      : status === 'Rejected' ? 'sharedRequest.rejected' : 'sharedRequest.updated', {
      departments: [doc.fromDepartment, doc.toDepartment],
      roles: ['hod', 'dean'], users: [doc.proposedFacultyId]
    }, { resourceId: doc._id, version: Date.now() });
    if (status === 'Approved' && doc.allocationId) {
      emitSync('allocation.approved', {
        users: [doc.proposedFacultyId], roles: ['hod', 'dean']
      }, { resourceId: doc.allocationId, version: Date.now() });
    }
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not decide request');
  }
}

/* ---------------- Resource requests ---------------- */

export async function listResourceRequests(req, res) {
  try {
    await ensureView(req);
    const query = { schoolId: req.user.schoolId };
    if (req.query.status) query.status = req.query.status;
    if (req.query.departmentId) query.departmentId = req.query.departmentId;
    res.json(await ResourceRequest.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch requests');
  }
}

export async function createResourceRequest(req, res) {
  try {
    const { schoolId } = await resolveSchoolForHod(req);
    const body = { ...req.body };
    if (req.user.role === 'hod') body.departmentId = req.user.departmentId;
    if (!body.departmentId) return res.status(400).json({ message: 'departmentId is required' });
    const doc = await ResourceRequest.create({ ...body, schoolId, status: 'Pending Dean', pendingWith: 'Dean', history: [{
      action: 'Created', actor: req.user.identifier, role: req.user.role,
      comment: req.body.details || '', fromStatus: '', toStatus: 'Pending Dean', at: new Date()
    }] });
    await audit(req, 'Created', 'ResourceRequest', doc._id, '', 'Pending Dean', req.body.details, doc.departmentId);
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create request');
  }
}

async function resolveSchoolForHod(req) {
  const dept = await Course.findOne({ courseId: req.user.departmentId }).select('schoolId -_id').lean();
  const schoolId = dept?.schoolId || req.user.schoolId || '';
  if (!schoolId) {
    const error = new Error('Department is not mapped to a school');
    error.status = 400;
    throw error;
  }
  return { schoolId };
}

export async function decideResourceRequest(req, res) {
  try {
    const { status, comment, forwardedTo } = req.body;
    if (!['Approved', 'Rejected', 'Returned', 'Forwarded'].includes(status)) {
      return res.status(400).json({ message: 'Invalid decision' });
    }
    if (['Rejected', 'Returned'].includes(status) && !comment) {
      return res.status(400).json({ message: 'A reason is required' });
    }
    const doc = await ResourceRequest.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    assertSchool(doc.schoolId, req.user.schoolId, 'Request');
    const from = doc.status;
    doc.status = status;
    doc.deanComment = comment || '';
    if (status === 'Forwarded') doc.forwardedTo = forwardedTo || 'Finance';
    doc.pendingWith = status === 'Forwarded' ? doc.forwardedTo : status === 'Returned' ? `${doc.departmentId} HOD` : '';
    pushHistory(doc, status, req.user.identifier, req.user.role, comment, from, status);
    await doc.save();
    await audit(req, status, 'ResourceRequest', doc._id, from, status, comment, doc.departmentId);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not decide request');
  }
}

/* ---------------- Shared labs / bookings ---------------- */

export async function listBookings(req, res) {
  try {
    await ensureView(req);
    const query = { schoolId: req.user.schoolId };
    ['departmentId', 'labName', 'day', 'status', 'facultyId'].forEach((k) => { if (req.query[k]) query[k] = req.query[k]; });
    if (req.query.date) {
      const d = new Date(`${String(req.query.date).slice(0, 10)}T00:00:00.000Z`);
      query.$or = [{ date: { $exists: false } }, { date: d }];
    }
    res.json(await LabBooking.find(query).sort({ day: 1, startTime: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch bookings');
  }
}

export async function createBooking(req, res) {
  try {
    const { schoolId } = await resolveSchoolForHod(req);
    const body = { ...req.body };
    if (body.date) body.date = new Date(body.date);
    const doc = await LabBooking.create({ ...body, schoolId, status: 'Pending', requestedBy: req.user.identifier });
    await audit(req, 'Created', 'LabBooking', doc._id, '', 'Pending', req.body.comment, doc.departmentId);
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create booking');
  }
}

const toMinutes = (value) => {
  const m = String(value || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3] && m[3].toUpperCase() === 'PM') h += 12;
  return h * 60 + Number(m[2]);
};

export async function decideBooking(req, res) {
  try {
    const { status, comment, alternatives } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    const doc = await LabBooking.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Booking not found' });
    assertSchool(doc.schoolId, req.user.schoolId, 'Booking');

    if (status === 'Approved') {
      const start = toMinutes(doc.startTime);
      const end = toMinutes(doc.endTime) ?? start;
      const occupied = await LabBooking.find({
        _id: { $ne: doc._id }, schoolId: doc.schoolId, labName: doc.labName, day: doc.day, status: 'Approved'
      }).lean();
      const clash = occupied.find((o) => {
        const os = toMinutes(o.startTime);
        const oe = toMinutes(o.endTime) ?? os;
        return os !== null && start < oe && os < end;
      });
      if (clash) {
        const alts = alternatives || [
          { day: doc.day, startTime: '02:00 PM', endTime: '03:00 PM', labName: doc.labName },
          { day: doc.day, startTime: '03:00 PM', endTime: '04:00 PM', labName: doc.labName }
        ];
        for (const deptId of new Set([doc.departmentId, clash.departmentId])) {
          await Notification.create({
            title: 'Lab slot conflict — alternative proposed',
            message: `${doc.labName} is occupied on ${doc.day} ${doc.startTime}-${doc.endTime}. Proposed: ${alts.map((a) => `${a.day} ${a.startTime}-${a.endTime}`).join(', ')}`,
            audience: 'hod',
            departmentId: deptId,
            collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
            createdBy: req.user.identifier
          });
        }
        return res.status(409).json({
          message: 'Lab is already occupied at this time',
          occupied: { departmentId: clash.departmentId, startTime: clash.startTime, endTime: clash.endTime },
          alternatives: alternatives || [
            { day: doc.day, startTime: '02:00 PM', endTime: '03:00 PM', labName: doc.labName },
            { day: doc.day, startTime: '03:00 PM', endTime: '04:00 PM', labName: doc.labName }
          ]
        });
      }
    }
    const from = doc.status;
    doc.status = status;
    doc.approvedBy = req.user.identifier;
    doc.comment = comment || '';
    if (alternatives) doc.alternatives = alternatives;
    await doc.save();
    await audit(req, status, 'LabBooking', doc._id, from, status, comment, doc.departmentId);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not decide booking');
  }
}

/* ---------------- Attendance / results ---------------- */

export async function deanAcademics(req, res) {
  try {
    const ctx = await schoolContext(req);
    const rows = await Promise.all(ctx.departments.map(async (d) => {
      const semesterIds = (await Semester.find({ courseId: d.courseId }).select('semesterId -_id').lean()).map((s) => s.semesterId);
      const subjectIds = (await Subject.find({ semesterId: { $in: semesterIds } }).select('subjectId -_id').lean()).map((s) => s.subjectId);
      const [sheets, approvals, publications, sessions] = await Promise.all([
        MarkSheet.find({ subjectId: { $in: subjectIds } }).lean(),
        ResultApproval.find({ schoolId: req.user.schoolId, departmentId: d.courseId }).sort({ createdAt: -1 }).lean(),
        ResultPublication.find({ semesterId: { $in: semesterIds } }).sort({ version: -1 }).lean(),
        AttendanceSession.find({ subjectId: { $in: subjectIds } }).lean()
      ]);
      const today = new Date().toISOString().slice(0, 10);
      const rollnos = (await Student.find({ courseId: d.courseId }).select('rollno -_id').lean()).map((s) => s.rollno);
      const records = await Attendance.find({ rollno: { $in: rollnos } }).select('rollno status -_id').lean();
      const stats = {};
      records.forEach((r) => {
        stats[r.rollno] ||= { total: 0, present: 0 };
        stats[r.rollno].total++;
        if (r.status === 'Present') stats[r.rollno].present++;
      });
      const shortage = Object.values(stats).filter((s) => s.total && (s.present / s.total) * 100 < 75).length;
      return {
        departmentId: d.courseId,
        name: d.name,
        subjects: subjectIds.length,
        marksSubmitted: sheets.filter((s) => s.status === 'Submitted').length,
        classesConducted: sessions.filter((s) => s.status !== 'Cancelled').length,
        registersSubmitted: sessions.filter((s) => s.status === 'Submitted').length,
        pendingRegisters: sessions.filter((s) => new Date(s.attendanceDate).toISOString().slice(0, 10) === today && s.status === 'Scheduled').length,
        attendanceShortage: shortage,
        resultStatus: approvals[0]?.status || (publications.length ? 'Published' : 'Not submitted'),
        latestApproval: approvals[0] || null
      };
    }));
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load academic overview');
  }
}

export async function listResultApprovals(req, res) {
  try {
    await ensureView(req);
    const query = { schoolId: req.user.schoolId };
    if (req.query.status) query.status = req.query.status;
    res.json(await ResultApproval.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch result approvals');
  }
}

export async function decideResultApproval(req, res) {
  try {
    const { status, reason } = req.body;
    if (!['Approved', 'Returned'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    if (status === 'Returned' && !reason) return res.status(400).json({ message: 'A reason is required' });
    const doc = await ResultApproval.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Approval not found' });
    assertSchool(doc.schoolId, req.user.schoolId, 'Approval');
    const from = doc.status;

    if (status === 'Approved') {
      const scheme = await ResultScheme.findOneAndUpdate(
        { semesterId: doc.semesterId },
        { $set: { internalPublished: true, internalPublishedAt: new Date() } },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
      ).lean();
      const sheets = await MarkSheet.find({ semesterId: doc.semesterId, status: 'Submitted' }).lean();
      const students = await Student.find({ semesterId: doc.semesterId }).select('rollno name -_id').lean();
      const nameMap = Object.fromEntries(students.map((s) => [s.rollno, s.name]));
      const max = (scheme.components || defaultScheme(doc.semesterId).components).reduce((n, c) => n + c.max, 0);
      const rows = [];
      sheets.forEach((sheet) => (sheet.entries || []).forEach((entry) => {
        const scores = entry.scores ? Object.fromEntries(entry.scores) : {};
        const marks = Object.values(scores).reduce((n, v) => n + (Number(v) || 0), 0);
        const percentage = max ? Math.round((marks / max) * 1000) / 10 : 0;
        rows.push({
          rollno: entry.rollno, name: nameMap[entry.rollno] || entry.rollno,
          subjectId: sheet.subjectId, subjectName: sheet.subjectId,
          marks, max, percentage,
          grade: percentage >= 90 ? 'O' : percentage >= 80 ? 'A+' : percentage >= 70 ? 'A' : percentage >= 60 ? 'B+' : percentage >= 50 ? 'B' : percentage >= scheme.passPercent ? 'P' : 'F',
          passed: percentage >= scheme.passPercent && !entry.absent,
          absent: Boolean(entry.absent)
        });
      }));
      const prev = await ResultPublication.findOne({ semesterId: doc.semesterId }).lean();
      const saved = await storePublication({
        semesterId: doc.semesterId, scope: 'internal', publishedBy: req.user.identifier, rows,
        schemeSnapshot: { components: scheme.components, passPercent: scheme.passPercent }
      }, prev);
      // X2: students are told about their internal result.
      await notifyResultChanges(prev, saved, { createdBy: req.user.identifier, collegeId: req.collegeId || req.user?.collegeId || 'MAIN' });
    }

    doc.status = status;
    doc.reviewedBy = req.user.identifier;
    doc.reason = reason || '';
    doc.reviewedAt = new Date();
    await doc.save();
    await audit(req, status, 'ResultApproval', doc._id, from, status, reason, doc.departmentId);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not decide result approval');
  }
}

/* ---------------- Notices, reports, audit, permissions ---------------- */

export async function listNotices(req, res) {
  try {
    await ensureView(req);
    const rows = await DeanNotice.find({
      schoolId: req.user.schoolId,
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: new Date() } }]
    }).sort({ publishDate: -1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch notices');
  }
}

export async function createNotice(req, res) {
  try {
    const { title, content, audience = 'school', departments = [], publishDate, expiresAt } = req.body;
    if (!title || !content) return res.status(400).json({ message: 'title and content are required' });
    const ctx = await schoolContext(req);
    const invalid = (departments || []).filter((d) => !ctx.departmentIds.includes(d));
    if (invalid.length) return res.status(403).json({ message: 'Selected departments are outside your school' });
    const doc = await DeanNotice.create({
      schoolId: req.user.schoolId, title, content, audience, departments,
      publishDate: publishDate ? new Date(publishDate) : new Date(),
      expiresAt: expiresAt ? new Date(expiresAt) : undefined,
      createdBy: req.user.identifier
    });
    // Push into the existing notification bell for the relevant audience.
    const audiences = audience === 'school' ? ['all']
      : audience === 'hods' ? ['hod']
      : audience === 'faculty' ? ['faculty']
      : audience === 'students' ? ['student'] : [];
    const targets = audience === 'departments' ? departments : [{ courseId: '' }];
    for (const target of targets) {
      for (const role of audiences) {
        await Notification.create({
          title,
          message: content,
          audience: role,
          departmentId: target.courseId || '',
          collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
          createdBy: req.user.identifier
        });
      }
    }
    await audit(req, 'Published', 'DeanNotice', doc._id, '', 'Published', title);
    emitSync('notice.published', {
      all: audience === 'school',
      roles: audiences,
      departments: audience === 'departments' ? departments : [],
      schools: [doc.schoolId || req.user.schoolId]
    }, { resourceId: doc._id, version: 1 });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not publish notice');
  }
}

export async function permissionSettings(req, res) {
  try {
    let doc = await DeanPermission.findOne({ schoolId: req.user.schoolId }).lean();
    if (!doc) doc = await DeanPermission.create({ schoolId: req.user.schoolId });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not load permissions');
  }
}

export async function updatePermissionSettings(req, res) {
  try {
    const schoolId = req.user.role === 'admin'
      ? (req.body.schoolId || req.user.schoolId)
      : req.user.schoolId;
    if (!schoolId) return res.status(400).json({ message: 'schoolId is required' });
    const allowed = ['view', 'review', 'approve', 'forward', 'publish', 'export'];
    const data = {};
    allowed.forEach((key) => { if (req.body[key] !== undefined) data[key] = Boolean(req.body[key]); });
    const doc = await DeanPermission.findOneAndUpdate(
      { schoolId },
      { $set: { ...data, updatedBy: req.user.identifier } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update permissions');
  }
}

export async function auditHistory(req, res) {
  try {
    await ensureView(req);
    const query = { schoolId: req.user.schoolId };
    if (req.query.departmentId) query.departmentId = req.query.departmentId;
    if (req.query.entityType) query.entityType = req.query.entityType;
    const rows = await AuditLog.find(query).sort({ at: -1 }).limit(300).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch audit history');
  }
}

const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export async function exportReport(req, res) {
  try {
    const ctx = await schoolContext(req);
    const type = String(req.query.type || 'workload');
    const departmentId = String(req.query.departmentId || '');
    const departments = departmentId ? ctx.departments.filter((d) => d.courseId === departmentId) : ctx.departments;
    if (departmentId && !ctx.departmentIds.includes(departmentId)) {
      return res.status(403).json({ message: 'Department does not belong to your school' });
    }
    let header = [];
    let rows = [];

    if (type === 'workload') {
      header = ['Department', 'Faculty', 'ID', 'Classes', 'Scheduled', 'Delivered', 'Cancelled', 'Rescheduled',
        'Substitute', 'Makeup', 'Scheduled Hours', 'Delivered Hours', 'Attributed Hours', 'Utilisation %'];
      const settings = await getSettings();
      const dateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
      const to = validDate(req.query.to) ? String(req.query.to) : dateKey(new Date());
      const from = validDate(req.query.from) ? String(req.query.from)
        : dateKey(new Date(Date.now() - 6 * 86400000));
      const college = req.collegeId || req.user?.collegeId || 'MAIN';
      for (const d of departments) {
        const faculty = await Faculty.find({ departmentId: d.courseId }).select('facultyId name -_id').lean();
        const allocations = dedupeAllocations(await TeachingAllocation.find({ courseId: d.courseId, status: 'Approved' }).lean());
        const computed = await computeWorkload({
          collegeId: college,
          departmentIds: [d.courseId],
          facultyIds: faculty.map((f) => f.facultyId),
          from,
          to,
          settings
        });
        faculty.forEach((f) => {
          const w = workloadPublicRow(f.facultyId, f.name, computed.stats[f.facultyId], settings, { from, to });
          rows.push([
            d.name, f.name, f.facultyId,
            allocations.filter((a) => a.facultyId === f.facultyId).length,
            w.scheduled, w.delivered, w.cancelled, w.rescheduled, w.substitute, w.makeup,
            w.scheduledHours, w.deliveredHours, w.totalAttributedHours, w.utilisationPercent ?? ''
          ]);
        });
      }
    } else if (type === 'pending') {
      header = ['Type', 'Department', 'Status', 'Reason'];
      const [shared, resources, results] = await Promise.all([
        SharedFacultyRequest.find({ schoolId: req.user.schoolId }).lean(),
        ResourceRequest.find({ schoolId: req.user.schoolId }).lean(),
        ResultApproval.find({ schoolId: req.user.schoolId }).lean()
      ]);
      shared.forEach((r) => rows.push(['Shared faculty', r.fromDepartment, r.status, r.reason || '']));
      resources.forEach((r) => rows.push(['Resource', r.departmentId, r.status, r.title]));
      results.forEach((r) => rows.push(['Result', r.departmentId, r.status, r.semesterId]));
    } else if (type === 'attendance') {
      header = ['Department', 'Students', 'Faculty', 'Pending registers'];
      for (const d of departments) {
        rows.push([d.name, await Student.countDocuments({ courseId: d.courseId }), await Faculty.countDocuments({ departmentId: d.courseId }), '']);
      }
    } else if (type === 'resources') {
      header = ['Type', 'Department', 'Resource', 'Day', 'Time', 'Status'];
      const [bookings, resources] = await Promise.all([
        LabBooking.find({ schoolId: req.user.schoolId }).lean(),
        ResourceRequest.find({ schoolId: req.user.schoolId }).lean()
      ]);
      bookings.filter((b) => !departmentId || b.departmentId === departmentId).forEach((b) =>
        rows.push(['Lab booking', b.departmentId, b.labName, b.day, `${b.startTime}-${b.endTime}`, b.status]));
      resources.filter((r) => !departmentId || r.departmentId === departmentId).forEach((r) =>
        rows.push([r.type, r.departmentId, r.title, '', '', r.status]));
    } else if (type === 'results') {
      header = ['Department', 'Semester', 'Status', 'Version'];
      const approvals = await ResultApproval.find({ schoolId: req.user.schoolId }).lean();
      approvals.forEach((r) => rows.push([r.departmentId, r.semesterId, r.status, r.version]));
    }

    const columns = header.map((label, index) => ({ key: `c${index}`, label }));
    const records = rows.map((row) => Object.fromEntries(row.map((value, index) => [`c${index}`, value])));
    const csv = buildCsv({ columns, rows: records, bom: true });
    await audit(req, 'Exported', type, '', '', '', `rows=${rows.length}`, departmentId);
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('text/csv; charset=utf-8').attachment(`dean-${type}-${new Date().toISOString().slice(0, 10)}.csv`).send(csv);
  } catch (error) {
    sendError(res, error, 'Could not export report');
  }
}

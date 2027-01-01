import { endOfAcademicDay } from '../utils/academicTime.js';
import mongoose from 'mongoose';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Course from '../models/Course.js';
import Attendance from '../models/Attendance.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import ResultPublication from '../models/ResultPublication.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import LeaveRequest from '../models/LeaveRequest.js';
import CertificateRequest from '../models/CertificateRequest.js';
import { summarizeAttendance } from '../utils/attendance.js';
import { getSettings } from '../utils/settings.js';
import { sendError } from '../utils/crud.js';
import { buildSchedule, facultyResolver, DAY_KEYS, parseYmd, ymd } from '../utils/schedule.js';
import { attendanceFor, allowedAttendanceStatuses, attendanceStatusPolicy } from '../utils/attendancePolicy.js';
import { enrolledSubjects } from '../utils/enrolment.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import FeeComplaint from '../models/FeeComplaint.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';

export async function loadStudent(rollno, collegeId) {
  if (!rollno) return null;
  const query = { rollno };
  if (collegeId !== undefined) query.collegeId = collegeIdQuery(collegeId);
  const student = await Student.findOne(query).select('-password').lean();
  if (!student) return null;
  const [course, semester] = await Promise.all([
    Course.findOne({ courseId: student.courseId }).select('courseId name -_id').lean(),
    Semester.findOne({ semesterId: student.semesterId }).select('semesterId name courseId -_id').lean()
  ]);
  return { ...student, courseName: course?.name || '', semesterName: semester?.name || '' };
}

export const BLOCKED_STATUSES = ['Suspended', 'Withdrawn', 'Graduated', 'Detained'];

export function electiveWindow(semester) {
  const deadline = semester?.electiveDeadline ? new Date(semester.electiveDeadline) : null;
  // End of the deadline day in the college time zone (B18).
  const end = deadline ? endOfAcademicDay(deadline) : null;
  const open = Boolean(semester?.electiveSelectionOpen) && (!end || Date.now() <= end);
  return { enabled: Boolean(semester?.electiveSelectionOpen), open, deadline };
}

// Every semester the student has a record in: current, earlier placements and
// semesters derived from attendance or published results.
export async function studentSemesters(student) {
  const ids = new Set([student.semesterId, ...(student.semesterHistory || []).map((h) => h.semesterId)].filter(Boolean));
  const [attended, published] = await Promise.all([
    Attendance.distinct('subjectId', { rollno: student.rollno }),
    ResultPublication.distinct('semesterId', { 'rows.rollno': student.rollno })
  ]);
  published.forEach((id) => id && ids.add(id));
  if (attended.length) {
    (await Subject.distinct('semesterId', { subjectId: { $in: attended } })).forEach((id) => id && ids.add(id));
  }
  const semesters = await Semester.find({ semesterId: { $in: [...ids] } }).select('semesterId name -_id').lean();
  const names = Object.fromEntries(semesters.map((s) => [s.semesterId, s.name]));
  return [...ids]
    .map((id) => ({ semesterId: id, name: names[id] || id, current: id === student.semesterId }))
    .sort((a, b) => Number(b.current) - Number(a.current) || a.semesterId.localeCompare(b.semesterId));
}

// The section / lab group the student had in a given semester.
export function placementFor(student, semesterId) {
  const context = {
    batch: student.batchId || student.admissionBatch || '',
    programmeId: student.programmeApprovalId || ''
  };
  if (!semesterId || semesterId === student.semesterId) {
    return { semesterId: student.semesterId, section: student.section || '', labGroup: student.labGroup || '', ...context, current: true };
  }
  const past = [...(student.semesterHistory || [])].reverse().find((h) => h.semesterId === semesterId);
  return { semesterId, section: past?.section || '', labGroup: past?.labGroup || '', ...context, current: false };
}

// GET /api/student/subjects?semesterId=
export async function mySubjects(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const semesters = await studentSemesters(student);
    const requested = String(req.query.semesterId || '') || student.semesterId;
    if (!requested || !semesters.some((s) => s.semesterId === requested)) {
      return res.status(404).json({ message: 'No academic record for this semester' });
    }
    const placement = placementFor(student, requested);

    const [semesterDoc, allSubjects, registrations, settings] = await Promise.all([
      Semester.findOne({ semesterId: requested }).lean(),
      Subject.find({ semesterId: requested }).sort({ subjectId: 1 }).lean(),
      ElectiveRegistration.find({ rollno: student.rollno, semesterId: requested }).lean(),
      getSettings()
    ]);
    const allIds = allSubjects.map((s) => s.subjectId);
    const records = await Attendance.find({ rollno: student.rollno, subjectId: { $in: allIds } }).lean();
    const attendedIds = new Set(records.map((r) => r.subjectId));
    const approved = new Set(registrations.filter((r) => r.status === 'Approved').map((r) => r.subjectId));

    // Core subjects always; electives only when registered (or attended, for older records).
    const subjects = allSubjects.filter(
      (s) => s.type !== 'Elective' || approved.has(s.subjectId) || attendedIds.has(s.subjectId)
    );
    const ids = subjects.map((s) => s.subjectId);

    const [resolve, schedule] = await Promise.all([
      facultyResolver(ids, requested, req.collegeId),
      placement.current ? buildSchedule(placement, { days: 1, collegeId: req.collegeId, rollno: student.rollno }) : Promise.resolve(null)
    ]);
    const { summary: attendance } = (await attendanceFor(
      [{ ...student, section: placement.section, labGroup: placement.labGroup }], () => subjects, settings
    ))[student.rollno];
    const aMap = Object.fromEntries(attendance.subjects.map((a) => [a.subjectId, a]));

    const rows = subjects.map((s) => {
      const lab = s.type === 'Lab';
      const faculty = resolve({ subjectId: s.subjectId, section: placement.section, labGroup: lab ? placement.labGroup : '' });
      const slots = schedule ? schedule.weekly.filter((slot) => slot.subjectId === s.subjectId) : [];
      return {
        _id: s._id,
        subjectId: s.subjectId,
        name: s.name,
        type: s.type || 'Theory',
        credits: s.credits || 0,
        syllabusUrl: s.syllabusUrl || '',
        semesterId: requested,
        semesterName: semesterDoc?.name || requested,
        faculty,
        weeklyClasses: slots.length,
        sessions: slots.map((slot) => ({
          day: slot.day, time: slot.time, room: slot.room, classType: slot.classType, labGroup: slot.labGroup
        })),
        timetablePending: Boolean(schedule) && !slots.length,
        attendance: aMap[s.subjectId]
      };
    });

    const allMap = Object.fromEntries(allSubjects.map((s) => [s.subjectId, s]));
    res.json({
      student: {
        rollno: student.rollno,
        name: student.name,
        courseName: student.courseName,
        semesterName: student.semesterName,
        semesterId: student.semesterId
      },
      semester: {
        semesterId: requested,
        name: semesterDoc?.name || requested,
        current: placement.current,
        section: placement.section,
        labGroup: placement.labGroup
      },
      semesters,
      timetablePublished: schedule ? schedule.published : null,
      totalCredits: rows.reduce((n, s) => n + (s.credits || 0), 0),
      subjects: rows,
      electiveRequests: registrations
        .filter((r) => r.status !== 'Approved')
        .map((r) => ({
          _id: r._id, subjectId: r.subjectId, name: allMap[r.subjectId]?.name || r.subjectId, status: r.status, remark: r.remark
        }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load subjects');
  }
}

/* ---------------- Electives ---------------- */

// GET /api/student/electives
export async function myElectives(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const [semester, options, registrations] = await Promise.all([
      Semester.findOne({ semesterId: student.semesterId }).lean(),
      Subject.find({ semesterId: student.semesterId, type: 'Elective' }).sort({ electiveGroup: 1, subjectId: 1 }).lean(),
      ElectiveRegistration.find({ rollno: student.rollno, semesterId: student.semesterId }).lean()
    ]);
    const regMap = Object.fromEntries(registrations.map((r) => [r.subjectId, r]));
    const groups = {};
    options.forEach((s) => {
      const reg = regMap[s.subjectId];
      (groups[s.electiveGroup || 'Elective'] ||= []).push({
        subjectId: s.subjectId,
        name: s.name,
        credits: s.credits || 0,
        syllabusUrl: s.syllabusUrl || '',
        registration: reg ? { _id: reg._id, status: reg.status, remark: reg.remark } : null
      });
    });
    res.json({
      ...electiveWindow(semester),
      blocked: BLOCKED_STATUSES.includes(student.enrolmentStatus),
      semesterName: student.semesterName,
      groups: Object.entries(groups).map(([name, subjects]) => ({ name, subjects }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load electives');
  }
}

// POST /api/student/electives { subjectId }
export async function chooseElective(req, res) {
  try {
    const student = await Student.findOne({ rollno: req.user.identifier }).lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (BLOCKED_STATUSES.includes(student.enrolmentStatus)) {
      return res.status(403).json({ message: `Elective selection is not available while your enrolment is ${student.enrolmentStatus}` });
    }
    const subject = await Subject.findOne({
      subjectId: String(req.body.subjectId || ''), semesterId: student.semesterId, type: 'Elective'
    }).lean();
    if (!subject) return res.status(404).json({ message: 'This elective is not offered for your semester' });
    const semester = await Semester.findOne({ semesterId: student.semesterId }).lean();
    if (!electiveWindow(semester).open) {
      return res.status(403).json({ message: 'Elective selection is closed for your semester' });
    }

    const group = subject.electiveGroup || '';
    const groupIds = (await Subject.find({ semesterId: student.semesterId, type: 'Elective', electiveGroup: group })
      .select('subjectId -_id').lean()).map((s) => s.subjectId);
    const existing = await ElectiveRegistration.find({ rollno: student.rollno, subjectId: { $in: groupIds } }).lean();
    if (existing.some((r) => r.status === 'Approved')) {
      return res.status(409).json({ message: 'An elective in this group is already approved. Contact the department to change it.' });
    }
    const same = existing.find((r) => r.subjectId === subject.subjectId);
    if (same?.status === 'Rejected') {
      return res.status(409).json({ message: 'This choice was rejected. Please pick another elective.' });
    }
    if (same?.status === 'Pending') return res.json(same);

    // Only one pending choice per group.
    await ElectiveRegistration.deleteMany({ rollno: student.rollno, subjectId: { $in: groupIds }, status: 'Pending' });
    const doc = await ElectiveRegistration.create({
      rollno: student.rollno,
      courseId: student.courseId,
      semesterId: student.semesterId,
      subjectId: subject.subjectId,
      electiveGroup: group
    });
    res.status(201).json(doc);
  } catch (error) {
    if (error?.code === 11000 && String(error.message).includes('one_pending_elective_per_group')) {
      return res.status(409).json({ message: 'Another choice for this group was just saved. Reload the page to see it.', code: 'DUPLICATE_CHOICE' });
    }
    sendError(res, error, 'Could not save your elective choice');
  }
}

// DELETE /api/student/electives/:id — withdraw a pending choice before the deadline
export async function withdrawElective(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Choice not found' });
    const doc = await ElectiveRegistration.findOne({ _id: req.params.id, rollno: req.user.identifier }).lean();
    if (!doc) return res.status(404).json({ message: 'Choice not found' });
    if (doc.status !== 'Pending') return res.status(409).json({ message: 'Only pending choices can be withdrawn' });
    const semester = await Semester.findOne({ semesterId: doc.semesterId }).lean();
    if (!electiveWindow(semester).open) return res.status(403).json({ message: 'Elective selection is closed' });
    await ElectiveRegistration.deleteOne({ _id: doc._id });
    res.json({ message: 'Choice withdrawn' });
  } catch (error) {
    sendError(res, error, 'Could not withdraw choice');
  }
}

/* ---------------- Timetable ---------------- */

// GET /api/student/timetable?from=YYYY-MM-DD&days=7
export async function myTimetable(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const from = parseYmd(req.query.from) || new Date();
    const days = Math.min(42, Math.max(1, Number(req.query.days) || 7));
    const schedule = await buildSchedule(placementFor(student, student.semesterId), { from, days, collegeId: req.collegeId, rollno: student.rollno });
    const now = new Date();
    res.json({
      ...schedule,
      today: DAY_KEYS[now.getDay()],
      todayDate: ymd(now),
      placement: {
        semesterId: student.semesterId,
        semesterName: student.semesterName,
        section: student.section || '',
        labGroup: student.labGroup || ''
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load your timetable');
  }
}

// GET /api/student/attendance — date-wise register + subject-wise summary under the college policy.
export async function myAttendance(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const [subjects, settings] = await Promise.all([enrolledSubjects(student), getSettings()]);
    const { summary, records } = (await attendanceFor([student], () => subjects, settings))[student.rollno];
    const names = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
    const corrections = await AttendanceCorrection.find({ rollno: student.rollno, raisedBy: 'student' })
      .sort({ createdAt: -1 }).lean();

    res.json({
      ...summary,
      policy: {
        lockDays: settings.attendanceLockDays ?? 3,
        odCountsAsPresent: settings.odCountsAsPresent !== false,
        leaveExcluded: Boolean(settings.leaveExcludedFromAttendance),
        enrolledOn: student.enrolledOn || null,
        allowedStatuses: allowedAttendanceStatuses(settings),
        lateWeight: attendanceStatusPolicy(settings).lateWeight,
        excusedPolicy: attendanceStatusPolicy(settings).excusedPolicy,
        studentCorrections: settings.attendanceStudentCorrections !== false,
        correctionWindowDays: settings.attendanceCorrectionWindowDays ?? null
      },
      records: records.map((r) => ({ ...r, subjectName: names[r.subjectId] || r.subjectId })),
      corrections: corrections.map((c) => ({
        _id: c._id,
        attendanceId: c.attendanceId,
        date: new Date(c.attendanceDate).toISOString().slice(0, 10),
        subjectId: c.subjectId,
        subjectName: names[c.subjectId] || c.subjectId,
        oldStatus: c.oldStatus,
        newStatus: c.newStatus,
        reason: c.reason,
        evidence: c.evidence || '',
        status: c.status,
        stage: c.stage,
        returnReason: c.returnReason || '',
        facultyName: c.facultyName,
        facultyRemark: c.facultyRemark,
        remark: c.remark,
        createdAt: c.createdAt,
        reviewedAt: c.reviewedAt
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load attendance');
  }
}

// "My Requests": every request the logged-in student has raised, in one list.
// Each source is filtered by the student's own identity from the token.
const PROFILE_FIELD_LABEL = {
  name: 'Official name correction',
  dob: 'Date of birth correction',
  photo: 'ID / admit-card photo change',
  academicRecord: 'Academic record correction'
};

// Routing: who is responsible for the next action on each request kind.
const NEXT_ROLE = {
  profile: 'Department office',
  leave: 'HOD / Admin',
  certificate: 'Department office',
  elective: 'Head of Department',
  fee: 'Accounts Office',
  admitCard: 'Exam Cell',
  revaluation: 'Exam Cell',
  document: 'Exam Cell',
  transport: 'Transport Office',
  hostel: 'Hostel Office',
  placement: 'Placement Cell',
  project: 'Project guide',
  payment: 'Accounts Office'
};

// Where a request stands, whatever words its own model uses. "returned" means
// it came back to the student for action; it is neither open nor decided.
const OPEN_STATUSES = ['pending', 'open', 'in review', 'under review', 'applied', 'shortlisted', 'interview', 'submitted', 'initiated'];
const requestState = (status) => {
  const s = String(status || '').toLowerCase();
  if (s === 'returned') return 'returned';
  return OPEN_STATUSES.includes(s) ? 'open' : 'decided';
};

export async function collectRequests(user) {
  const [
    profile, leave, certificates, electives, admissionCorrections, revaluations
  ] = await Promise.all([
    ProfileChangeRequest.find({ userId: user.id, role: 'student' }).sort({ createdAt: -1 }).lean(),
    LeaveRequest.find({ applicantId: user.identifier, role: 'student' }).sort({ createdAt: -1 }).lean(),
    CertificateRequest.find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean(),
    ElectiveRegistration.find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean(),
    (await import('../models/AdmitCardCorrection.js')).default.find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean(),
    (await import('../models/RevaluationRequest.js')).default.find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean()
  ]);
  const attendanceRequests = await AttendanceCorrection.find({ rollno: user.identifier, raisedBy: 'student' })
    .sort({ createdAt: -1 }).lean();
  const feeComplaints = await FeeComplaint.find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean();
  const documentComplaints = await (await import('../models/DocumentComplaint.js')).default
    .find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean();
  const DOC_LABEL = { admitCard: 'Admit card', result: 'Result' };
  const load = async (name) => (await import(`../models/${name}.js`)).default;
  const [TransportPass, HostelComplaint, PlacementApplication, PlacementDrive, ProjectSubmission, Project, FeePayment] = await Promise.all(
    ['TransportPass', 'HostelComplaint', 'PlacementApplication', 'PlacementDrive', 'ProjectSubmission', 'Project', 'FeePayment'].map(load)
  );
  const [passes, hostelComplaints, applications, submissions, offlineClaims] = await Promise.all([
    TransportPass.find({ memberId: user.identifier, memberRole: 'student' }).sort({ createdAt: -1 }).lean(),
    HostelComplaint.find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean(),
    PlacementApplication.find({ rollno: user.identifier }).sort({ createdAt: -1 }).lean(),
    ProjectSubmission.find({ submittedBy: user.identifier }).sort({ createdAt: -1 }).lean(),
    FeePayment.find({ rollno: user.identifier, source: 'offline', recordedBy: user.identifier }).sort({ createdAt: -1 }).lean()
  ]);
  const [drives, projects] = await Promise.all([
    PlacementDrive.find({ driveId: { $in: applications.map((a) => a.driveId) } }).select('driveId company role -_id').lean(),
    Project.find({ projectId: { $in: submissions.map((x) => x.projectId) } }).select('projectId title -_id').lean()
  ]);
  const driveName = Object.fromEntries(drives.map((d) => [d.driveId, `${d.company} · ${d.role}`]));
  const projectName = Object.fromEntries(projects.map((x) => [x.projectId, x.title]));
  const PASS_STATUS = { Pending: 'pending', Active: 'approved', Expired: 'expired', Rejected: 'rejected' };
  const PAYMENT_STATUS = { Pending: 'pending', Success: 'verified', Failed: 'rejected', Initiated: 'pending' };
  const threads = await (await import('../models/RequestThread.js')).default.find({ rollno: user.identifier }).lean();
  const threadMap = Object.fromEntries(threads.map((t) => [`${t.kind}:${t.reference}`, t.messages || []]));
  const FEE_STATUS = { Open: 'pending', 'In review': 'pending', Resolved: 'resolved', Rejected: 'rejected' };
  const electiveNames = Object.fromEntries(
    (await Subject.find({ subjectId: { $in: electives.map((e) => e.subjectId) } }).select('subjectId name -_id').lean())
      .map((s) => [s.subjectId, s.name])
  );
  const norm = (status) => String(status || '').toLowerCase();
  const open = (status) => ['pending', 'in review', 'open', 'under review'].includes(norm(status));
  const ref = (prefix, id) => `${prefix}-${String(id).slice(-6).toUpperCase()}`;

  // decision history from an existing history array, or built from the decision fields
  const history = (r, fallback) => Array.isArray(r.history) && r.history.length
    ? r.history.map((h) => ({
      action: h.action || '', reason: h.reason || '', user: h.user || r.reviewedBy || '',
      comment: h.remark || h.reason || '', at: h.at || r.reviewedAt || r.createdAt
    }))
    : (r.reviewedAt || r.handledAt || ['Resolved', 'Rejected', 'Approved'].includes(r.status)
      ? [{
        action: `Decision: ${r.status}`,
        reason: '',
        user: r.reviewedBy || r.handledBy || '',
        comment: r.reviewNote || r.remark || r.response || '',
        at: r.reviewedAt || r.handledAt || r.updatedAt || r.createdAt
      }]
      : []);

  // The short reference is for people; threadRef is what the thread API
  // resolves (prefix + full record id for id-based kinds).
  const THREAD_PREFIX = { leave: 'LV', certificate: 'CR', attendance: 'AC', elective: 'EL', revaluation: 'RV' };
  const row = (base) => {
    const threadRef = base.threadRef || (THREAD_PREFIX[base.kind] ? `${THREAD_PREFIX[base.kind]}-${base.id}` : base.reference);
    return {
      ...base,
      threadRef,
      state: requestState(base.status),
      thread: threadMap[`${base.kind}:${threadRef}`] || threadMap[`${base.kind}:${base.reference}`] || [],
      history: base.history || []
    };
  };

  return [
    ...profile.map((r) => row({
      id: r._id,
      kind: 'profile',
      reference: r.reference || ref('PCR', r._id),
      threadRef: r.reference || `PCR-${r._id}`,
      title: PROFILE_FIELD_LABEL[r.field] || `Profile change: ${r.field}`,
      detail: r.field === 'photo' ? 'New photo submitted' : `${r.currentValue || '—'} → ${r.requestedValue}`,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: open(r.status) ? NEXT_ROLE.profile : '',
      reviewer: r.reviewedBy || '',
      comment: r.reviewNote || '',
      decidedAt: r.reviewedAt || null,
      history: history(r),
      link: '/student/profile#corrections'
    })),
    ...leave.map((r) => row({
      id: r._id,
      kind: 'leave',
      reference: ref('LV', r._id),
      title: `${r.type} request`,
      detail: `${new Date(r.fromDate).toLocaleDateString('en-IN')} – ${new Date(r.toDate).toLocaleDateString('en-IN')}`,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: open(r.status) ? NEXT_ROLE.leave : '',
      reviewer: r.reviewedBy || '',
      comment: r.remark || '',
      decidedAt: r.reviewedAt || null,
      history: history(r),
      link: '/student/leave'
    })),
    ...certificates.map((r) => row({
      id: r._id,
      kind: 'certificate',
      reference: ref('CR', r._id),
      title: r.type,
      detail: r.purpose || '',
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: open(r.status) ? NEXT_ROLE.certificate : '',
      reviewer: r.reviewedBy || '',
      comment: r.remark || '',
      decidedAt: r.reviewedAt || r.issuedAt || null,
      history: history(r),
      link: '/student/certificates'
    })),
    ...attendanceRequests.map((r) => row({
      id: r._id,
      kind: 'attendance',
      reference: ref('AC', r._id),
      title: `Attendance correction · ${r.subjectId}`,
      detail: `${new Date(r.attendanceDate).toISOString().slice(0, 10)}: ${r.oldStatus} → ${r.newStatus}`,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: open(r.status) ? (r.stage === 'Faculty' ? `Faculty (${r.facultyName || r.facultyId})` : 'Head of Department') : '',
      reviewer: r.reviewedBy || '',
      comment: r.remark || r.facultyRemark || '',
      decidedAt: r.reviewedAt || null,
      history: history(r),
      link: '/student/attendance#corrections'
    })),
    ...electives.map((r) => row({
      id: r._id,
      kind: 'elective',
      reference: ref('EL', r._id),
      title: `Elective: ${electiveNames[r.subjectId] || r.subjectId}`,
      detail: `${r.subjectId}${r.electiveGroup ? ` · ${r.electiveGroup}` : ''}`,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: open(r.status) ? NEXT_ROLE.elective : '',
      reviewer: r.reviewedBy || '',
      comment: r.remark || '',
      decidedAt: r.reviewedAt || null,
      history: history(r),
      link: '/student/subjects#electives'
    })),
    ...feeComplaints.map((r) => row({
      id: r._id,
      kind: 'fee',
      reference: r.reference,
      title: `Fee complaint: ${r.type}`,
      detail: `${r.transactionRef ? `Ref ${r.transactionRef} · ` : ''}${r.description}`,
      status: FEE_STATUS[r.status] || norm(r.status),
      submittedAt: r.createdAt,
      nextRole: ['Open', 'In review'].includes(r.status) ? `${NEXT_ROLE.fee}${r.status === 'In review' ? ' (in review)' : ''}` : '',
      reviewer: r.handledBy || '',
      comment: r.response || '',
      decidedAt: ['Resolved', 'Rejected'].includes(r.status) ? r.handledAt : null,
      history: history(r),
      link: '/student/fees#complaints'
    })),
    ...admissionCorrections.map((r) => row({
      id: r._id,
      kind: 'admitCard',
      reference: r.reference,
      title: `Admit card correction · ${r.field}`,
      detail: `${r.currentValue || '—'} → ${r.requestedValue || '—'}${r.reason ? ` · ${r.reason}` : ''}`,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: open(r.status) ? NEXT_ROLE.admitCard : '',
      reviewer: r.reviewedBy || '',
      comment: r.remark || '',
      decidedAt: r.reviewedAt || null,
      history: history(r),
      // X16: open the correction's own session, not the default one.
      link: r.sessionId
        ? `/student/exams?sessionId=${encodeURIComponent(r.sessionId)}&tab=requests`
        : '/student/exams?tab=requests'
    })),
    ...revaluations.map((r) => row({
      id: r._id,
      kind: 'revaluation',
      reference: ref('RV', r._id),
      title: `Marks review · ${r.subjectId}`,
      detail: `${r.reason}${r.components?.length ? ` · ${r.components.join(', ')}` : ''}`,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: open(r.status) ? NEXT_ROLE.revaluation : '',
      reviewer: r.reviewedBy || '',
      comment: r.remark || '',
      decidedAt: r.reviewedAt || null,
      history: history(r),
      link: '/student/results'
    })),
    ...documentComplaints.map((r) => row({
      id: r._id,
      kind: 'document',
      reference: r.reference,
      title: `${DOC_LABEL[r.kind] || r.kind} download issue`,
      detail: `${[r.semesterId, r.sessionId].filter(Boolean).join(' · ')}${r.semesterId || r.sessionId ? ' · ' : ''}${r.description}`,
      status: FEE_STATUS[r.status] || norm(r.status),
      submittedAt: r.createdAt,
      nextRole: ['Open', 'In review'].includes(r.status) ? `${NEXT_ROLE.document}${r.status === 'In review' ? ' (in review)' : ''}` : '',
      reviewer: r.handledBy || '',
      comment: r.response || '',
      decidedAt: ['Resolved', 'Rejected'].includes(r.status) ? r.handledAt : null,
      history: history(r),
      link: '/student/service-authority'
    })),
    ...passes.map((r) => row({
      id: r._id,
      kind: 'transport',
      reference: ref('TP', r._id),
      title: `Bus pass · ${r.busNo}`,
      detail: `${r.routeName || ''}${r.fee ? ` · Fee ${r.fee}` : ''} · until ${new Date(r.endDate).toLocaleDateString('en-IN')}`,
      status: PASS_STATUS[r.status] || norm(r.status),
      submittedAt: r.createdAt,
      nextRole: r.status === 'Pending' ? NEXT_ROLE.transport : '',
      reviewer: r.decidedBy || '',
      comment: r.remark || '',
      decidedAt: r.decidedAt || null,
      link: '/student/transport'
    })),
    ...hostelComplaints.map((r) => row({
      id: r._id,
      kind: 'hostel',
      reference: ref('HC', r._id),
      title: `Hostel complaint · ${r.type}`,
      detail: `${r.roomNo ? `Room ${r.roomNo} · ` : ''}${r.description}`,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: r.status === 'Open' ? NEXT_ROLE.hostel : '',
      reviewer: '',
      comment: r.remark || '',
      decidedAt: r.status === 'Resolved' ? r.updatedAt : null,
      link: '/student/hostel'
    })),
    ...applications.map((r) => row({
      id: r._id,
      kind: 'placement',
      reference: ref('PL', r._id),
      title: `Placement application · ${driveName[r.driveId] || r.driveId}`,
      detail: r.driveId,
      status: norm(r.status),
      submittedAt: r.appliedAt || r.createdAt,
      nextRole: requestState(r.status) === 'open' ? NEXT_ROLE.placement : '',
      reviewer: '',
      comment: r.remark || '',
      decidedAt: requestState(r.status) === 'decided' ? r.updatedAt : null,
      link: '/student/placements'
    })),
    ...submissions.map((r) => row({
      id: r._id,
      kind: 'project',
      reference: ref('PS', r._id),
      title: `Project submission · ${projectName[r.projectId] || r.projectId}`,
      detail: r.milestoneTitle,
      status: norm(r.status),
      submittedAt: r.createdAt,
      nextRole: r.status === 'Submitted' ? NEXT_ROLE.project : '',
      reviewer: r.reviewedBy || '',
      comment: r.feedback || '',
      decidedAt: r.reviewedAt || null,
      link: '/student/projects'
    })),
    ...offlineClaims.map((r) => row({
      id: r._id,
      kind: 'payment',
      reference: r.attemptRef || ref('PAY', r._id),
      title: `Offline fee payment · ${r.mode}`,
      detail: `Amount ${r.amount}${r.reference ? ` · Ref ${r.reference}` : ''}`,
      status: PAYMENT_STATUS[r.status] || norm(r.status),
      submittedAt: r.createdAt,
      nextRole: r.status === 'Pending' ? NEXT_ROLE.payment : '',
      reviewer: r.verifiedBy || '',
      comment: r.failureReason || r.note || '',
      decidedAt: r.verifiedAt || null,
      link: '/student/fees'
    }))
  ].sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
}

export async function myRequests(req, res) {
  try {
    res.json(await collectRequests(req.user));
  } catch (error) {
    sendError(res, error, 'Could not fetch your requests');
  }
}

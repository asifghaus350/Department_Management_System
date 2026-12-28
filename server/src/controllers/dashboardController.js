import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Course from '../models/Course.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import FacultySubject from '../models/FacultySubject.js';
import Timetable from '../models/Timetable.js';
import Attendance from '../models/Attendance.js';
import Announcement from '../models/Announcement.js';
import Assignment from '../models/Assignment.js';
import FacultyAssignment from '../models/FacultyAssignment.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Notification from '../models/Notification.js';
import Event from '../models/Event.js';
import LeaveRequest from '../models/LeaveRequest.js';
import Exam from '../models/Exam.js';
import MarkSheet from '../models/MarkSheet.js';
import MarkSheetReview from '../models/MarkSheetReview.js';
import SharedFacultyRequest from '../models/SharedFacultyRequest.js';
import CertificateRequest from '../models/CertificateRequest.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import { summarizeAttendance } from '../utils/attendance.js';
import { sendError } from '../utils/crud.js';
import { feeStatusFor } from '../utils/fees.js';
import { getSettings } from '../utils/settings.js';
import { activeAllocations } from '../services/teachingScope.js';
import { buildFacultySchedule, facultyWorkloadBreakdown, effectiveChangeFilter, ymd } from '../services/effectiveTimetable.js';
import TimetableChange from '../models/TimetableChange.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';

const DAY_ORDER = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const dayName = () => new Date().toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase();

export async function adminDashboard(req, res) {
  try {
    const [students, faculty, courses, semesters, subjects, slots, announcements, assignments] =
      await Promise.all([
        Student.countDocuments(),
        Faculty.countDocuments(),
        Course.countDocuments(),
        Semester.countDocuments(),
        Subject.countDocuments(),
        Timetable.countDocuments({ collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId) }),
        Announcement.countDocuments({ collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId) }),
        Assignment.countDocuments()
      ]);
    const admin = await Admin.findOne({ username: req.user.identifier })
      .select('collegeId collegeName name -_id').lean();
    const [recentStudents, recentFaculty, recentAnnouncements] = await Promise.all([
      Student.find().select('rollno name courseId semesterId -_id').sort({ createdAt: -1 }).limit(5).lean(),
      Faculty.find().select('facultyId name qualification -_id').sort({ createdAt: -1 }).limit(5).lean(),
      Announcement.find({ collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId) }).sort({ date: -1 }).limit(5).lean()
    ]);
    res.json({
      stats: { students, faculty, courses, semesters, subjects, slots, announcements, assignments },
      college: {
        id: admin?.collegeId || req.user.collegeId || 'MAIN',
        name: admin?.collegeName || 'College',
        admin: admin?.name || req.user.name || 'College Admin'
      },
      recentStudents,
      recentFaculty,
      announcements: recentAnnouncements
    });
  } catch (error) {
    sendError(res, error, 'Could not load dashboard');
  }
}

export async function facultyDashboard(req, res) {
  try {
    const faculty = await Faculty.findOne({ facultyId: req.user.identifier })
      .select('-password')
      .lean();
    if (!faculty) return res.status(404).json({ message: 'Faculty not found' });

    // Authoritative source: approved, currently effective teaching allocations.
    const allocations = await activeAllocations(faculty.facultyId);
    const subjectIds = [...new Set(allocations.map((a) => a.subjectId))];
    const [subjects, slots, assignments, sessions] = await Promise.all([
      Subject.find({ subjectId: { $in: subjectIds } }).lean(),
      Timetable.find({
        subjectId: { $in: subjectIds },
        status: 'Approved',
        publishedAt: { $ne: null },
        collegeId: collegeIdQuery(faculty.collegeId)
      }).lean(),
      FacultyAssignment.find({ createdBy: faculty.facultyId }).sort({ createdAt: -1 }).limit(5).lean(),
      Attendance.countDocuments({ facultyId: faculty.facultyId })
    ]);
    const names = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
    slots.sort(
      (a, b) => DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day) || a.time.localeCompare(b.time)
    );

    const allocationIds = allocations.map((a) => String(a._id));
    const markSheets = await MarkSheet.find({
      $or: [{ facultyId: faculty.facultyId }, { allocationId: { $in: allocationIds } }]
    }).select('subjectId status section labGroup batch allocationId submittedAt -_id').lean();
    const marksSummary = {
      total: markSheets.length,
      notStarted: Math.max(0, subjects.length - markSheets.length),
      draft: markSheets.filter((s) => s.status === 'Draft').length,
      submitted: markSheets.filter((s) => s.status === 'Submitted').length
    };

    // Effective timetable + workload breakdown from the central resolver:
    // approved occurrence changes (substitute/makeup/cancel/reschedule) are
    // reflected without modifying the permanent allocation.
    const assignedChanges = await TimetableChange.find({
      substituteFacultyId: faculty.facultyId,
      collegeId: collegeIdQuery(faculty.collegeId),
      $and: [effectiveChangeFilter()]
    }).select('slotId').lean();
    const slotIds = [...new Set([...slots.map((s) => String(s._id)), ...assignedChanges.map((c) => String(c.slotId))])]
      .filter((id) => /^[a-f0-9]{24}$/i.test(id));
    const now = new Date();
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const schedule = slotIds.length
      ? await buildFacultySchedule({
        facultyId: faculty.facultyId, from: start, days: 7,
        collegeId: req.collegeId || faculty.collegeId || 'MAIN', slotIds
      })
      : { sessions: [] };
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    const breakdown = await facultyWorkloadBreakdown({
      collegeId: req.collegeId || faculty.collegeId || 'MAIN',
      facultyIds: [faculty.facultyId],
      from: ymd(weekStart),
      to: ymd(weekEnd)
    });
    const workload = {
      allocated: allocations.length,
      scheduled: 0, delivered: 0, cancelled: 0, rescheduled: 0, substitute: 0, makeup: 0,
      ...(breakdown[faculty.facultyId] || {})
    };
    workload.allocated = allocations.length;
    const todayKey = ymd(now);
    const effectiveSessions = (schedule.sessions || []).map((s) => ({
      ...s,
      subjectName: names[s.subjectId] || s.subjectName || s.subjectId
    }));
    res.json({
      faculty,
      subjects: subjects.map((s) => ({ ...s, courseId: allocations.find((a) => a.subjectId === s.subjectId)?.courseId })),
      timetable: slots.map((s) => ({ ...s, subjectName: names[s.subjectId] || s.subjectId })),
      effectiveTimetable: effectiveSessions,
      todaySessions: effectiveSessions.filter((s) => s.date === todayKey),
      workload,
      assignments,
      markSheets,
      marksSummary,
      stats: {
        subjects: subjects.length, sessions, slots: slots.length,
        upcomingClasses: effectiveSessions.filter((s) => !['Cancelled', 'Rescheduled'].includes(s.status)).length,
        todayClasses: effectiveSessions.filter((s) => s.date === todayKey && !['Cancelled', 'Rescheduled'].includes(s.status)).length,
        ...marksSummary
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load dashboard');
  }
}

const notificationQuery = (user) => {
  const query = { $or: [{ audience: 'all' }, { audience: user.role }] };
  if (user.departmentId) query.$or.push({ departmentId: user.departmentId });
  query.collegeId = collegeIdQuery(user.collegeId);
  return query;
};

export async function hodDashboard(req, res) {
  try {
    const { departmentId, isActing } = req.authority;
    const collegeId = collegeIdQuery(req.collegeId ?? req.user.collegeId);
    const hod = isActing
      ? { hodId: req.user.identifier, name: req.user.name, departmentId }
      : await Hod.findOne({ hodId: req.user.identifier, collegeId }).select('-password').lean();
    if (!hod) return res.status(404).json({ message: 'HOD not found' });

    const semesters = await Semester.find({ courseId: departmentId }).select('semesterId name -_id').lean();
    const semesterIds = semesters.map((s) => s.semesterId);
    const todayDate = new Date();
    todayDate.setUTCHours(0, 0, 0, 0);

    const [department, students, faculty, subjects, events, notifications, leaves, deptStudents] =
      await Promise.all([
        Course.findOne({ courseId: departmentId, collegeId }).lean(),
        Student.find({ courseId: departmentId, collegeId }).select('rollno name semesterId -_id').sort({ createdAt: -1 }).limit(5).lean(),
        Faculty.find({ departmentId, collegeId }).select('facultyId name qualification -_id').sort({ createdAt: -1 }).limit(5).lean(),
        Subject.find({ semesterId: { $in: semesterIds } }).lean(),
        Event.find({ collegeId, $or: [{ audience: 'all' }, { departmentId }], date: { $gte: todayDate } }).sort({ date: 1 }).limit(5).lean(),
        Notification.find(notificationQuery(req.user)).sort({ createdAt: -1 }).limit(6).lean(),
        LeaveRequest.find({ departmentId, status: 'Pending' }).sort({ createdAt: -1 }).limit(5).lean(),
        Student.find({ courseId: departmentId, collegeId }).select('rollno semesterId -_id').lean()
      ]);

    const subjectIds = subjects.map((s) => s.subjectId);
    const [facultyCount, slots, sessions, pendingLeaves, sharedPending, certificatesPending, correctionsPending, submittedSheets, pendingTimetableChanges] =
      await Promise.all([
        Faculty.countDocuments({ departmentId, collegeId }),
        Timetable.countDocuments({ semesterId: { $in: semesterIds }, collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId) }),
        Attendance.countDocuments({ rollno: { $in: deptStudents.map((r) => r.rollno) } }),
        LeaveRequest.countDocuments({ departmentId, status: 'Pending' }),
        SharedFacultyRequest.countDocuments({ toDepartment: departmentId, status: 'Pending HOD' }),
        CertificateRequest.countDocuments({ courseId: departmentId, status: 'Pending' }),
        AttendanceCorrection.countDocuments({ subjectId: { $in: subjectIds }, status: 'Pending' }),
        MarkSheet.find({ subjectId: { $in: subjectIds }, status: 'Submitted' }).select('subjectId submittedAt -_id').lean(),
        TimetableChange.countDocuments({
          courseId: departmentId,
          status: { $in: ['Pending', 'Returned', 'AwaitingSubstituteAcceptance'] },
          collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId)
        })
      ]);

    // A submitted sheet still needs review unless a review was recorded after it was submitted.
    const reviews = await MarkSheetReview.find({ subjectId: { $in: submittedSheets.map((m) => m.subjectId) } })
      .select('subjectId createdAt -_id').lean();
    const marksPending = submittedSheets.filter((sheet) => !reviews.some((r) =>
      r.subjectId === sheet.subjectId && (!sheet.submittedAt || r.createdAt >= sheet.submittedAt))).length;

    const bySemester = semesters
      .map((sem) => ({
        semesterId: sem.semesterId,
        name: sem.name,
        students: deptStudents.filter((s) => s.semesterId === sem.semesterId).length,
        subjects: subjects.filter((s) => s.semesterId === sem.semesterId).length
      }))
      .sort((a, b) => a.semesterId.localeCompare(b.semesterId, undefined, { numeric: true }));

    res.json({
      hod,
      departmentName: department?.name || departmentId,
      stats: {
        students: deptStudents.length, faculty: facultyCount, subjects: subjects.length,
        slots, sessions, pendingLeaves
      },
      pending: {
        leaves: pendingLeaves,
        marks: marksPending,
        shared: sharedPending,
        certificates: certificatesPending,
        corrections: correctionsPending,
        timetableChanges: pendingTimetableChanges
      },
      bySemester,
      recentStudents: students,
      recentFaculty: faculty,
      events,
      notifications: notifications.map((n) => ({
        ...n,
        read: (n.reads || []).some((r) => r.user === req.user.identifier && r.role === req.user.role)
      })),
      leaves
    });
  } catch (error) {
    sendError(res, error, 'Could not load dashboard');
  }
}

export async function deanDashboard(req, res) {
  try {
    const dean = await Dean.findOne({ deanId: req.user.identifier }).select('-password').lean();
    if (!dean) return res.status(404).json({ message: 'Dean not found' });

    const [courses, hods, students, faculty, subjects, leaves, events, notifications] =
      await Promise.all([
        Course.find().sort({ courseId: 1 }).lean(),
        Hod.find().select('hodId name departmentId email -_id').lean(),
        Student.find().select('courseId rollno -_id').lean(),
        Faculty.find().select('departmentId facultyId -_id').lean(),
        Subject.find().select('subjectId semesterId -_id').lean(),
        LeaveRequest.find({ status: 'Pending' }).sort({ createdAt: -1 }).limit(8).lean(),
        Event.find({ collegeId: collegeIdQuery(req.collegeId ?? req.user?.collegeId) }).sort({ date: 1 }).limit(6).lean(),
        Notification.find(notificationQuery(req.user)).sort({ createdAt: -1 }).limit(6).lean()
      ]);

    const semesters = await Semester.find().select('semesterId courseId -_id').lean();
    const semesterCourse = Object.fromEntries(semesters.map((s) => [s.semesterId, s.courseId]));
    const hodMap = Object.fromEntries(hods.map((h) => [h.departmentId, h]));
    const departments = courses.map((course) => ({
      ...course,
      hod: hodMap[course.courseId]?.name || 'Not assigned',
      students: students.filter((s) => s.courseId === course.courseId).length,
      faculty: faculty.filter((f) => f.departmentId === course.courseId).length,
      subjects: subjects.filter((s) => semesterCourse[s.semesterId] === course.courseId).length
    }));

    res.json({
      dean,
      stats: {
        departments: courses.length,
        students: students.length,
        faculty: faculty.length,
        hods: hods.length,
        subjects: subjects.length,
        pendingLeaves: leaves.length
      },
      departments,
      hods,
      leaves,
      events,
      notifications: notifications.map((n) => ({
        ...n,
        read: n.reads.some((r) => r.user === req.user.identifier && r.role === req.user.role)
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load dashboard');
  }
}

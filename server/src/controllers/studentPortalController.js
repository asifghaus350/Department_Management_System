import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Course from '../models/Course.js';
import Faculty from '../models/Faculty.js';
import FacultySubject from '../models/FacultySubject.js';
import Attendance from '../models/Attendance.js';
import Timetable from '../models/Timetable.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import LeaveRequest from '../models/LeaveRequest.js';
import CertificateRequest from '../models/CertificateRequest.js';
import { summarizeAttendance } from '../utils/attendance.js';
import { getSettings } from '../utils/settings.js';
import { sendError } from '../utils/crud.js';

export async function loadStudent(rollno) {
  const student = await Student.findOne({ rollno }).select('-password').lean();
  if (!student) return null;
  const [course, semester] = await Promise.all([
    Course.findOne({ courseId: student.courseId }).select('courseId name -_id').lean(),
    Semester.findOne({ semesterId: student.semesterId }).select('semesterId name courseId -_id').lean()
  ]);
  return { ...student, courseName: course?.name || '', semesterName: semester?.name || '' };
}

// GET /api/student/subjects
export async function mySubjects(req, res) {
  try {
    const student = await loadStudent(req.user.identifier);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const subjects = await Subject.find({ semesterId: student.semesterId }).sort({ subjectId: 1 }).lean();
    const ids = subjects.map((s) => s.subjectId);
    const [allotments, records, slots, settings] = await Promise.all([
      FacultySubject.find({ subjectId: { $in: ids } }).lean(),
      Attendance.find({ rollno: student.rollno, subjectId: { $in: ids } }).lean(),
      Timetable.find({ semesterId: student.semesterId, subjectId: { $in: ids } }).lean(),
      getSettings()
    ]);
    const faculty = await Faculty.find({ facultyId: { $in: allotments.map((a) => a.facultyId) } })
      .select('facultyId name email cabin officeHours -_id')
      .lean();
    const fMap = Object.fromEntries(faculty.map((f) => [f.facultyId, f]));
    const attendance = summarizeAttendance(records, subjects, settings.minAttendance);
    const aMap = Object.fromEntries(attendance.subjects.map((a) => [a.subjectId, a]));

    res.json({
      student: {
        rollno: student.rollno,
        name: student.name,
        courseName: student.courseName,
        semesterName: student.semesterName,
        semesterId: student.semesterId
      },
      totalCredits: subjects.reduce((n, s) => n + (s.credits || 0), 0),
      subjects: subjects.map((s) => ({
        ...s,
        faculty: allotments
          .filter((a) => a.subjectId === s.subjectId)
          .map((a) => fMap[a.facultyId] || { facultyId: a.facultyId, name: a.facultyId }),
        weeklyClasses: slots.filter((slot) => slot.subjectId === s.subjectId).length,
        attendance: aMap[s.subjectId]
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load subjects');
  }
}

// GET /api/student/attendance
export async function myTimetable(req, res) {
  try {
    const student = await loadStudent(req.user.identifier);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const query = {
      semesterId: student.semesterId,
      status: 'Approved',
      publishedAt: { $ne: null }
    };
    // Restrict to the student's own section / lab group when slots specify one.
    query.$or = [
      { section: { $in: ['', student.section || '__none__'] } },
      { labGroup: { $in: ['', student.labGroup || '__none__'] } }
    ];
    const slots = await Timetable.find(query).sort({ day: 1, time: 1 }).lean();
    const subjects = await Subject.find({ subjectId: { $in: slots.map((s) => s.subjectId) } })
      .select('subjectId name -_id').lean();
    const subjectMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
    res.json(slots.map((s) => ({ ...s, subjectName: subjectMap[s.subjectId] || s.subjectId })));
  } catch (error) {
    sendError(res, error, 'Could not load your timetable');
  }
}

export async function myAttendance(req, res) {
  try {
    const student = await loadStudent(req.user.identifier);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const subjects = await Subject.find({ semesterId: student.semesterId }).sort({ subjectId: 1 }).lean();
    const [records, settings] = await Promise.all([
      Attendance.find({ rollno: student.rollno, subjectId: { $in: subjects.map((s) => s.subjectId) } })
        .sort({ attendanceDate: -1 })
        .lean(),
      getSettings()
    ]);
    const names = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));

    res.json({
      ...summarizeAttendance(records, subjects, settings.minAttendance),
      records: records.map((r) => ({
        _id: r._id,
        date: new Date(r.attendanceDate).toISOString().slice(0, 10),
        subjectId: r.subjectId,
        subjectName: names[r.subjectId] || r.subjectId,
        status: r.status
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

const NEXT_ROLE = {
  profile: 'Department office',
  leave: 'HOD / Admin',
  certificate: 'Department office'
};

export async function myRequests(req, res) {
  try {
    const [profile, leave, certificates] = await Promise.all([
      ProfileChangeRequest.find({ userId: req.user.id, role: 'student' }).sort({ createdAt: -1 }).lean(),
      LeaveRequest.find({ applicantId: req.user.identifier, role: 'student' }).sort({ createdAt: -1 }).lean(),
      CertificateRequest.find({ rollno: req.user.identifier }).sort({ createdAt: -1 }).lean()
    ]);
    const norm = (status) => String(status || '').toLowerCase();
    const open = (status) => norm(status) === 'pending';

    const rows = [
      ...profile.map((r) => ({
        id: r._id,
        kind: 'profile',
        reference: r.reference || `PCR-${String(r._id).slice(-6).toUpperCase()}`,
        title: PROFILE_FIELD_LABEL[r.field] || `Profile change: ${r.field}`,
        detail: r.field === 'photo' ? 'New photo submitted' : `${r.currentValue || '—'} → ${r.requestedValue}`,
        status: norm(r.status),
        submittedAt: r.createdAt,
        nextRole: open(r.status) ? NEXT_ROLE.profile : '',
        reviewer: r.reviewedBy || '',
        comment: r.reviewNote || '',
        decidedAt: r.reviewedAt || null,
        link: '/student/profile#corrections'
      })),
      ...leave.map((r) => ({
        id: r._id,
        kind: 'leave',
        reference: `LV-${String(r._id).slice(-6).toUpperCase()}`,
        title: `${r.type} request`,
        detail: `${new Date(r.fromDate).toLocaleDateString('en-IN')} – ${new Date(r.toDate).toLocaleDateString('en-IN')}`,
        status: norm(r.status),
        submittedAt: r.createdAt,
        nextRole: open(r.status) ? NEXT_ROLE.leave : '',
        reviewer: r.reviewedBy || '',
        comment: r.remark || '',
        decidedAt: r.reviewedAt || null,
        link: '/student/leave'
      })),
      ...certificates.map((r) => ({
        id: r._id,
        kind: 'certificate',
        reference: `CR-${String(r._id).slice(-6).toUpperCase()}`,
        title: r.type,
        detail: r.purpose || '',
        status: norm(r.status),
        submittedAt: r.createdAt,
        nextRole: open(r.status) ? NEXT_ROLE.certificate : '',
        reviewer: r.reviewedBy || '',
        comment: r.remark || '',
        decidedAt: r.reviewedAt || r.issuedAt || null,
        link: '/student/certificates'
      }))
    ].sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));

    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch your requests');
  }
}

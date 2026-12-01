import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Course from '../models/Course.js';
import Faculty from '../models/Faculty.js';
import FacultySubject from '../models/FacultySubject.js';
import Attendance from '../models/Attendance.js';
import Timetable from '../models/Timetable.js';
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

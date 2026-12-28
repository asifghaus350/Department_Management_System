import { summarizeAttendance } from '../utils/attendance.js';
import { getSettings } from '../utils/settings.js';
import Attendance from '../models/Attendance.js';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import { sendError } from '../utils/crud.js';
import { collegeQuery } from '../middleware/collegeScope.js';

export async function attendanceReport(req, res) {
  try {
    // Reports never cross colleges: attendance rows and the student/subject
    // lookups are restricted to the caller's college.
    const college = collegeQuery(req);
    const query = { collegeId: college };
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.query.from || req.query.to) {
      query.attendanceDate = {};
      if (req.query.from) query.attendanceDate.$gte = new Date(req.query.from);
      if (req.query.to) query.attendanceDate.$lte = new Date(`${req.query.to}T23:59:59.999Z`);
    }

    const [rows, students, subjects] = await Promise.all([
      Attendance.find(query).sort({ attendanceDate: -1 }).limit(2000).lean(),
      Student.find({ collegeId: college }).select('rollno name courseId -_id').lean(),
      Subject.find().select('subjectId name semesterId -_id').lean()
    ]);
    const sMap = Object.fromEntries(students.map((s) => [s.rollno, s]));
    const subMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));

    const result = rows
      .filter((row) => {
        if (req.user.role !== 'hod') return true;
        return sMap[row.rollno]?.courseId === req.user.departmentId;
      })
      .map((row) => ({
        date: new Date(row.attendanceDate).toISOString().slice(0, 10),
        rollno: row.rollno,
        studentName: sMap[row.rollno]?.name || row.rollno,
        subjectId: row.subjectId,
        subjectName: subMap[row.subjectId]?.name || row.subjectId,
        semesterId: row.semesterId,
        facultyId: row.facultyId,
        status: row.status
      }));

    res.json({
      rows: result,
      summary: {
        total: result.length,
        present: result.filter((r) => r.status === 'Present').length,
        absent: result.filter((r) => r.status === 'Absent').length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not generate report');
  }
}

// GET /api/reports/shortage?courseId=&semesterId=&threshold=
// One row per student x subject whose attendance is below the threshold.
export async function shortageReport(req, res) {
  try {
    const settings = await getSettings();
    const threshold = Number(req.query.threshold) || settings.minAttendance;
    const studentQuery = { collegeId: collegeQuery(req) };
    if (req.user.role === 'hod') studentQuery.courseId = req.user.departmentId;
    else if (req.query.courseId) studentQuery.courseId = req.query.courseId;
    if (req.query.semesterId) studentQuery.semesterId = req.query.semesterId;

    const students = await Student.find(studentQuery).select('rollno name courseId semesterId -_id').lean();
    const semesterIds = [...new Set(students.map((s) => s.semesterId).filter(Boolean))];
    const [subjects, records] = await Promise.all([
      Subject.find({ semesterId: { $in: semesterIds } }).lean(),
      Attendance.find({ collegeId: collegeQuery(req), rollno: { $in: students.map((s) => s.rollno) } }).lean()
    ]);

    const rows = [];
    students.forEach((student) => {
      const own = records.filter((r) => r.rollno === student.rollno);
      const semSubjects = subjects.filter((s) => s.semesterId === student.semesterId);
      summarizeAttendance(own, semSubjects, threshold).subjects
        .filter((s) => s.short)
        .forEach((s) => rows.push({
          rollno: student.rollno,
          studentName: student.name,
          courseId: student.courseId,
          semesterId: student.semesterId,
          subjectId: s.subjectId,
          subjectName: s.subjectName,
          present: s.present,
          total: s.total,
          percentage: s.percentage,
          needed: s.needed
        }));
    });
    rows.sort((a, b) => a.percentage - b.percentage);
    res.json({
      threshold,
      rows,
      studentsShort: new Set(rows.map((r) => r.rollno)).size,
      studentsChecked: students.length
    });
  } catch (error) {
    sendError(res, error, 'Could not generate shortage report');
  }
}

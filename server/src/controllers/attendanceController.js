import Attendance from '../models/Attendance.js';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import { sendError } from '../utils/crud.js';

export async function listAttendance(req, res) {
  try {
    const query = {};
    if (req.user.role === 'student') query.rollno = req.user.identifier;
    else if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.query.rollno && req.user.role === 'faculty') query.rollno = req.query.rollno;
    const rows = await Attendance.find(query).sort({ attendanceDate: -1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch attendance');
  }
}

export async function studentsForSubject(req, res) {
  try {
    const { subjectId, date } = req.query;
    if (!subjectId) return res.status(400).json({ message: 'subjectId is required' });
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });

    const studentQuery = { semesterId: subject.semesterId };
    if (req.query.section) studentQuery.section = req.query.section;
    const students = await Student.find(studentQuery)
      .select('rollno name enroll -_id')
      .sort({ rollno: 1 })
      .lean();

    let existing = [];
    if (date) {
      const start = new Date(`${date}T00:00:00.000Z`);
      const end = new Date(`${date}T23:59:59.999Z`);
      existing = await Attendance.find({
        subjectId,
        facultyId: req.user.identifier,
        attendanceDate: { $gte: start, $lte: end }
      }).lean();
    }
    const statusMap = Object.fromEntries(existing.map((r) => [r.rollno, r.status]));
    res.json({ subject, students: students.map((s) => ({ ...s, status: statusMap[s.rollno] || '' })) });
  } catch (error) {
    sendError(res, error, 'Could not fetch students');
  }
}

export async function submitAttendance(req, res) {
  try {
    const { subjectId, attendanceDate, presentRollnos, section } = req.body;
    if (!subjectId || !attendanceDate || !Array.isArray(presentRollnos)) {
      return res.status(400).json({ message: 'subjectId, attendanceDate and presentRollnos are required' });
    }
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });

    // Build student query respecting section filter from allocation
    const studentQuery = { semesterId: subject.semesterId };
    if (section) studentQuery.section = section;
    const students = await Student.find(studentQuery)
      .select('rollno -_id')
      .lean();
    const present = new Set(presentRollnos);
    const day = new Date(`${attendanceDate}T00:00:00.000Z`);
    if (Number.isNaN(day.getTime())) return res.status(400).json({ message: 'Invalid date' });

    // Only update students matching the section filter
    const filteredStudents = students.filter((s) => !section || s.section === section);
    const ops = filteredStudents.map((student) => ({
      updateOne: {
        filter: {
          facultyId: req.user.identifier,
          rollno: student.rollno,
          subjectId,
          attendanceDate: day
        },
        update: {
          $set: {
            facultyId: req.user.identifier,
            rollno: student.rollno,
            subjectId,
            semesterId: subject.semesterId,
            attendanceDate: day,
            status: present.has(student.rollno) ? 'Present' : 'Absent'
          }
        }
      }
    }));

    if (ops.length) await Attendance.bulkWrite(ops);
    const { default: AttendanceSession } = await import('../models/AttendanceSession.js');
    await AttendanceSession.findOneAndUpdate(
      { subjectId, attendanceDate: day, section: section || '' },
      {
        $set: {
          subjectId,
          semesterId: subject.semesterId,
          section: section || '',
          facultyId: req.user.identifier,
          attendanceDate: day,
          status: 'Submitted'
        }
      },
      { upsert: true, new: true }
    );
    res.json({
      message: 'Attendance saved',
      present: filteredStudents.length > 0 ? filteredStudents.filter((s) => present.has(s.rollno)).length : 0,
      total: filteredStudents.length
    });
  } catch (error) {
    sendError(res, error, 'Could not save attendance');
  }
}

// Admin / HOD can correct mistakes made by faculty.
export async function listAllAttendance(req, res) {
  try {
    const query = {};
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.query.rollno) query.rollno = req.query.rollno;
    if (req.query.status) query.status = req.query.status;
    if (req.query.from || req.query.to) {
      query.attendanceDate = {};
      if (req.query.from) query.attendanceDate.$gte = new Date(req.query.from);
      if (req.query.to) query.attendanceDate.$lte = new Date(`${req.query.to}T23:59:59.999Z`);
    }
    const rows = await Attendance.find(query).sort({ attendanceDate: -1 }).limit(1000).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch attendance');
  }
}

export async function updateAttendanceRecord(req, res) {
  try {
    const { status, attendanceDate, subjectId, rollno, facultyId } = req.body;
    const data = {};
    if (status) data.status = status;
    if (attendanceDate) data.attendanceDate = new Date(attendanceDate);
    if (subjectId) data.subjectId = subjectId;
    if (rollno) data.rollno = rollno;
    if (facultyId) data.facultyId = facultyId;
    const doc = await Attendance.findByIdAndUpdate(req.params.id, data, {
      new: true,
      runValidators: true
    }).lean();
    if (!doc) return res.status(404).json({ message: 'Attendance record not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update attendance');
  }
}

export async function deleteAttendanceRecord(req, res) {
  try {
    const doc = await Attendance.findByIdAndDelete(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Attendance record not found' });
    res.json({ message: 'Attendance record deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete attendance');
  }
}
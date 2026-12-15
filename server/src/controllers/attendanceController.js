import Attendance from '../models/Attendance.js';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import FacultySubject from '../models/FacultySubject.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { sendError } from '../utils/crud.js';
import { getSettings } from '../utils/settings.js';
import { isRegisterLocked, todayKey } from '../utils/attendancePolicy.js';
import { setupSnapshotFor } from '../utils/authority.js';
import { emitSync } from '../realtime/index.js';

// Faculty may only open registers of subjects they are assigned to.
async function teaches(facultyId, subjectId) {
  const [allotted, allocated] = await Promise.all([
    FacultySubject.exists({ facultyId, subjectId }),
    TeachingAllocation.exists({ facultyId, subjectId, status: 'Approved' })
  ]);
  return Boolean(allotted || allocated);
}

// Students on a subject's register: the semester (and section), and for an
// elective only the students whose choice was approved.
async function registerStudents(subject, section, labGroup) {
  const query = { semesterId: subject.semesterId };
  if (section) query.section = section;
  if (labGroup) query.labGroup = labGroup;
  if (subject.type === 'Elective') {
    query.rollno = { $in: await ElectiveRegistration.distinct('rollno', { subjectId: subject.subjectId, status: 'Approved' }) };
  }
  return Student.find(query).select('rollno name enroll -_id').sort({ rollno: 1 }).lean();
}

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
    if (req.user.role === 'faculty' && !(await teaches(req.user.identifier, subjectId))) {
      return res.status(403).json({ message: 'You are not assigned to this subject' });
    }
    const students = await registerStudents(subject, req.query.section, req.query.labGroup);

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
    const settings = await getSettings();
    res.json({
      subject,
      locked: Boolean(date) && existing.length > 0 && isRegisterLocked(`${date}T00:00:00.000Z`, settings),
      lockDays: settings.attendanceLockDays ?? 3,
      students: students.map((s) => ({ ...s, status: statusMap[s.rollno] || '' }))
    });
  } catch (error) {
    sendError(res, error, 'Could not fetch students');
  }
}

export async function submitAttendance(req, res) {
  try {
    const { subjectId, attendanceDate, presentRollnos, section, labGroup } = req.body;
    if (!subjectId || !attendanceDate || !Array.isArray(presentRollnos)) {
      return res.status(400).json({ message: 'subjectId, attendanceDate and presentRollnos are required' });
    }
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    if (!(await teaches(req.user.identifier, subjectId))) {
      return res.status(403).json({ message: 'You are not assigned to this subject' });
    }
    const present = new Set(presentRollnos);
    const day = new Date(`${attendanceDate}T00:00:00.000Z`);
    if (Number.isNaN(day.getTime())) return res.status(400).json({ message: 'Invalid date' });
    if (String(attendanceDate).slice(0, 10) > todayKey()) return res.status(400).json({ message: 'Attendance cannot be marked for a future date' });

    // A submitted register is locked after the edit window; changes then need a correction request.
    const settings = await getSettings();
    const already = await Attendance.exists({ subjectId, facultyId: req.user.identifier, attendanceDate: day });
    if (already && isRegisterLocked(day, settings)) {
      return res.status(403).json({ message: 'This register is locked. Use a correction request (HOD approval) to change it.' });
    }

    // The student query already applies the section (and elective) filter.
    const filteredStudents = await registerStudents(subject, section, labGroup);
    const setup = await setupSnapshotFor(subjectId);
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
            section: section || '',
            attendanceDate: day,
            status: present.has(student.rollno) ? 'Present' : 'Absent',
            ...setup
          }
        },
        // First-time marking must actually create the row (it used to be a
        // no-op update, so 10 sessions could never be recorded via the UI).
        upsert: true
      }
    }));

    if (ops.length) await Attendance.bulkWrite(ops);
    const { default: AttendanceSession } = await import('../models/AttendanceSession.js');
    await AttendanceSession.findOneAndUpdate(
      // Rows saved before lab groups existed have no labGroup field at all.
      { subjectId, attendanceDate: day, section: section || '', labGroup: labGroup || { $in: ['', null] } },
      {
        $set: {
          subjectId,
          semesterId: subject.semesterId,
          section: section || '',
          labGroup: labGroup || '',
          facultyId: req.user.identifier,
          attendanceDate: day,
          status: 'Submitted'
        }
      },
      { upsert: true, new: true }
    );
    emitSync('attendance.updated', {
      users: filteredStudents.map((s) => s.rollno),
      roles: ['hod']
    }, { resourceId: subjectId, version: Date.now() });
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
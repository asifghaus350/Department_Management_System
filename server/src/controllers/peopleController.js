import bcrypt from 'bcryptjs';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Notification from '../models/Notification.js';
import { sendError, crudHandlers } from '../utils/crud.js';

const studentCrud = crudHandlers(Student, 'rollno');
const facultyCrud = crudHandlers(Faculty, 'facultyId');
/** Return the collegeId that applies to the current user's role. */
function userCollegeId(req) {
  if (req.user.role === 'dean') return req.user.schoolId;
  return req.collegeId;
}

export async function listStudents(req, res) {
  try {
    const collegeId = userCollegeId(req);
    const query = collegeId
      ? (collegeId === 'MAIN'
        ? { collegeId: { $in: ['MAIN', ''] } }
        : { collegeId })
      : {};
    const rows = await Student.find(query)
      .select('-password')
      .sort({ createdAt: -1 })
      .lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not list students');
  }
}
export async function getStudent(req, res) {
  try {
    const collegeId = userCollegeId(req);
    const query = collegeId
      ? (collegeId === 'MAIN'
        ? { $or: [{ collegeId: 'MAIN' }, { collegeId: '' }] }
        : { collegeId })
      : {};
    const doc = await Student.findOne({ _id: req.params.id, ...query }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Student not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not fetch student');
  }
}
export const removeStudent = studentCrud.remove;
export const removeFaculty = facultyCrud.remove;
// Original crudHandlers exports for route compatibility.
export const listFaculty = facultyCrud.list;
export const getFaculty = facultyCrud.get;
// College-filtered faculty access (Dean scope).
export async function facultyListByCollege(req, res) {
  try {
    const collegeId = userCollegeId(req);
    const query = collegeId
      ? (collegeId === 'MAIN'
        ? { collegeId: { $in: ['MAIN', ''] } }
        : { collegeId })
      : {};
    res.json(await Faculty.find(query).sort({ createdAt: -1 }).select('-password').lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch faculty');
  }
}
export async function facultyGetByCollege(req, res) {
  try {
    const collegeId = userCollegeId(req);
    const query = collegeId
      ? (collegeId === 'MAIN'
        ? { $or: [{ collegeId: 'MAIN' }, { collegeId: '' }] }
        : { collegeId })
      : {};
    const doc = await Faculty.findOne({ _id: req.params.id, ...query }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Faculty not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not fetch faculty');
  }
}

export async function createStudent(req, res) {
  try {
    const { rollno, password } = req.body;
    if (!rollno || !password) {
      return res.status(400).json({ message: 'rollno and password are required' });
    }
    const now = new Date();
    const doc = await Student.create({
      ...req.body,
      collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
      createdBy: req.user?.identifier || '',
      enrolledOn: now,
      password: await bcrypt.hash(password, 10)
    });
    // Tell the HOD of the student's department about the new admission.
    // A notification failure must not fail the enrolment itself.
    if (doc.courseId) {
      try {
        await Notification.create({
          title: 'New student admission',
          message: `Student ${doc.rollno} (${doc.name || ''}) has been enrolled in ${doc.courseId} ${doc.semesterId || ''}.`.trim(),
          audience: 'hod',
          departmentId: doc.courseId,
          category: 'general',
          recordId: doc.rollno,
          createdBy: req.user?.identifier || ''
        });
      } catch (notifyError) {
        console.error('New admission notification failed:', notifyError.message);
      }
    }
    const result = doc.toObject();
    delete result.password;
    res.status(201).json(result);
  } catch (error) {
    sendError(res, error, 'Could not create student');
  }
}

export async function updateStudent(req, res) {
  try {
    const data = { ...req.body };
    if (data.password) data.password = await bcrypt.hash(data.password, 10);
    else delete data.password;
    if (data.dob === '') delete data.dob;
    delete data.semesterHistory;
    const collegeFilter = req.collegeId === 'MAIN'
      ? { collegeId: { $in: ['MAIN', ''] } }
      : { collegeId: req.collegeId };
    const before = await Student.findOne({ _id: req.params.id, ...collegeFilter })
      .select('semesterId section labGroup academicYear').lean();
    if (!before) return res.status(404).json({ message: 'Student not found' });
    const moved = ['semesterId', 'section', 'labGroup']
      .some((k) => data[k] !== undefined && String(data[k] || '') !== String(before[k] || ''));
    if (moved && before.semesterId) {
      data.$push = {
        semesterHistory: {
          semesterId: before.semesterId, section: before.section || '', labGroup: before.labGroup || '',
          academicYear: before.academicYear || '', until: new Date()
        }
      };
    }
    if (data.collegeId !== undefined) delete data.collegeId;
    const doc = await Student.findOneAndUpdate({ _id: req.params.id, ...collegeFilter }, data, {
      new: true,
      runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Student not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update student');
  }
}

export async function createFaculty(req, res) {
  try {
    const { facultyId, password } = req.body;
    if (!facultyId || !password) {
      return res.status(400).json({ message: 'facultyId and password are required' });
    }
    const doc = await Faculty.create({
      ...req.body,
      collegeId: req.collegeId || 'MAIN',
      createdBy: req.user.identifier,
      password: await bcrypt.hash(password, 10)
    });
    const result = doc.toObject();
    delete result.password;
    res.status(201).json(result);
  } catch (error) {
    sendError(res, error, 'Could not create faculty');
  }
}


export async function updateFaculty(req, res) {
  try {
    const data = { ...req.body };
    if (data.password) data.password = await bcrypt.hash(data.password, 10);
    else delete data.password;
    delete data.collegeId;
    const collegeFilter = req.collegeId === 'MAIN'
      ? { collegeId: { $in: ['MAIN', ''] } }
      : { collegeId: req.collegeId };
    const doc = await Faculty.findOneAndUpdate({ _id: req.params.id, ...collegeFilter }, data, {
      new: true,
      runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Faculty not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update faculty');
  }
}

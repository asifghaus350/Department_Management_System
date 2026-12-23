import bcrypt from 'bcryptjs';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Notification from '../models/Notification.js';
import { sendError, crudHandlers } from '../utils/crud.js';

const studentCrud = crudHandlers(Student, 'rollno');
const facultyCrud = crudHandlers(Faculty, 'facultyId');

/** Return the collegeId that applies to the current user's role.
 *  Uses the trusted college context from collegeScope middleware.
 *  Dean roles use schoolId for narrower filtering, but collegeId is the primary scope.
 */
function userCollegeId(req) {
  if (req.user.role === 'dean') return req.user.collegeId || req.user.schoolId;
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
    const { rollno, password, name, email, phone, courseId, semesterId, section, labGroup, admissionBatch, academicYear, dob, enrolmentStatus } = req.body;
    if (!rollno || !password) {
      return res.status(400).json({ message: 'rollno and password are required' });
    }
    // Duplicate check — case-normalized and trimmed rollno against existing records
    const exists = await Student.exists({ rollno: new RegExp('^' + String(rollno || '').trim() + '$', 'i') });
    if (exists) return res.status(409).json({ message: 'A student with this roll number already exists' });
    const now = new Date();
    const doc = await Student.create({
      rollno: String(rollno).trim(),
      password: await bcrypt.hash(String(password), 10),
      name: name || rollno,
      email: email || '',
      phone: phone || '',
      courseId: courseId || '',
      schoolId: '',
      collegeId: req.collegeId || 'MAIN',
      createdBy: req.user?.identifier || '',
      enrolledOn: now,
      semesterId: semesterId || '',
      section: section || '',
      labGroup: labGroup || '',
      admissionBatch: admissionBatch || '',
      academicYear: academicYear || '',
      dob: dob || null,
      enrolmentStatus: enrolmentStatus || 'Active',
      accountStatus: 'Active',
      activatedAt: now,
      passwordChanged: false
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
          collegeId: doc.collegeId,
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
    // Explicit allowlist — only these fields may be updated directly
    const allowed = ['name', 'email', 'phone', 'dob', 'section', 'labGroup', 'admissionBatch', 'academicYear', 'dob', 'enrolmentStatus', 'address'];
    const data = { ...req.body };
    // Strip protected / institution-controlled fields that must never be client-controlled on update
    delete data.collegeId;
    delete data.createdBy;
    delete data.accountStatus;
    delete data.activatedAt;
    delete data.passwordChanged;
    delete data.semesterHistory;
    // Remove empty dob, parse dob to Date if present
    if (data.dob === '') delete data.dob;
    else if (data.dob) data.dob = new Date(data.dob);
    const collegeFilter = req.collegeId === 'MAIN'
      ? { collegeId: { $in: ['MAIN', ''] } }
      : { collegeId: req.collegeId };
    const before = await Student.findOne({ _id: req.params.id, ...collegeFilter })
      .select('semesterId section labGroup academicYear rollno courseId').lean();
    if (!before) return res.status(404).json({ message: 'Student not found' });
    // Track field changes for semester history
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
    // Apply only allowed fields; silently drop everything else
    const updateData = {};
    for (const [k, v] of Object.entries(data)) {
      if (allowed.includes(k)) updateData[k] = v;
    }
    const doc = await Student.findOneAndUpdate({ _id: req.params.id, ...collegeFilter }, updateData, {
      new: true, runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Student not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update student');
  }
}

export async function createFaculty(req, res) {
  try {
    const { facultyId, password, name, email, phone, departmentId, schoolId, qualification, address, dob, researchInterest, officeHours, cabin, photo } = req.body;
    if (!facultyId || !password) {
      return res.status(400).json({ message: 'facultyId and password are required' });
    }
    // Duplicate check — case-normalized and trimmed facultyId against existing records
    const exists = await Faculty.exists({ facultyId: new RegExp('^' + String(facultyId || '').trim() + '$', 'i') });
    if (exists) return res.status(409).json({ message: 'A faculty member with this ID already exists' });
    const now = new Date();
    const doc = await Faculty.create({
      facultyId: String(facultyId).trim(),
      password: await bcrypt.hash(String(password), 10),
      name: name || facultyId,
      email: email || '',
      phone: phone || '',
      departmentId: departmentId || '',
      schoolId: schoolId || '',
      collegeId: req.collegeId || 'MAIN',
      createdBy: req.user.identifier,
      qualification: qualification || '',
      address: address || '',
      researchInterest: researchInterest || '',
      officeHours: officeHours || '',
      cabin: cabin || '',
      photo: photo || '',
      accountStatus: 'Active',
      activatedAt: now,
      passwordChanged: false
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
    // Explicit allowlist — only these fields may be updated directly
    const allowed = ['name', 'email', 'phone', 'address', 'qualification', 'researchInterest', 'officeHours', 'cabin', 'photo'];
    const data = { ...req.body };
    // Strip protected / institution-controlled fields
    delete data.collegeId;
    delete data.createdBy;
    delete data.accountStatus;
    delete data.activatedAt;
    delete data.passwordChanged;
    // Apply only allowed fields; silently drop everything else
    const updateData = {};
    for (const [k, v] of Object.entries(data)) {
      if (allowed.includes(k)) updateData[k] = v;
    }
    const collegeFilter = req.collegeId === 'MAIN'
      ? { collegeId: { $in: ['MAIN', ''] } }
      : { collegeId: req.collegeId };
    const doc = await Faculty.findOneAndUpdate({ _id: req.params.id, ...collegeFilter }, updateData, {
      new: true, runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Faculty not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update faculty');
  }
}
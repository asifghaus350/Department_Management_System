import bcrypt from 'bcryptjs';
import Admin from '../models/Admin.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import ExamCell from '../models/ExamCell.js';
import Course from '../models/Course.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import { crudHandlers, sendError } from '../utils/crud.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';
import RoleAssignment from '../models/RoleAssignment.js';
import ApprovalRule from '../models/ApprovalRule.js';
import { collegeOf, recordAuthority } from '../utils/authority.js';

const MODELS = {
  admin: Admin,
  student: Student,
  faculty: Faculty,
  hod: Hod,
  dean: Dean,
  examCell: ExamCell
};
const SENSITIVE = ['admin', 'dean', 'hod', 'examCell'];

/**
 * Shared guard for sensitive role creation:
 *  - Self-grant blocked
 *  - appointmentRef required (at least 4 chars) for SENSITIVE roles
 *  - Delegation check via assertDelegated (from userAccountsController)
 */
function guard(req, role, identifier, appointmentRef, delegation) {
  if (String(identifier || '').trim() === req.user.identifier) {
    return { status: 403, message: 'You cannot grant or change roles on your own account' };
  }
  if (!MODELS[role] && role !== 'accounts') return { status: 400, message: 'Invalid role' };
  if (SENSITIVE.includes(role) && String(appointmentRef || '').trim().length < 4) {
    return { status: 400, message: `Role ${role} needs an authorised appointment / approval reference` };
  }
  // Delegation check — only admins with an active delegation may grant sensitive roles
  if (!delegation || !delegation.allowed.includes(role)) {
    return { status: 403, message: `You are not delegated to grant the ${role} role` };
  }
  return null;
}

/** Shared delegation assertion pulled from userAccountsController logic */
async function assertDelegated(req, role, delegation) {
  if (!delegation || !delegation.allowed.includes(role)) {
    return { status: 403, message: `You are not delegated to grant the ${role} role` };
  }
  return null;
}

export const hods = crudHandlers(Hod, 'hodId');
export const deans = crudHandlers(Dean, 'deanId');
export const examCells = crudHandlers(ExamCell, 'examCellId');

// MAIN includes legacy rows saved with an empty, null or missing college.
const collegeFilter = (req) => ({ collegeId: collegeIdQuery(req.collegeId) });

export async function createHod(req, res) {
  try {
    const { hodId, password, name, departmentId, schoolId, appointmentRef } = req.body;
    if (!hodId || !password || !departmentId) {
      return res.status(400).json({ message: 'hodId, password and departmentId are required' });
    }
    // Get delegation for this admin
    const { default: AdminDelegation } = await import('../models/AdminDelegation.js');
    const delegation = await AdminDelegation.findOne({
      collegeId: collegeOf(req), identifier: req.user.identifier, status: 'Active'
    }).lean();
    // Guard: self-grant, appointmentRef, delegation
    const blocked = guard(req, 'hod', hodId, appointmentRef, delegation);
    if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    const doc = await Hod.create({
      hodId: String(hodId).trim(),
      password: await bcrypt.hash(String(password), 10),
      name: name || hodId,
      departmentId: String(departmentId).trim(),
      schoolId: schoolId || '',
      collegeId: req.collegeId || 'MAIN',
      password: await bcrypt.hash(String(password), 10)
    });
    // Create RoleAssignment for the new HOD
    await RoleAssignment.create({
      collegeId: collegeOf(req),
      identifier: hodId,
      userId: doc._id.toString(),
      name: doc.name,
      role: 'hod',
      scopeType: 'department',
      scopeId: departmentId,
      startDate: new Date(),
      endDate: null,
      status: 'Active',
      appointmentRef: String(appointmentRef || '').trim(),
      grantedBy: req.user.identifier,
      delegatedBy: delegation?.reference || '',
      reason: '',
      isPrimary: true,
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'create-hod', entityType: 'Hod', entityId: hodId,
      decisionBy: req.user.identifier, toStatus: 'Active',
      comment: `HOD ${hodId} appointed in department ${departmentId} under admin delegation`
    });
    const result = doc.toObject();
    delete result.password;
    res.status(201).json(result);
  } catch (error) {
    sendError(res, error, 'Could not create HOD');
  }
}

export async function updateHod(req, res) {
  try {
    const data = { ...req.body };
    if (data.password) data.password = await bcrypt.hash(data.password, 10);
    else delete data.password;
    delete data.collegeId;
    // college-filtered update — protect against cross-college mutation
    const doc = await Hod.findOneAndUpdate({ _id: req.params.id, ...collegeFilter(req) }, data, {
      new: true, runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'HOD not found' });
    await recordAuthority(req, {
      action: 'update-hod', entityType: 'Hod', entityId: doc.hodId,
      decisionBy: req.user.identifier, toStatus: doc.accountStatus || 'Active',
      comment: req.body.reason || 'HOD profile updated'
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update HOD');
  }
}

/**
 * HOD handover with an effective date. The outgoing HOD loses departmental
 * approval access from that date, but earlier approvals keep their recorded
 * name and any teaching assignment they hold as faculty stays untouched.
 */
export async function changeHod(req, res) {
  try {
    const { departmentId, outgoingHodId, incomingHodId, effectiveDate, authorityRef, approvedBy, note } = req.body;
    if (!departmentId || !outgoingHodId || !incomingHodId || !effectiveDate) {
      return res.status(400).json({ message: 'departmentId, outgoingHodId, incomingHodId and effectiveDate are required' });
    }
    const rule = await ApprovalRule.findOne({ collegeId: collegeOf(req), action: 'hodChange' }).lean();
    const needsRef = rule ? rule.enabled && rule.requireReference : true;
    if (needsRef && !String(authorityRef || '').trim()) {
      return res.status(400).json({ message: 'A college approval reference is required for an HOD change' });
    }
    const date = new Date(effectiveDate);
    if (Number.isNaN(date.getTime())) return res.status(400).json({ message: 'Invalid effectiveDate' });
    const [outgoing, incoming, course] = await Promise.all([
      Hod.findOne({ hodId: outgoingHodId, ...collegeFilter(req) }).lean(),
      Hod.findOne({ hodId: incomingHodId, ...collegeFilter(req) }).lean(),
      Course.findOne({ courseId: departmentId, ...collegeFilter(req) }).select('schoolId -_id').lean()
    ]);
    if (!outgoing || !incoming) return res.status(404).json({ message: 'HOD account not found' });
    if (!course) return res.status(404).json({ message: 'Course department not found' });

    await RoleAssignment.updateMany(
      { identifier: outgoingHodId, role: 'hod', status: 'Active' },
      { $set: { status: 'Inactive', endDate: date, reason: `Superseded by ${incomingHodId} from ${date.toISOString().slice(0, 10)}` } }
    );
    // Legacy HODs had no assignment row; write an explicit closure so their
    // already-issued token is rejected on the next protected request.
    if (!await RoleAssignment.exists({ identifier: outgoingHodId, role: 'hod' })) {
      await RoleAssignment.create({
        collegeId: collegeOf(req), identifier: outgoingHodId, name: outgoing.name, role: 'hod',
        scopeType: 'department', scopeId: departmentId, status: 'Inactive',
        startDate: outgoing.createdAt || new Date(Date.now() - 365 * 864e5), endDate: date,
        reason: `Superseded by ${incomingHodId}`, createdBy: req.user.identifier
      });
    }
    if (outgoing.departmentId === departmentId) {
      await Hod.updateOne({ hodId: outgoingHodId }, { $set: { departmentId: 'UNASSIGNED' } });
    }
    await Hod.updateOne({ hodId: incomingHodId }, {
      $set: { departmentId, schoolId: course?.schoolId || incoming.schoolId || '' }
    });
    // Revoke any older active HOD assignments for the incoming HOD, then create the new one
    await RoleAssignment.updateMany(
      { identifier: incomingHodId, role: 'hod', status: 'Active', endDate: { $lte: date } },
      { $set: { status: 'Inactive', endDate: date } }
    );
    const assignment = await RoleAssignment.create({
      collegeId: collegeOf(req), identifier: incomingHodId, name: incoming.name, role: 'hod',
      scopeType: 'department', scopeId: departmentId, startDate: date,
      endDate: req.body.until ? new Date(req.body.until) : null,
      status: 'Active', appointmentRef: String(authorityRef || ''),
      grantedBy: String(approvedBy || req.user.identifier),
      reason: note || `HOD handover effective ${date.toISOString().slice(0, 10)}`,
      createdBy: req.user.identifier
    });
    await Hod.updateOne({ hodId: incomingHodId }, { $set: { departmentId, schoolId: course?.schoolId || incoming.schoolId || '' } });
    await recordAuthority(req, {
      action: 'hod-change', entityType: 'Hod', entityId: departmentId,
      decisionBy: approvedBy || req.user.identifier,
      fromStatus: outgoingHodId, toStatus: incomingHodId,
      comment: `Effective ${date.toISOString().slice(0, 10)} · ${authorityRef || ''} · ${note || ''}`
    });
    res.json({
      message: 'HOD changed from the effective date',
      outgoing: outgoingHodId, incoming: incomingHodId,
      effectiveDate: date, assignment,
      note: 'Earlier approvals keep their recorded name; outgoing faculty assignments are unchanged'
    });
  } catch (error) {
    sendError(res, error, 'Could not change HOD');
  }
}

/** Configurable, college-specific approval rules. */
export async function approvalRules(req, res) {
  try {
    if (req.method === 'GET') {
      return res.json(await ApprovalRule.find({ collegeId: collegeOf(req) }).lean());
    }
    const action = String(req.body.action || '').trim();
    if (!['hodChange', 'resultPublish', 'refund', 'admitIssue', 'marksEdit'].includes(action)) {
      return res.status(400).json({ message: 'Invalid approval action' });
    }
    const doc = await ApprovalRule.findOneAndUpdate(
      { collegeId: collegeOf(req), action },
      {
        $set: {
          requiredRole: req.body.requiredRole || 'admin',
          requireReference: req.body.requireReference !== false,
          enabled: req.body.enabled !== false,
          effectiveFrom: req.body.effectiveFrom ? new Date(req.body.effectiveFrom) : new Date(),
          note: req.body.note || '', updatedBy: req.user.identifier
        }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();
    await recordAuthority(req, {
      action: 'approval-rule-update', entityType: 'ApprovalRule', entityId: action,
      decisionBy: req.user.identifier, toStatus: doc.enabled ? 'Enabled' : 'Disabled',
      comment: req.body.note || ''
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not manage approval rules');
  }
}

export async function createDean(req, res) {
  try {
    const { deanId, password, name, schoolId, collegeId, appointmentRef } = req.body;
    if (!deanId || !password) {
      return res.status(400).json({ message: 'deanId and password are required' });
    }
    // Get delegation for this admin
    const { default: AdminDelegation } = await import('../models/AdminDelegation.js');
    const delegation = await AdminDelegation.findOne({
      collegeId: collegeOf(req), identifier: req.user.identifier, status: 'Active'
    }).lean();
    // Guard: self-grant, appointmentRef, delegation
    const blocked = guard(req, 'dean', deanId, appointmentRef, delegation);
    if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    const doc = await Dean.create({
      deanId: String(deanId).trim(),
      password: await bcrypt.hash(String(password), 10),
      name: name || deanId,
      schoolId: schoolId || '',
      collegeId: collegeId || req.collegeId || 'MAIN',
      password: await bcrypt.hash(String(password), 10)
    });
    // Create RoleAssignment for the new Dean
    await RoleAssignment.create({
      collegeId: collegeOf(req),
      identifier: deanId,
      userId: doc._id.toString(),
      name: doc.name,
      role: 'dean',
      scopeType: 'school',
      scopeId: schoolId || '',
      startDate: new Date(),
      endDate: null,
      status: 'Active',
      appointmentRef: String(appointmentRef || '').trim(),
      grantedBy: req.user.identifier,
      delegatedBy: delegation?.reference || '',
      reason: '',
      isPrimary: true,
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'create-dean', entityType: 'Dean', entityId: deanId,
      decisionBy: req.user.identifier, toStatus: 'Active',
      comment: `Dean ${deanId} appointed in school ${schoolId || 'N/A'} under admin delegation`
    });
    const result = doc.toObject();
    delete result.password;
    res.status(201).json(result);
  } catch (error) {
    sendError(res, error, 'Could not create Dean');
  }
}

export async function updateDean(req, res) {
  try {
    const data = { ...req.body };
    if (data.password) data.password = await bcrypt.hash(data.password, 10);
    else delete data.password;
    delete data.collegeId;
    // college-filtered update — protect against cross-college mutation
    const doc = await Dean.findOneAndUpdate({ _id: req.params.id, ...collegeFilter(req) }, data, {
      new: true, runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Dean not found' });
    await recordAuthority(req, {
      action: 'update-dean', entityType: 'Dean', entityId: doc.deanId,
      decisionBy: req.user.identifier, toStatus: doc.accountStatus || 'Active',
      comment: req.body.reason || 'Dean profile updated'
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update Dean');
  }
}

export async function createExamCell(req, res) {
  try {
    const { examCellId, password, name, departmentId, collegeId, appointmentRef } = req.body;
    if (!examCellId || !password) {
      return res.status(400).json({ message: 'examCellId and password are required' });
    }
    // Get delegation for this admin
    const { default: AdminDelegation } = await import('../models/AdminDelegation.js');
    const delegation = await AdminDelegation.findOne({
      collegeId: collegeOf(req), identifier: req.user.identifier, status: 'Active'
    }).lean();
    // Guard: self-grant, appointmentRef, delegation
    const blocked = guard(req, 'examCell', examCellId, appointmentRef, delegation);
    if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    const doc = await ExamCell.create({
      examCellId: String(examCellId).trim(),
      password: await bcrypt.hash(String(password), 10),
      name: name || examCellId,
      departmentId: departmentId || '',
      collegeId: collegeId || req.collegeId || 'MAIN',
      password: await bcrypt.hash(String(password), 10)
    });
    // Create RoleAssignment for the new Exam Cell
    await RoleAssignment.create({
      collegeId: collegeOf(req),
      identifier: examCellId,
      userId: doc._id.toString(),
      name: doc.name,
      role: 'examCell',
      scopeType: 'college',
      scopeId: collegeOf(req),
      startDate: new Date(),
      endDate: null,
      status: 'Active',
      appointmentRef: String(appointmentRef || '').trim(),
      grantedBy: req.user.identifier,
      delegatedBy: delegation?.reference || '',
      reason: '',
      isPrimary: true,
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'create-exam-cell', entityType: 'ExamCell', entityId: examCellId,
      decisionBy: req.user.identifier, toStatus: 'Active',
      comment: `Exam Cell ${examCellId} appointed in college ${collegeOf(req)} under admin delegation`
    });
    const result = doc.toObject();
    delete result.password;
    res.status(201).json(result);
  } catch (error) {
    sendError(res, error, 'Could not create Exam Cell account');
  }
}

export async function updateExamCell(req, res) {
  try {
    const data = { ...req.body };
    if (data.password) data.password = await bcrypt.hash(data.password, 10);
    else delete data.password;
    delete data.collegeId;
    // college-filtered update — protect against cross-college mutation
    const doc = await ExamCell.findOneAndUpdate({ _id: req.params.id, ...collegeFilter(req) }, data, {
      new: true, runValidators: true
    }).select('-password').lean();
    if (!doc) return res.status(404).json({ message: 'Exam Cell account not found' });
    await recordAuthority(req, {
      action: 'update-exam-cell', entityType: 'ExamCell', entityId: doc.examCellId,
      decisionBy: req.user.identifier, toStatus: doc.accountStatus || 'Active',
      comment: req.body.reason || 'Exam Cell profile updated'
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update Exam Cell');
  }
}

export async function listDepartments(req, res) {
  try {
    const courseQuery = req.user.role === 'dean'
      ? { schoolId: req.user.schoolId }
      : collegeFilter(req);
    const [courses, hods, students, faculty, subjects] = await Promise.all([
      Course.find(courseQuery).sort({ courseId: 1 }).lean(),
      Hod.find(courseQuery).select('hodId name departmentId email -_id').lean(),
      Student.find(courseQuery).select('courseId -_id').lean(),
      Faculty.find(courseQuery).select('facultyId name departmentId -_id').lean(),
      SemesterIds()
    ]);
    const hodMap = Object.fromEntries(hods.map((h) => [h.departmentId, h]));
    const result = courses.map((course) => ({
      ...course,
      hod: hodMap[course.courseId] || null,
      students: students.filter((s) => s.courseId === course.courseId).length,
      faculty: faculty.filter((f) => f.departmentId === course.courseId).length,
      subjects: subjects.filter((s) => s.courseId === course.courseId).length
    }));
    res.json(result);
  } catch (error) {
    sendError(res, error, 'Could not fetch departments');
  }
}

async function SemesterIds() {
  const { default: Semester } = await import('../models/Semester.js');
  const semesters = await Semester.find().select('semesterId courseId -_id').lean();
  const subjects = await Subject.find().select('subjectId semesterId -_id').lean();
  const map = Object.fromEntries(semesters.map((s) => [s.semesterId, s.courseId]));
  return subjects.map((s) => ({ ...s, courseId: map[s.semesterId] || '' }));
}
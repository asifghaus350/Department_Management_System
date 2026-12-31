import mongoose from 'mongoose';
import Setting from '../models/Setting.js';
import RoleAssignment from '../models/RoleAssignment.js';
import FeeAuthority from '../models/FeeAuthority.js';
import FeeComplaint from '../models/FeeComplaint.js';
import DocumentComplaint from '../models/DocumentComplaint.js';
import ExamSession from '../models/ExamSession.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { getSettings, updateSettings, EDITABLE } from '../utils/settings.js';
import { sendError } from '../utils/crud.js';
import Student from '../models/Student.js';
import Semester from '../models/Semester.js';
import { collegeIdQuery, requestCollegeFilter } from '../middleware/collegeScope.js';
import { notifyDecision } from '../utils/notify.js';

// Semesters of the student's own programme and the published exam sessions of
// those semesters: the only values a document complaint may refer to.
async function studentDocumentScope(rollno) {
  const student = await Student.findOne({ rollno }).select('rollno courseId semesterId collegeId -_id').lean();
  if (!student) return null;
  const semesters = await Semester.find({ courseId: student.courseId || '__none__' }).select('semesterId name -_id').lean();
  const semesterIds = semesters.map((s) => s.semesterId);
  if (student.semesterId && !semesterIds.includes(student.semesterId)) {
    semesters.push({ semesterId: student.semesterId, name: student.semesterId });
    semesterIds.push(student.semesterId);
  }
  const sessions = await ExamSession.find({ semesterId: { $in: semesterIds }, status: 'Published' })
    .select('sessionId name semesterId -_id').sort({ createdAt: -1 }).lean();
  return { student, semesters, sessions };
}

const text = (value) => String(value ?? '').trim();

/* ------------------------- Fees (Accounts) ------------------------- */

export async function feeAuthority(req, res) {
  try {
    if (req.method === 'GET') {
      const rows = await FeeAuthority.find({ collegeId: collegeOf(req) }).lean();
      const access = await RoleAssignment.find({ collegeId: collegeOf(req), role: 'accounts', status: 'Active' })
        .select('identifier name appointmentRef startDate endDate -_id').lean();
      return res.json({ permitted: rows, access });
    }
    const identifier = text(req.body.identifier);
    if (!identifier) return res.status(400).json({ message: 'identifier is required' });
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot grant service access to yourself' });
    if (text(req.body.appointmentRef).length < 4) return res.status(400).json({ message: 'Accounts access needs an appointment reference' });
    const doc = await FeeAuthority.findOneAndUpdate(
      { collegeId: collegeOf(req), identifier },
      {
        $set: {
          permittedSettings: Array.isArray(req.body.permittedSettings) ? req.body.permittedSettings : ['feePaymentInfo'],
          allowedActions: Array.isArray(req.body.allowedActions) ? req.body.allowedActions : ['verifyPayment', 'concession', 'refund', 'manualPayment', 'complaintRouting'],
          appointmentRef: text(req.body.appointmentRef), grantedBy: text(req.body.grantedBy) || req.user.identifier,
          status: 'Active', createdBy: req.user.identifier
        }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();
    await RoleAssignment.updateMany(
      { identifier, role: 'accounts', status: 'Active' }, { $set: { status: 'Inactive', endDate: new Date() } }
    );
    await RoleAssignment.create({
      collegeId: collegeOf(req), identifier, name: text(req.body.name) || identifier,
      role: 'accounts', scopeType: 'college', scopeId: collegeOf(req),
      startDate: new Date(), endDate: req.body.endDate ? new Date(req.body.endDate) : null,
      status: 'Active', appointmentRef: text(req.body.appointmentRef),
      grantedBy: req.user.identifier, reason: 'Authorised Accounts access',
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'grant-accounts-access', entityType: 'FeeAuthority', entityId: identifier,
      decisionBy: req.body.grantedBy || req.user.identifier, toStatus: 'Active',
      comment: `Permitted settings: ${doc.permittedSettings.join(', ')} · ${doc.appointmentRef}`
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not manage Accounts authority');
  }
}

/** Accounts may change only the keys the College Admin explicitly permitted. */
export async function updateFeeSettings(req, res) {
  try {
    const authority = await FeeAuthority.findOne({
      collegeId: collegeOf(req), identifier: req.user.identifier, status: 'Active'
    }).lean();
    if (!authority) return res.status(403).json({ message: 'No Accounts authority record for this user' });
    const requested = Object.keys(req.body).filter((key) => !['authority', 'note'].includes(key));
    if (!requested.length) return res.status(400).json({ message: 'No setting was provided' });
    const denied = requested.filter((key) => !authority.permittedSettings.includes(key));
    if (denied.length) {
      return res.status(403).json({ message: `Not permitted to change: ${denied.join(', ')}`, permitted: authority.permittedSettings });
    }
    // Permitted is not enough: a key must also be a real institution setting,
    // otherwise the request would report success while saving nothing.
    const unsupported = requested.filter((key) => !EDITABLE.includes(key));
    if (unsupported.length) {
      return res.status(400).json({
        message: `Not an editable setting: ${unsupported.join(', ')}. Late fine is set on each fee structure.`,
        editable: EDITABLE
      });
    }
    const patch = Object.fromEntries(requested.map((key) => [key, req.body[key]]));
    const doc = await updateSettings(patch);
    await recordAuthority(req, {
      action: 'accounts-fee-settings', entityType: 'Setting', entityId: 'global',
      decisionBy: req.user.identifier, toStatus: 'Updated', comment: `Changed ${requested.join(', ')}`
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update permitted fee settings');
  }
}

export async function feeComplaintQueue(req, res) {
  try {
    // Accounts sees only its own college's complaints (HA3).
    const query = await requestCollegeFilter(req, 'rollno');
    if (req.query.queue) query.queue = req.query.queue;
    if (req.query.status) query.status = req.query.status;
    const rows = await FeeComplaint.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows.map((row) => ({
      ...row,
      referenceNo: row.reference,
      verification: row.verificationStatus
    })));
  } catch (error) {
    sendError(res, error, 'Could not load complaint queue');
  }
}

export async function routeFeeComplaint(req, res) {
  try {
    const queue = text(req.body.queue);
    if (!['Accounts', 'Examination', 'Technical'].includes(queue)) return res.status(400).json({ message: 'Invalid queue' });
    const patch = { queue, routedBy: req.user.identifier };
    if (req.body.verificationStatus) patch.verificationStatus = req.body.verificationStatus;
    if (req.body.status && !['In review', 'Resolved', 'Rejected'].includes(req.body.status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    // Routing work to a queue puts an open complaint in review.
    patch.status = req.body.status || 'In review';
    // A routed complaint can only be moved while it is still open; a closed
    // complaint must not be silently reopened by re-routing it.
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Complaint not found' });
    const inCollege = { _id: req.params.id, ...await requestCollegeFilter(req, 'rollno') };
    const doc = await FeeComplaint.findOneAndUpdate(
      { ...inCollege, status: { $in: ['Open', 'In review'] } },
      { $set: patch },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) {
      const exists = await FeeComplaint.exists(inCollege);
      return res.status(exists ? 409 : 404).json({
        message: exists ? 'This complaint is already closed' : 'Complaint not found'
      });
    }
    await recordAuthority(req, {
      action: 'route-fee-complaint', entityType: 'FeeComplaint', entityId: doc.reference,
      decisionBy: req.user.identifier, toStatus: queue, comment: req.body.note || ''
    });
    res.json({ ...doc, referenceNo: doc.reference, verification: doc.verificationStatus });
  } catch (error) {
    sendError(res, error, 'Could not route complaint');
  }
}

/* ------------------------- Exams (Exam Cell) ------------------------- */

/** Admin sets up an approved exam session; the academic decision is recorded. */
export async function examSessionApproval(req, res) {
  try {
    const fields = {
      sessionId: text(req.body.sessionId), name: text(req.body.name),
      academicYear: text(req.body.academicYear), semesterId: text(req.body.semesterId),
      courseId: text(req.body.courseId), centre: text(req.body.centre),
      registrationOpen: req.body.registrationOpen ? new Date(req.body.registrationOpen) : new Date(),
      registrationDeadline: req.body.registrationDeadline ? new Date(req.body.registrationDeadline) : new Date(Date.now() + 7 * 864e5),
      examFee: Number(req.body.examFee) || 0,
      schedulePublished: Boolean(req.body.schedulePublished),
      admitReleaseDate: req.body.admitReleaseDate ? new Date(req.body.admitReleaseDate) : new Date(Date.now() + 7 * 864e5),
      status: 'Published', active: true
    };
    if (!fields.sessionId || !fields.name || !fields.semesterId) return res.status(400).json({ message: 'sessionId, name and semesterId are required' });
    const doc = await ExamSession.findOneAndUpdate({ sessionId: fields.sessionId }, { $set: fields }, {
      new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true
    }).lean();
    await recordAuthority(req, {
      action: 'approve-exam-session', entityType: 'ExamSession', entityId: fields.sessionId,
      decisionBy: text(req.body.approvedBy) || req.user.identifier,
      enteredBy: req.user.identifier, toStatus: 'Published',
      comment: `Approved by ${text(req.body.approvedBy) || req.user.identifier}, entered by ${req.user.identifier}`
    });
    res.json({ ...doc, approvedBy: text(req.body.approvedBy) || req.user.identifier, enteredBy: req.user.identifier });
  } catch (error) {
    sendError(res, error, 'Could not approve exam session');
  }
}

/** Admin grants Exam Cell service access to an existing staff account. */
export async function examCellAccess(req, res) {
  try {
    const identifier = text(req.body.identifier);
    if (!identifier) return res.status(400).json({ message: 'identifier is required' });
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot grant service access to yourself' });
    if (text(req.body.appointmentRef).length < 4) return res.status(400).json({ message: 'Exam Cell access needs an appointment reference' });
    const doc = await RoleAssignment.create({
      collegeId: collegeOf(req), identifier, name: text(req.body.name) || identifier,
      role: 'examCell', scopeType: req.body.departmentId ? 'department' : 'college',
      scopeId: text(req.body.departmentId) || collegeOf(req),
      startDate: new Date(), endDate: req.body.endDate ? new Date(req.body.endDate) : null,
      status: 'Active', appointmentRef: text(req.body.appointmentRef),
      grantedBy: req.user.identifier, reason: 'Authorised Exam Cell access', createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'grant-examcell-access', entityType: 'RoleAssignment', entityId: String(doc._id),
      decisionBy: req.body.approvedBy || req.user.identifier, toStatus: 'Active',
      comment: text(req.body.appointmentRef)
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not grant Exam Cell access');
  }
}

/** Student raises a technical complaint with an immediate reference number. */
export async function createDocumentComplaint(req, res) {
  try {
    const { kind, description } = req.body;
    if (!['admitCard', 'result'].includes(kind)) return res.status(400).json({ message: 'Complaint must be about admitCard or result' });
    if (text(description).length < 10) return res.status(400).json({ message: 'Describe the problem in a sentence or two' });
    const scope = await studentDocumentScope(req.user.identifier);
    if (!scope) return res.status(404).json({ message: 'Student record not found' });
    const semesterId = text(req.body.semesterId) || scope.student.semesterId || '';
    const sessionId = text(req.body.sessionId);
    if (semesterId && !scope.semesters.some((s) => s.semesterId === semesterId)) {
      return res.status(400).json({ message: 'Choose one of your own semesters' });
    }
    if (kind === 'admitCard' && !sessionId) return res.status(400).json({ message: 'Choose the exam session of the admit card' });
    if (sessionId) {
      const session = scope.sessions.find((s) => s.sessionId === sessionId);
      if (!session) return res.status(400).json({ message: 'Choose one of your published exam sessions' });
      if (semesterId && session.semesterId !== semesterId) return res.status(400).json({ message: 'That exam session belongs to another semester' });
    }
    const duplicate = await DocumentComplaint.findOne({
      rollno: req.user.identifier, kind, sessionId, semesterId, status: { $in: ['Open', 'In review'] }
    }).select('reference -_id').lean();
    if (duplicate) {
      return res.status(409).json({ message: `You already have an open complaint for this (${duplicate.reference})`, code: 'DUPLICATE_COMPLAINT', reference: duplicate.reference });
    }
    const doc = await DocumentComplaint.create({
      reference: reference('DOC'), rollno: req.user.identifier, collegeId: scope.student.collegeId || 'MAIN', kind,
      sessionId, semesterId, description: text(description)
    });
    res.status(201).json({ ...doc.toObject(), referenceNo: doc.reference, verification: doc.verificationStatus });
  } catch (error) {
    sendError(res, error, 'Could not submit document complaint');
  }
}

export async function documentComplaints(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.query.kind) query.kind = req.query.kind;
    const roles = (req.user.roles?.length ? req.user.roles : [{ role: req.user.role }]).map((r) => r.role);
    if (roles.includes('student')) query.rollno = req.user.identifier;
    else if (roles.includes('examCell') || roles.includes('admin')) query.collegeId = collegeIdQuery(collegeOf(req));
    else return res.status(403).json({ message: 'You do not have permission for this action' });
    const rows = await DocumentComplaint.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows.map((row) => ({ ...row, referenceNo: row.reference, verification: row.verificationStatus })));
  } catch (error) {
    sendError(res, error, 'Could not load document complaints');
  }
}

// GET /api/student/document-complaints/options: dropdown values for the form.
export async function documentComplaintOptions(req, res) {
  try {
    const scope = await studentDocumentScope(req.user.identifier);
    if (!scope) return res.status(404).json({ message: 'Student record not found' });
    res.json({ currentSemesterId: scope.student.semesterId || '', semesters: scope.semesters, sessions: scope.sessions });
  } catch (error) {
    sendError(res, error, 'Could not load complaint options');
  }
}

export async function decideDocumentComplaint(req, res) {
  try {
    const status = text(req.body.status);
    if (!['In review', 'Resolved', 'Rejected'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Complaint not found' });
    // A decision is final (MA12): Resolved and Rejected complaints are closed.
    // The open status is part of the update, so two decisions cannot both win.
    const inCollege = { _id: req.params.id, collegeId: collegeIdQuery(collegeOf(req)) };
    const current = await DocumentComplaint.findOne(inCollege).select('status').lean();
    if (!current) return res.status(404).json({ message: 'Complaint not found' });
    if (!['Open', 'In review'].includes(current.status)) {
      return res.status(409).json({ message: `This complaint is already ${current.status.toLowerCase()}`, code: 'ALREADY_DECIDED' });
    }
    const doc = await DocumentComplaint.findOneAndUpdate(
      { ...inCollege, status: { $in: ['Open', 'In review'] } },
      {
        $set: {
          status, response: text(req.body.response),
          verificationStatus: req.body.verificationStatus || 'In verification',
          handledBy: req.user.identifier, handledAt: new Date()
        }
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(409).json({ message: 'This complaint was decided meanwhile', code: 'ALREADY_DECIDED' });
    await recordAuthority(req, {
      action: 'decide-document-complaint', entityType: 'DocumentComplaint', entityId: doc.reference,
      decisionBy: req.user.identifier, toStatus: status, comment: doc.response
    });
    await notifyDecision({
      recipient: doc.rollno,
      title: status === 'In review' ? 'Document complaint in review' : `Document complaint ${status.toLowerCase()}`,
      message: `Your complaint ${doc.reference} is ${status.toLowerCase()}${doc.response ? `: ${doc.response}` : '.'}`,
      reference: doc.reference, recordId: doc.reference,
      createdBy: req.user.identifier, collegeId: doc.collegeId || collegeOf(req)
    });
    res.json({ ...doc, referenceNo: doc.reference, verification: doc.verificationStatus });
  } catch (error) {
    sendError(res, error, 'Could not update document complaint');
  }
}

export async function examAuthorityOverview(req, res) {
  try {
    const [sessions, access, complaints] = await Promise.all([
      ExamSession.find().sort({ createdAt: -1 }).limit(50).lean(),
      RoleAssignment.find({ role: 'examCell', status: 'Active' }).select('identifier name appointmentRef startDate endDate -_id').lean(),
      DocumentComplaint.find().sort({ createdAt: -1 }).limit(50).lean()
    ]);
    res.json({ sessions, access, complaints });
  } catch (error) {
    sendError(res, error, 'Could not load exam authority overview');
  }
}

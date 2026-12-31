import mongoose from 'mongoose';
import LeaveRequest from '../models/LeaveRequest.js';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Course from '../models/Course.js';
import { sendError } from '../utils/crud.js';
import { emitSync } from '../realtime/index.js';
import { requestCollegeFilter } from '../middleware/collegeScope.js';
import { notifyDecision } from '../utils/notify.js';
import { collegeOf } from '../utils/authority.js';
import { parseStrictDate } from '../utils/validate.js';

const MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean };

export async function createLeave(req, res) {
  try {
    const { type, fromDate, toDate, reason } = req.body;
    if (!fromDate || !toDate || !reason) {
      return res.status(400).json({ message: 'fromDate, toDate and reason are required' });
    }
    // Real calendar days only (no 2027-02-30), and the period cannot end
    // before it starts (MA2).
    const from = parseStrictDate(fromDate);
    const to = parseStrictDate(toDate);
    if (!from || !to) return res.status(400).json({ message: 'Enter valid from and to dates' });
    if (to < from) return res.status(400).json({ message: 'The "to" date cannot be before the "from" date' });
    const TYPES = LeaveRequest.schema.path('type').enumValues;
    if (type && !TYPES.includes(type)) return res.status(400).json({ message: `Choose a type: ${TYPES.join(', ')}` });
    if (typeof reason !== 'string' || !reason.trim()) return res.status(400).json({ message: 'Give a reason' });
    if (reason.trim().length > 1000) return res.status(400).json({ message: 'Keep the reason under 1000 characters' });
    const Model = MODELS[req.user.role];
    const applicant = Model ? await Model.findById(req.user.id).select('name courseId departmentId -_id').lean() : null;
    const doc = await LeaveRequest.create({
      collegeId: collegeOf(req),
      applicantId: req.user.identifier,
      applicantName: req.user.name,
      role: req.user.role,
      departmentId: applicant?.courseId || applicant?.departmentId || req.user.departmentId || '',
      type: type || 'Leave',
      fromDate: from,
      toDate: to,
      reason
    });
    emitSync('leave.requested', { users: [doc.applicantId], roles: ['hod', 'dean', 'admin'] },
      { resourceId: doc._id, version: 1 });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit request');
  }
}

export async function listLeaves(req, res) {
  try {
    const review = req.query.scope === 'review' && ['admin', 'dean', 'hod'].includes(req.user.role);
    // Reviewers see only their own college's requests (HA3).
    const query = review ? await requestCollegeFilter(req, 'applicantId', ['student', 'faculty', 'hod', 'dean', 'admin']) : { applicantId: req.user.identifier, role: req.user.role };
    if (review && req.user.role === 'hod') query.departmentId = req.user.departmentId;
    if (review && req.user.role === 'dean') {
      const departments = await Course.find({ schoolId: req.user.schoolId }).select('courseId -_id').lean();
      query.departmentId = { $in: departments.map((d) => d.courseId) };
    }
    if (req.query.status) query.status = req.query.status;
    res.json(await LeaveRequest.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch requests');
  }
}

export async function reviewLeave(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'status must be Approved or Rejected' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    // Another college's request is "not found" for this reviewer (HA3).
    const inCollege = { _id: req.params.id, ...await requestCollegeFilter(req, 'applicantId', ['student', 'faculty', 'hod', 'dean', 'admin']) };
    const current = await LeaveRequest.findOne(inCollege).lean();
    if (!current) return res.status(404).json({ message: 'Request not found' });
    if (req.user.role === 'hod' && current.departmentId !== req.user.departmentId) {
      return res.status(404).json({ message: 'Request not found' });
    }
    if (req.user.role === 'dean' && !await Course.exists({
      courseId: current.departmentId, schoolId: req.user.schoolId
    })) {
      return res.status(404).json({ message: 'Request not found' });
    }
    if (current.status === 'Withdrawn') return res.status(409).json({ message: 'The applicant withdrew this request', code: 'WITHDRAWN' });
    // A decision is final (MA12): only a pending request can be decided, and
    // the status is part of the update so two reviewers cannot both decide.
    if (current.status !== 'Pending') return res.status(409).json({ message: `This request is already ${current.status.toLowerCase()}`, code: 'ALREADY_DECIDED' });
    const doc = await LeaveRequest.findOneAndUpdate(
      { ...inCollege, status: 'Pending', ...(req.user.role === 'hod' ? { departmentId: req.user.departmentId } : {}) },
      { status, remark: remark || '', reviewedBy: req.user.identifier, reviewedAt: new Date() },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(409).json({ message: 'This request was decided or withdrawn meanwhile', code: 'ALREADY_DECIDED' });
    await notifyDecision({
      recipient: doc.applicantId, role: doc.role,
      title: `${doc.type || 'Leave'} request ${status.toLowerCase()}`,
      message: `Your ${String(doc.type || 'leave').toLowerCase()} request for ${new Date(doc.fromDate).toLocaleDateString('en-IN')} – ${new Date(doc.toDate).toLocaleDateString('en-IN')} was ${status.toLowerCase()}${doc.remark ? `: ${doc.remark}` : '.'}`,
      reference: `LV-${doc._id}`,
      link: doc.role === 'student' ? `/student/requests?ref=${encodeURIComponent(`LV-${doc._id}`)}` : `/${doc.role}/leave`,
      recordId: String(doc._id), createdBy: req.user.identifier, collegeId: doc.collegeId || req.collegeId
    });
    emitSync(status === 'Approved' ? 'leave.approved' : 'leave.rejected', {
      users: [doc.applicantId], roles: ['hod', 'dean', 'admin']
    }, { resourceId: doc._id, version: Date.now() });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review request');
  }
}

// POST /api/leave-requests/:id/withdraw: the applicant takes back a request
// that nobody has decided yet. Atomic on status, so it cannot race a review.
export async function withdrawLeave(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const mine = { _id: req.params.id, applicantId: req.user.identifier, role: req.user.role };
    const doc = await LeaveRequest.findOneAndUpdate(
      { ...mine, status: 'Pending' },
      { $set: { status: 'Withdrawn', withdrawnAt: new Date() } },
      { new: true }
    ).lean();
    if (doc) return res.json(doc);
    if (await LeaveRequest.exists(mine)) return res.status(409).json({ message: 'Only a pending request can be withdrawn', code: 'NOT_PENDING' });
    res.status(404).json({ message: 'Request not found' });
  } catch (error) {
    sendError(res, error, 'Could not withdraw request');
  }
}

import { randomBytes } from 'node:crypto';
import fs from 'fs';
import mongoose from 'mongoose';
import path from 'path';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Course from '../models/Course.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import { sendError } from '../utils/crud.js';
import { collegeOf, recordAuthority } from '../utils/authority.js';
import { parseStrictDate } from '../utils/validate.js';
import { requestCollegeFilter } from '../middleware/collegeScope.js';
import { notifyDecision } from '../utils/notify.js';
import { uploadDir, uploadDocuments } from '../config/upload.js';

const MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean };

// Sensitive fields are never edited directly - they go through an approval workflow.
const REQUESTABLE = {
  student: ['name', 'dob', 'photo', 'academicRecord'],
  faculty: ['name', 'qualification'],
  hod: ['name', 'qualification'],
  dean: ['name', 'qualification'],
  admin: ['name']
};

// Fields that need supporting evidence (ID proof, certificate, mark sheet...).
const NEEDS_DOCUMENT = ['name', 'dob', 'academicRecord'];

// academicRecord is a free-text report of a wrong academic entry (marks,
// subject, semester...). Approving it records the decision; the actual
// correction is made by staff in the owning module.
const NOT_AUTO_APPLIED = ['academicRecord'];

// Fields whose correction is made by hand in the academic record; approving
// them needs a note saying what was changed.
export const isManualCorrection = (field) => NOT_AUTO_APPLIED.includes(field);

// Checks that an approved correction can be written to the account. Returns an
// error ({ status, message }) or null. Used by the review here and by the
// support desk, so both apply a correction the same way.
export function correctionBlocker(request) {
  if (NOT_AUTO_APPLIED.includes(request.field)) return null;
  if (!(REQUESTABLE[request.role] || []).includes(request.field)) return { status: 400, message: 'This field cannot be changed' };
  if (!MODELS[request.role]) return { status: 400, message: 'This account type cannot be corrected here' };
  return null;
}

// Writes an approved correction to the account (name, DOB, …).
export async function applyCorrection(request) {
  const blocked = correctionBlocker(request);
  if (blocked) return blocked;
  if (NOT_AUTO_APPLIED.includes(request.field)) return null;
  const user = await MODELS[request.role].findById(request.userId);
  if (!user) return { status: 404, message: 'Account not found' };
  user[request.field] = request.field === 'dob' ? new Date(request.requestedValue) : request.requestedValue;
  await user.save();
  return null;
}

const asText = (value) => (typeof value === 'string' ? value.trim() : '');
const fileUrl = (file) => `/uploads/${file.filename}`;

function removeUploads(req) {
  const files = Object.values(req.files || {}).flat();
  for (const file of files) fs.unlink(path.join(uploadDir, file.filename), () => {});
}

async function routingFor(user) {
  if (user.role === 'student') {
    const student = await Student.findById(user.id).select('courseId schoolId').lean();
    const course = student?.courseId
      ? await Course.findOne({ courseId: student.courseId }).select('schoolId').lean()
      : null;
    return { departmentId: student?.courseId || '', schoolId: student?.schoolId || course?.schoolId || '' };
  }
  return { departmentId: user.departmentId || '', schoolId: user.schoolId || '' };
}

// Which pending requests a reviewer may see and decide.
// Reviewers only ever see requests of their own college (HA3), then their
// own department/school rules.
async function reviewerScope(req) {
  const user = req.user;
  const notSelf = { $nor: [{ userId: user.id, role: user.role }], ...await requestCollegeFilter(req, 'identifier', ['student', 'faculty', 'hod', 'dean', 'admin']) };
  if (user.role === 'admin') return notSelf;
  if (user.role === 'hod') {
    return { ...notSelf, departmentId: user.departmentId || '__none__', role: { $in: ['student', 'faculty'] } };
  }
  if (user.role === 'dean') return { ...notSelf, schoolId: user.schoolId || '__none__' };
  return { _id: null };
}

function displayValue(field, value) {
  if (!value) return '';
  if (field === 'dob') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10);
  }
  return String(value);
}

export const createRequest = [
  uploadDocuments.fields([{ name: 'documents', maxCount: 3 }, { name: 'photo', maxCount: 1 }]),
  async (req, res) => {
    try {
      const field = asText(req.body.field);
      const allowed = REQUESTABLE[req.user.role] || [];
      if (!allowed.includes(field)) {
        removeUploads(req);
        return res.status(400).json({ message: 'This field cannot be requested' });
      }

      const documents = (req.files?.documents || []).map((file) => ({
        name: file.originalname,
        file: fileUrl(file),
        size: file.size,
        mimeType: file.mimetype
      }));
      const photo = req.files?.photo?.[0];

      let requestedValue = asText(req.body.value);
      if (field === 'photo') {
        if (!photo) {
          removeUploads(req);
          return res.status(400).json({ message: 'Please attach the new photo' });
        }
        requestedValue = fileUrl(photo);
      }
      if (field === 'dob') {
        // Strict: 2005-02-30 is refused, not rolled over to 2 March.
        const date = parseStrictDate(requestedValue);
        if (!date || date > new Date()) {
          removeUploads(req);
          return res.status(400).json({ message: 'Enter a valid date of birth' });
        }
        requestedValue = date.toISOString().slice(0, 10);
      }
      if (!requestedValue) {
        removeUploads(req);
        return res.status(400).json({ message: 'Proposed correction is required' });
      }
      if (requestedValue.length > 300) {
        removeUploads(req);
        return res.status(400).json({ message: 'Keep the proposed correction under 300 characters' });
      }

      const reason = asText(req.body.reason);
      if (reason.length < 3) {
        removeUploads(req);
        return res.status(400).json({ message: 'Please provide a reason for this change' });
      }
      if (reason.length > 1000) {
        removeUploads(req);
        return res.status(400).json({ message: 'Keep the reason under 1000 characters' });
      }
      if (req.user.role === 'student' && NEEDS_DOCUMENT.includes(field) && !documents.length) {
        removeUploads(req);
        return res.status(400).json({ message: 'Attach a supporting document (PDF, JPG or PNG)' });
      }

      const existing = await ProfileChangeRequest.findOne({ userId: req.user.id, field, status: 'pending' });
      if (existing) {
        removeUploads(req);
        return res.status(409).json({ message: 'A pending request already exists for this field' });
      }

      const Model = MODELS[req.user.role];
      const user = await Model.findById(req.user.id).lean();
      if (!user) {
        removeUploads(req);
        return res.status(404).json({ message: 'Account not found' });
      }

      // For an academic-record error the student states what the record shows now.
      const currentValue = field === 'academicRecord'
        ? asText(req.body.currentValue)
        : displayValue(field, user[field]);
      if (field === 'academicRecord' && !currentValue) {
        removeUploads(req);
        return res.status(400).json({ message: 'Describe what the record currently shows' });
      }
      if (String(currentValue || '').length > 300) {
        removeUploads(req);
        return res.status(400).json({ message: 'Keep the current value under 300 characters' });
      }

      const routing = await routingFor(req.user);
      const doc = await ProfileChangeRequest.create({
        // Time plus a random part: two requests in the same millisecond still
        // get different references (B14).
        reference: `PCR-${Date.now().toString(36).toUpperCase()}${randomBytes(2).toString('hex').toUpperCase()}`,
        userId: req.user.id,
        role: req.user.role,
        identifier: req.user.identifier,
        name: user.name || req.user.name || '',
        collegeId: collegeOf(req),
        ...routing,
        field,
        currentValue,
        requestedValue,
        reason,
        documents
      });
      res.status(201).json(doc);
    } catch (error) {
      if (error?.code === 11000 && String(error.message).includes('one_pending_change_per_field')) {
        removeUploads(req);
        return res.status(409).json({ message: 'A pending request already exists for this field' });
      }
      removeUploads(req);
      sendError(res, error, 'Could not submit change request');
    }
  }
];

export async function listMyRequests(req, res) {
  try {
    const requests = await ProfileChangeRequest.find({ userId: req.user.id, role: req.user.role })
      .sort({ createdAt: -1 }).lean();
    res.json(requests);
  } catch (error) {
    sendError(res, error, 'Could not fetch change requests');
  }
}

export async function listAllRequests(req, res) {
  try {
    const requests = await ProfileChangeRequest.find({ ...await reviewerScope(req), status: 'pending' })
      .sort({ createdAt: 1 }).lean();
    res.json(requests);
  } catch (error) {
    sendError(res, error, 'Could not fetch pending requests');
  }
}

export async function reviewRequest(req, res) {
  try {
    const { status } = req.body;
    const reviewNote = asText(req.body.reviewNote);
    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Status must be approved or rejected' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const request = await ProfileChangeRequest.findOne({ _id: req.params.id, ...await reviewerScope(req) });
    if (!request) return res.status(404).json({ message: 'Request not found' });
    if (request.status !== 'pending') return res.status(409).json({ message: 'This request was already reviewed' });
    if (status === 'rejected' && reviewNote.length < 3) {
      return res.status(400).json({ message: 'Please give a reason for rejecting the request' });
    }
    if (status === 'approved' && NOT_AUTO_APPLIED.includes(request.field) && reviewNote.length < 3) {
      return res.status(400).json({ message: 'Describe the correction made to the academic record' });
    }

    if (status === 'approved') {
      const blocked = correctionBlocker(request);
      if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    }

    // Decide atomically while still pending (B4): a request the student
    // withdrew meanwhile, or one another reviewer just decided, is left alone
    // and nothing is written to the account.
    const decided = await ProfileChangeRequest.findOneAndUpdate(
      { _id: request._id, status: 'pending' },
      { $set: { status, reviewedBy: req.user.identifier, reviewNote, reviewedAt: new Date() } },
      { new: true }
    );
    if (!decided) return res.status(409).json({ message: 'This request was withdrawn or reviewed meanwhile', code: 'ALREADY_DECIDED' });
    if (status === 'approved') {
      const failed = await applyCorrection(decided);
      if (failed) {
        // The account could not be changed: put the request back as it was.
        await ProfileChangeRequest.updateOne({ _id: decided._id, status: 'approved' },
          { $set: { status: 'pending', reviewedBy: '', reviewNote: '', reviewedAt: null } });
        return res.status(failed.status).json({ message: failed.message });
      }
    }
    await recordAuthority(req, {
      action: `profile-correction-${status}`,
      entityType: 'ProfileChangeRequest',
      entityId: request.reference || request._id,
      decisionBy: req.body.authority || req.user.identifier,
      fromStatus: 'pending',
      toStatus: status,
      comment: reviewNote,
      departmentId: request.departmentId
    });
    await notifyDecision({
      recipient: decided.identifier, role: decided.role,
      title: `Profile correction ${status}`,
      message: `Your request to change ${decided.field} was ${status}${reviewNote ? `: ${reviewNote}` : '.'}`,
      reference: decided.reference || `PCR-${decided._id}`,
      link: decided.role === 'student' ? `/student/requests?ref=${encodeURIComponent(decided.reference || `PCR-${decided._id}`)}` : `/${decided.role}/profile`,
      recordId: String(decided._id), createdBy: req.user.identifier, collegeId: decided.collegeId || req.collegeId
    });

    res.json(decided);
  } catch (error) {
    sendError(res, error, 'Could not review change request');
  }
}

// POST /api/profile-requests/:id/withdraw: the requester takes back a pending
// correction. Atomic on status, so it cannot race a review.
export async function withdrawRequest(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const mine = { _id: req.params.id, userId: req.user.id, role: req.user.role };
    const doc = await ProfileChangeRequest.findOneAndUpdate(
      { ...mine, status: 'pending' },
      { $set: { status: 'withdrawn', withdrawnAt: new Date() } },
      { new: true }
    ).lean();
    if (doc) return res.json(doc);
    if (await ProfileChangeRequest.exists(mine)) return res.status(409).json({ message: 'Only a pending request can be withdrawn', code: 'NOT_PENDING' });
    res.status(404).json({ message: 'Request not found' });
  } catch (error) {
    sendError(res, error, 'Could not withdraw request');
  }
}

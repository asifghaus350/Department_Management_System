import mongoose from 'mongoose';
import RequestThread from '../models/RequestThread.js';
import Notification from '../models/Notification.js';
import FeeComplaint from '../models/FeeComplaint.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import AdmitCardCorrection from '../models/AdmitCardCorrection.js';
import RevaluationRequest from '../models/RevaluationRequest.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import LeaveRequest from '../models/LeaveRequest.js';
import CertificateRequest from '../models/CertificateRequest.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { sendError } from '../utils/crud.js';

// A conversation may only be attached to a request that really exists. The
// owner is always derived from that record, never from request parameters.
const BY_REFERENCE = {
  fee: [FeeComplaint, 'rollno'],
  profile: [ProfileChangeRequest, 'identifier'],
  admitCard: [AdmitCardCorrection, 'rollno']
};
const BY_ID = {
  revaluation: ['RV', RevaluationRequest, 'rollno'],
  attendance: ['AC', AttendanceCorrection, 'rollno'],
  leave: ['LV', LeaveRequest, 'applicantId'],
  certificate: ['CR', CertificateRequest, 'rollno'],
  elective: ['EL', ElectiveRegistration, 'rollno']
};

async function requestOwner(kind, reference) {
  if (BY_REFERENCE[kind]) {
    const [model, field] = BY_REFERENCE[kind];
    const row = await model.findOne({ reference }).select(`${field} -_id`).lean();
    return String(row?.[field] || '').trim();
  }
  const spec = BY_ID[kind];
  if (!spec) return '';
  const [prefix, model, field] = spec;
  const id = String(reference).startsWith(`${prefix}-`) ? String(reference).slice(prefix.length + 1) : String(reference);
  if (!mongoose.isValidObjectId(id)) return '';
  const row = await model.findById(id).select(`${field} -_id`).lean();
  return String(row?.[field] || '').trim();
}

const deny = (res) => res.status(404).json({ message: 'Request thread not found' });

// GET /api/requests/:kind/:reference/thread — messages for one request (owner or reviewer).
export async function getThread(req, res) {
  try {
    const { kind, reference } = req.params;
    const thread = await RequestThread.findOne({ kind, reference }).lean();
    if (!thread) return deny(res);
    if (req.user.role === 'student' && thread.rollno !== req.user.identifier) return deny(res);
    res.json(thread);
  } catch (error) {
    sendError(res, error, 'Could not load request thread');
  }
}

// POST /api/requests/:kind/:reference/reply — the student replies to a
// clarification on their own request, or a reviewer replies to the student.
export async function replyToThread(req, res) {
  try {
    const { kind, reference } = req.params;
    const message = String(req.body.message || '').trim();
    if (!message) return res.status(400).json({ message: 'Reply message is required' });

    let thread = await RequestThread.findOne({ kind, reference });
    const owner = thread ? String(thread.rollno || '') : await requestOwner(kind, reference);
    if (!owner) return deny(res);
    if (req.user.role === 'student' && owner !== req.user.identifier) return deny(res);

    if (!thread) thread = await RequestThread.create({ kind, reference, rollno: owner, messages: [] });
    thread.messages.push({
      author: req.user.identifier,
      role: req.user.role,
      message,
      at: new Date()
    });
    await thread.save();

    const recipient = req.user.role === 'student'
      ? (thread.messages.find((m) => m.role !== 'student')?.author || '')
      : owner;
    if (recipient) {
      try {
        await Notification.create({
          title: 'New reply on your request',
          message: `There is a new reply on request ${reference}.`,
          audience: req.user.role === 'student' ? 'student' : req.user.role,
          recipient,
          category: 'request',
          link: `/student/requests?ref=${encodeURIComponent(reference)}`,
          recordId: reference,
          collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
          createdBy: req.user.identifier
        });
      } catch (error) {
        console.error('Thread notification could not be saved:', error.message);
      }
    }

    res.status(201).json(thread);
  } catch (error) {
    sendError(res, error, 'Could not save reply');
  }
}

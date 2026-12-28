import mongoose from 'mongoose';
import DocumentComplaint from '../models/DocumentComplaint.js';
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
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import { sendError } from '../utils/crud.js';
import { collegeOwns } from '../middleware/collegeScope.js';

// Who may read and answer a thread besides its owner: only the offices that
// decide that kind of request, inside the owner's college, and for HOD / Dean /
// Faculty only within their own department, school or subject assignment.
const REVIEWERS = {
  fee: ['admin', 'accounts'],
  profile: ['admin', 'hod', 'dean'],
  admitCard: ['admin', 'examCell'],
  document: ['admin', 'examCell'],
  revaluation: ['admin', 'examCell'],
  attendance: ['admin', 'hod', 'faculty'],
  leave: ['admin', 'hod', 'dean'],
  certificate: ['admin', 'hod', 'dean'],
  elective: ['admin', 'hod']
};

// A conversation may only be attached to a request that really exists. The
// owner is always derived from that record, never from request parameters.
const BY_REFERENCE = {
  fee: [FeeComplaint, 'rollno'],
  profile: [ProfileChangeRequest, 'identifier'],
  admitCard: [AdmitCardCorrection, 'rollno'],
  document: [DocumentComplaint, 'rollno']
};
const BY_ID = {
  revaluation: ['RV', RevaluationRequest, 'rollno'],
  attendance: ['AC', AttendanceCorrection, 'rollno'],
  leave: ['LV', LeaveRequest, 'applicantId'],
  certificate: ['CR', CertificateRequest, 'rollno'],
  elective: ['EL', ElectiveRegistration, 'rollno']
};

// The source request record for a thread, or null.
async function requestRecord(kind, reference) {
  if (BY_REFERENCE[kind]) {
    const [model] = BY_REFERENCE[kind];
    const byRef = await model.findOne({ reference }).lean();
    if (byRef) return byRef;
    // Older profile requests have no stored reference; My Requests addresses
    // them as PCR-<record id>.
    const legacy = kind === 'profile' && /^PCR-([a-f0-9]{24})$/i.exec(String(reference));
    return legacy ? model.findOne({ _id: legacy[1], $or: [{ reference: { $in: ['', null] } }, { reference: { $exists: false } }] }).lean() : null;
  }
  const spec = BY_ID[kind];
  if (!spec) return null;
  const [prefix, model] = spec;
  const id = String(reference).startsWith(`${prefix}-`) ? String(reference).slice(prefix.length + 1) : String(reference);
  if (!mongoose.isValidObjectId(id)) return null;
  return model.findById(id).lean();
}

function ownerOf(kind, record) {
  const field = (BY_REFERENCE[kind] || [])[1] || (BY_ID[kind] || [])[2];
  return field ? String(record?.[field] || '').trim() : '';
}

const rolesOf = (user) => (user.roles?.length ? user.roles.map((r) => r.role) : [user.role]);

// The role under which this user may review the thread, or '' if none.
async function reviewerRole(user, kind, record, owner) {
  const allowed = (REVIEWERS[kind] || []).filter((role) => rolesOf(user).includes(role));
  if (!allowed.length || !record) return '';
  const person = await Student.findOne({ rollno: owner }).select('courseId schoolId collegeId -_id').lean()
    || await Faculty.findOne({ facultyId: owner }).select('departmentId schoolId collegeId -_id').lean();
  if (!person || !collegeOwns(user.collegeId, person.collegeId)) return '';
  const department = person.courseId || person.departmentId || '';
  for (const role of allowed) {
    if (role === 'hod' && department && department === user.departmentId) return role;
    if (role === 'dean' && person.schoolId && person.schoolId === user.schoolId) return role;
    if (role === 'faculty' && record.facultyId && record.facultyId === user.identifier) return role;
    if (['admin', 'accounts', 'examCell'].includes(role)) return role;
  }
  return '';
}

// Owner (role 'owner') or an in-scope reviewer (their role); '' means no access.
async function accessFor(req, kind, reference) {
  const record = await requestRecord(kind, reference);
  const owner = ownerOf(kind, record);
  if (!owner) return { owner: '', as: '' };
  if (owner === req.user.identifier && ['student', 'faculty'].includes(req.user.role)) return { owner, as: 'owner' };
  if (req.user.role === 'student') return { owner, as: '' };
  return { owner, as: await reviewerRole(req.user, kind, record, owner) };
}

const NOTIFY_AUDIENCES = ['admin', 'dean', 'hod', 'faculty', 'student', 'examCell'];
const deny = (res) => res.status(404).json({ message: 'Request thread not found' });

// GET /api/requests/:kind/:reference/thread — messages for one request (owner or reviewer).
export async function getThread(req, res) {
  try {
    const { kind, reference } = req.params;
    const thread = await RequestThread.findOne({ kind, reference }).lean();
    if (!thread) return deny(res);
    const { as } = await accessFor(req, kind, reference);
    if (!as) return deny(res);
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

    const { owner, as } = await accessFor(req, kind, reference);
    if (!owner || !as) return deny(res);
    let thread = await RequestThread.findOne({ kind, reference });

    if (!thread) thread = await RequestThread.create({ kind, reference, rollno: owner, messages: [] });
    const authorRole = as === 'owner' ? req.user.role : as;
    thread.messages.push({
      author: req.user.identifier,
      role: authorRole,
      message,
      at: new Date()
    });
    await thread.save();

    // The owner's reply goes to the latest reviewer who wrote in the thread;
    // a reviewer's reply goes to the owner. The notification's audience is
    // the RECIPIENT's role, otherwise the recipient's bell never shows it.
    const lastReviewer = [...thread.messages].reverse().find((m) => m.author !== owner);
    const toOwner = as !== 'owner';
    const recipient = toOwner ? owner : (lastReviewer?.author || '');
    const ownerRole = (await Student.exists({ rollno: owner })) ? 'student' : 'faculty';
    const recipientRole = toOwner ? ownerRole : lastReviewer?.role;
    if (recipient && recipientRole) {
      try {
        await Notification.create({
          title: toOwner ? 'New reply on your request' : 'The requester replied',
          message: `There is a new reply on request ${reference}.`,
          // Personal (recipient is set). A designated office role that the bell
          // does not list (e.g. accounts) falls back to 'all', which still
          // reaches only this recipient.
          audience: NOTIFY_AUDIENCES.includes(recipientRole) ? recipientRole : 'all',
          recipient,
          category: 'request',
          link: recipientRole === 'student' ? `/student/requests?ref=${encodeURIComponent(reference)}` : '',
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

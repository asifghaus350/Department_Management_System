import mongoose from 'mongoose';
import Announcement from '../models/Announcement.js';
import SupportRequest from '../models/SupportRequest.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import FeeComplaint from '../models/FeeComplaint.js';
import FeeAdjustment from '../models/FeeAdjustment.js';
import AdmitCardCorrection from '../models/AdmitCardCorrection.js';
import RevaluationRequest from '../models/RevaluationRequest.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';

const text = (value) => String(value ?? '').trim();
const OWNER = {
  profile: 'Department Office',
  fee: 'Accounts',
  admitCard: 'Exam Cell',
  revaluation: 'Faculty/HOD'
};
const OWNER_ROLES = {
  'Department Office': ['hod'],
  Accounts: ['accounts'],
  'Exam Cell': ['examCell'],
  'Faculty/HOD': ['faculty', 'hod']
};

const openStatuses = {
  profile: ['pending'],
  fee: ['Open', 'In review'],
  admitCard: ['Pending'],
  revaluation: ['Pending', 'Applied', 'In Progress']
};

/** Build/track support rows from the existing request collections. */
export async function syncSupport(req, res) {
  try {
    const [profile, fee, admit, revaluation] = await Promise.all([
      ProfileChangeRequest.find({ status: 'pending' }).lean(),
      FeeComplaint.find({ status: { $in: openStatuses.fee } }).lean(),
      AdmitCardCorrection.find({ status: { $in: openStatuses.admitCard } }).lean(),
      RevaluationRequest.find({ status: { $in: openStatuses.revaluation } }).lean()
    ]);
    const sources = [
      ...profile.map((r) => ({ kind: 'profile', r, ref: r.reference || String(r._id), rollno: r.identifier, title: `${r.field} correction`, requestType: r.field })),
      ...fee.map((r) => ({ kind: 'fee', r, ref: r.reference || String(r._id), rollno: r.rollno, title: `Fee complaint Â· ${r.type}`, requestType: r.type })),
      ...admit.map((r) => ({ kind: 'admitCard', r, ref: r.reference || String(r._id), rollno: r.rollno, title: `Admit card Â· ${r.field}`, requestType: r.field })),
      ...revaluation.map((r) => ({ kind: 'revaluation', r, ref: String(r._id), rollno: r.rollno, title: `Marks review Â· ${r.subjectId}`, requestType: 'marks review' }))
    ];
    let created = 0;
    for (const source of sources) {
      const exists = await SupportRequest.exists({ kind: source.kind, sourceRef: source.ref });
      if (exists) continue;
      await SupportRequest.create({
        reference: source.ref.startsWith('SUP-') ? source.ref : `SUP-${source.ref}`,
        collegeId: collegeOf(req), kind: source.kind, sourceRef: source.ref,
        rollno: source.rollno, title: source.title, requestType: source.requestType,
        currentOwner: OWNER[source.kind], status: 'Open',
        history: [{ action: 'Received', actor: source.rollno, role: 'student', fromOwner: '', toOwner: OWNER[source.kind], note: 'Routed by system rule', at: source.r.createdAt || new Date() }]
      });
      created += 1;
    }
    res.json({ message: `${created} new support request(s) tracked`, tracked: sources.length });
  } catch (error) {
    sendError(res, error, 'Could not sync support queue');
  }
}

const pendingDuration = (row) => {
  const since = row.forwardedAt || row.createdAt;
  const hours = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 3600000));
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
};

const view = (row) => ({
  ...row.toObject ? row.toObject() : row,
  referenceNo: row.reference,
  pendingDuration: pendingDuration(row),
  open: ['Open', 'In review', 'Forwarded'].includes(row.status)
});

/** Admin/support queue with reference, type, owner, pending duration and status. */
export async function queue(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.query.owner) query.currentOwner = req.query.owner;
    if (req.query.kind) query.kind = req.query.kind;
    const rows = await SupportRequest.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows.map(view));
  } catch (error) {
    sendError(res, error, 'Could not load support queue');
  }
}

export async function mine(req, res) {
  try {
    const rows = await SupportRequest.find({ rollno: req.user.identifier }).sort({ createdAt: -1 }).lean();
    res.json(rows.map((row) => ({
      ...view(row),
      displayStatus: row.status === 'Forwarded' && row.currentOwner === 'Accounts' ? 'Pending with Accounts' : row.status,
      finalResponse: ['Resolved', 'Rejected'].includes(row.status) ? row.response : ''
    })));
  } catch (error) {
    sendError(res, error, 'Could not load your support requests');
  }
}

export async function assign(req, res) {
  try {
    const owner = text(req.body.owner);
    if (!owner) return res.status(400).json({ message: 'Owner is required' });
    const doc = await SupportRequest.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Support request not found' });
    const from = doc.currentOwner;
    doc.currentOwner = owner;
    doc.assignedBy = req.user.identifier;
    doc.status = 'In review';
    doc.history.push({ action: 'Assigned', actor: req.user.identifier, role: req.user.role, fromOwner: from, toOwner: owner, note: text(req.body.note), at: new Date() });
    await doc.save();
    await recordAuthority(req, {
      action: 'support-assign', entityType: 'SupportRequest', entityId: doc.reference,
      decisionBy: req.user.identifier, fromStatus: from, toStatus: owner, comment: text(req.body.note)
    });
    res.json(view(doc));
  } catch (error) {
    sendError(res, error, 'Could not assign request');
  }
}

/** Forwarding keeps the request open until the new owner records a decision. */
export async function forward(req, res) {
  try {
    const toOwner = text(req.body.toOwner);
    if (!toOwner) return res.status(400).json({ message: 'Target owner is required' });
    const doc = await SupportRequest.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Support request not found' });
    if (['Resolved', 'Rejected'].includes(doc.status)) return res.status(409).json({ message: 'This request is already closed' });
    const from = doc.currentOwner;
    doc.currentOwner = toOwner;
    doc.status = 'Forwarded';
    doc.forwardedBy = req.user.identifier;
    doc.forwardedAt = new Date();
    doc.forwardNote = text(req.body.note);
    doc.history.push({ action: 'Forwarded', actor: req.user.identifier, role: req.user.role, fromOwner: from, toOwner, note: doc.forwardNote, at: new Date() });
    await doc.save();
    await recordAuthority(req, {
      action: 'support-forward', entityType: 'SupportRequest', entityId: doc.reference,
      decisionBy: req.user.identifier, fromStatus: from, toStatus: toOwner,
      comment: `${doc.forwardNote || 'Forwarded'} â€” remains open until decision`
    });
    res.json({ ...view(doc), open: true });
  } catch (error) {
    sendError(res, error, 'Could not forward request');
  }
}

async function applyDecisionToSource(row, decision, req) {
  const status = decision === 'Approved' ? 'Resolved' : decision;
  const byRef = mongoose.isValidObjectId(row.sourceRef)
    ? { $or: [{ reference: row.sourceRef }, { _id: row.sourceRef }] }
    : { reference: row.sourceRef };
  if (row.kind === 'profile') {
    await ProfileChangeRequest.updateOne(
      byRef,
      {
        $set: {
          status: decision === 'Approved' ? 'approved' : 'rejected',
          reviewedBy: req.user.identifier, reviewNote: text(req.body.response) || decision,
          reviewedAt: new Date()
        }
      }
    );
  } else if (row.kind === 'fee') {
    await FeeComplaint.updateOne(
      byRef,
      { $set: { status, response: text(req.body.response), handledBy: req.user.identifier, handledAt: new Date() } }
    );
    // A verified decision may also change the financial record (refund/concession).
    const amount = Number(req.body.amount) || 0;
    if (decision === 'Approved' && amount > 0) {
      const complaint = await FeeComplaint.findOne(byRef).select('semesterId -_id').lean();
      await FeeAdjustment.create({
        rollno: row.rollno,
        semesterId: text(req.body.semesterId) || complaint?.semesterId || '-',
        type: ['Refund', 'Concession', 'Scholarship', 'Waiver', 'Adjustment'].includes(req.body.adjustmentType) ? req.body.adjustmentType : 'Adjustment',
        amount,
        reason: text(req.body.response) || 'Approved fee complaint',
        approvedBy: req.user.identifier
      });
    }
  } else if (row.kind === 'admitCard') {
    await AdmitCardCorrection.updateOne(
      byRef,
      { $set: { status: decision === 'Approved' ? 'Approved' : 'Rejected', remark: text(req.body.response), reviewedBy: req.user.identifier, reviewedAt: new Date() } }
    );
  } else if (row.kind === 'revaluation') {
    await RevaluationRequest.updateOne(
      mongoose.isValidObjectId(row.sourceRef) ? { _id: row.sourceRef } : { _id: new mongoose.Types.ObjectId() },
      { $set: { status: decision === 'Approved' ? 'Approved' : 'Rejected', remark: text(req.body.response), reviewedBy: req.user.identifier, reviewedAt: new Date() } }
    );
  }
}

/** Only the current responsible office can close a request. */
export async function decide(req, res) {
  try {
    const decision = text(req.body.decision);
    if (!['Approved', 'Rejected'].includes(decision)) return res.status(400).json({ message: 'Decision must be Approved or Rejected' });
    const doc = await SupportRequest.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Support request not found' });
    const mine = (req.user.roles?.length ? req.user.roles : [{ role: req.user.role }]).map((r) => r.role);
    const allowed = OWNER_ROLES[doc.currentOwner] || [];
    if (!allowed.some((role) => mine.includes(role))) {
      return res.status(403).json({ message: `Only ${doc.currentOwner} can decide this request` });
    }
    doc.decision = decision;
    doc.status = decision === 'Approved' ? 'Resolved' : 'Rejected';
    doc.decisionBy = req.user.identifier;
    doc.decisionAt = new Date();
    doc.response = text(req.body.response);
    doc.history.push({ action: `Decision: ${decision}`, actor: req.user.identifier, role: req.user.role, fromOwner: doc.currentOwner, toOwner: '', note: doc.response, at: new Date() });
    await doc.save();
    await applyDecisionToSource(doc, decision, req);
    await recordAuthority(req, {
      action: 'support-decision', entityType: 'SupportRequest', entityId: doc.reference,
      decisionBy: req.user.identifier, fromStatus: 'Forwarded', toStatus: doc.status, comment: doc.response
    });
    res.json({ ...view(doc), finalResponse: doc.response });
  } catch (error) {
    sendError(res, error, 'Could not record decision');
  }
}

/** Admin administrative notice with publish/expiry/sender/attachment. */
export async function createNotice(req, res) {
  try {
    const { title, content, audienceScope = 'all', publishDate, expiresAt, sender } = req.body;
    if (!title || !content) return res.status(400).json({ message: 'title and content are required' });
    if (expiresAt && new Date(expiresAt) <= new Date()) return res.status(400).json({ message: 'Expiry must be in the future' });
    const attachment = req.file ? `/uploads/${req.file.filename}` : text(req.body.attachmentUrl);
    const doc = await Announcement.create({
      title: text(title),
      content: text(content),
      audienceScope,
      schoolId: text(req.body.schoolId),
      departmentId: text(req.body.departmentId),
      programmeId: text(req.body.programmeId),
      batch: text(req.body.batch),
      section: text(req.body.section),
      subjectId: text(req.body.subjectId),
      sender: text(sender) || req.user.identifier,
      publishDate: publishDate ? new Date(publishDate) : new Date(),
      date: new Date(),
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      published: true,
      attachments: attachment ? [{ name: req.file?.originalname || 'attachment', file: attachment, size: req.file?.size || 0 }] : []
    });
    await recordAuthority(req, {
      action: 'publish-notice', entityType: 'Announcement', entityId: String(doc._id),
      decisionBy: req.user.identifier, toStatus: 'Published',
      comment: `${audienceScope} Â· ${text(sender) || req.user.identifier}`
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not publish notice');
  }
}

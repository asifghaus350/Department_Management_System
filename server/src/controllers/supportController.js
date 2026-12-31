import mongoose from 'mongoose';
import Announcement from '../models/Announcement.js';
import SupportRequest from '../models/SupportRequest.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import FeeComplaint from '../models/FeeComplaint.js';
import FeeAdjustment from '../models/FeeAdjustment.js';
import AdmitCardCorrection from '../models/AdmitCardCorrection.js';
import RevaluationRequest from '../models/RevaluationRequest.js';
import Notification from '../models/Notification.js';
import { applyCorrection, correctionBlocker, isManualCorrection } from './profileRequestController.js';
import { completeAdmitCorrection, admitCorrectionBlocker } from './examCellController.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';
import Student from '../models/Student.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';
import { notifyDecision } from '../utils/notify.js';

const text = (value) => String(value ?? '').trim();
const OWNER = {
  profile: 'Department Office',
  fee: 'Accounts',
  admitCard: 'Exam Cell',
  revaluation: 'Faculty/HOD'
};
const CLOSED = ['Resolved', 'Rejected'];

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
  // The RevaluationRequest statuses that are still open.
  revaluation: ['Pending', 'Under Review']
};

const SOURCE_MODEL = {
  profile: ProfileChangeRequest, fee: FeeComplaint, admitCard: AdmitCardCorrection, revaluation: RevaluationRequest
};
// How a closed source request ends its support row.
const SOURCE_OUTCOME = {
  profile: { approved: 'Resolved', rejected: 'Rejected', withdrawn: 'Rejected' },
  fee: { Resolved: 'Resolved', Rejected: 'Rejected' },
  admitCard: { Approved: 'Resolved', Rejected: 'Rejected' },
  revaluation: { Approved: 'Resolved', Rejected: 'Rejected' }
};

const sourceQuery = (sourceRef) => (mongoose.isValidObjectId(sourceRef)
  ? { $or: [{ reference: sourceRef }, { _id: sourceRef }] }
  : { reference: sourceRef });

/**
 * Close support rows whose request was already decided (or withdrawn) in its
 * own module (B5). Otherwise the student kept seeing "Open" with a growing
 * pending time, and a later desk decision marked it "Approved" although the
 * request had been rejected or withdrawn. Returns how many rows it closed.
 */
async function settleDecidedSources(rows) {
  let settled = 0;
  for (const row of rows) {
    if (CLOSED.includes(row.status) || !SOURCE_MODEL[row.kind]) continue;
    const source = await SOURCE_MODEL[row.kind].findOne(sourceQuery(row.sourceRef))
      .select('status remark response reviewNote reviewedBy handledBy').lean();
    const outcome = source ? SOURCE_OUTCOME[row.kind][source.status] : null;
    if (!outcome) continue;
    const withdrawn = source.status === 'withdrawn';
    const note = withdrawn ? 'Withdrawn by the student' : (source.response || source.remark || source.reviewNote || '');
    const done = await SupportRequest.updateOne(
      { _id: row._id, status: { $nin: CLOSED } },
      {
        $set: {
          status: outcome,
          decision: withdrawn ? 'Withdrawn' : (outcome === 'Resolved' ? 'Approved' : 'Rejected'),
          decisionBy: source.reviewedBy || source.handledBy || (withdrawn ? row.rollno : ''),
          decisionAt: new Date(),
          response: note
        },
        $push: { history: { action: withdrawn ? 'Withdrawn' : `Decided by ${row.currentOwner || OWNER[row.kind]}`, actor: 'system', role: 'system', fromOwner: row.currentOwner || '', toOwner: '', note, at: new Date() } }
      }
    );
    settled += done.modifiedCount;
  }
  return settled;
}

/**
 * Create tracking rows for open requests in the existing request collections.
 * `rollnos` limits the work to those students (a student's own page);
 * `college` limits it to students of that college (the admin queue). Each row
 * is stamped with the student's own college, never the caller's.
 */
async function trackSources({ rollnos = null, college = null } = {}) {
  const byStudent = rollnos ? { $in: rollnos } : undefined;
  const [profile, fee, admit, revaluation] = await Promise.all([
    ProfileChangeRequest.find({ status: 'pending', role: 'student', ...(byStudent ? { identifier: byStudent } : {}) }).lean(),
    FeeComplaint.find({ status: { $in: openStatuses.fee }, ...(byStudent ? { rollno: byStudent } : {}) }).lean(),
    AdmitCardCorrection.find({ status: { $in: openStatuses.admitCard }, ...(byStudent ? { rollno: byStudent } : {}) }).lean(),
    RevaluationRequest.find({ status: { $in: openStatuses.revaluation }, ...(byStudent ? { rollno: byStudent } : {}) }).lean()
  ]);
  const sources = [
    ...profile.map((r) => ({ kind: 'profile', r, ref: r.reference || String(r._id), rollno: r.identifier, title: `${r.field} correction`, requestType: r.field })),
    ...fee.map((r) => ({ kind: 'fee', r, ref: r.reference || String(r._id), rollno: r.rollno, title: `Fee complaint · ${r.type}`, requestType: r.type })),
    ...admit.map((r) => ({ kind: 'admitCard', r, ref: r.reference || String(r._id), rollno: r.rollno, title: `Admit card · ${r.field}`, requestType: r.field })),
    ...revaluation.map((r) => ({ kind: 'revaluation', r, ref: String(r._id), rollno: r.rollno, title: `Marks review · ${r.subjectId}`, requestType: 'marks review' }))
  ].filter((source) => source.rollno);
  const students = await Student.find({
    rollno: { $in: [...new Set(sources.map((s) => s.rollno))] },
    ...(college ? { collegeId: collegeIdQuery(college) } : {})
  }).select('rollno collegeId -_id').lean();
  const collegeByRoll = Object.fromEntries(students.map((s) => [s.rollno, s.collegeId || 'MAIN']));
  let created = 0;
  let tracked = 0;
  for (const source of sources) {
    if (!collegeByRoll[source.rollno]) continue;
    tracked += 1;
    const exists = await SupportRequest.exists({ kind: source.kind, sourceRef: source.ref });
    if (exists) continue;
    try {
      await SupportRequest.create({
        reference: source.ref.startsWith('SUP-') ? source.ref : `SUP-${source.ref}`,
        collegeId: collegeByRoll[source.rollno], kind: source.kind, sourceRef: source.ref,
        rollno: source.rollno, title: source.title, requestType: source.requestType,
        currentOwner: OWNER[source.kind], status: 'Open',
        history: [{ action: 'Received', actor: source.rollno, role: 'student', fromOwner: '', toOwner: OWNER[source.kind], note: 'Routed by system rule', at: source.r.createdAt || new Date() }]
      });
      created += 1;
    } catch (error) {
      // A concurrent tracker created the same row (unique kind+sourceRef).
      if (error?.code !== 11000) throw error;
    }
  }
  return { created, tracked };
}

/** Admin: track open requests of this college's students. */
export async function syncSupport(req, res) {
  try {
    const { created, tracked } = await trackSources({ college: collegeOf(req) });
    res.json({ message: `${created} new support request(s) tracked`, tracked });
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
    const college = { collegeId: collegeIdQuery(collegeOf(req)) };
    await settleDecidedSources(await SupportRequest.find({ ...college, status: { $nin: CLOSED } }).lean());
    const query = { ...college };
    if (typeof req.query.status === 'string' && req.query.status) query.status = req.query.status;
    if (typeof req.query.owner === 'string' && req.query.owner) query.currentOwner = req.query.owner;
    if (typeof req.query.kind === 'string' && req.query.kind) query.kind = req.query.kind;
    const rows = await SupportRequest.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows.map(view));
  } catch (error) {
    sendError(res, error, 'Could not load support queue');
  }
}

export async function mine(req, res) {
  try {
    // The student's own open requests are tracked on demand, so the page never
    // waits for an admin sync before showing where a request is.
    await trackSources({ rollnos: [req.user.identifier] });
    await settleDecidedSources(await SupportRequest.find({ rollno: req.user.identifier, status: { $nin: CLOSED } }).lean());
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
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Support request not found' });
    const doc = await SupportRequest.findOne({ _id: req.params.id, collegeId: collegeIdQuery(collegeOf(req)) });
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
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Support request not found' });
    const doc = await SupportRequest.findOne({ _id: req.params.id, collegeId: collegeIdQuery(collegeOf(req)) });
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
      comment: `${doc.forwardNote || 'Forwarded'} — remains open until decision`
    });
    res.json({ ...view(doc), open: true });
  } catch (error) {
    sendError(res, error, 'Could not forward request');
  }
}

const OPEN_FEE = ['Open', 'In review'];
const OPEN_REVALUATION = ['Pending', 'Under Review'];

// Checks a support decision against the request it is about, before anything
// is written. Returns { error } to refuse, or { apply } to run once the
// support row has been closed. Every write below only changes a source that is
// still open, so a decision already taken in its own module (Accounts, Exam
// Cell, Department Office) or a request the student withdrew is never
// overwritten, and money is moved at most once.
async function prepareSourceDecision(row, decision, req) {
  const response = text(req.body.response);
  const approved = decision === 'Approved';
  const byRef = mongoose.isValidObjectId(row.sourceRef)
    ? { $or: [{ reference: row.sourceRef }, { _id: row.sourceRef }] }
    : { reference: row.sourceRef };
  const reviewed = { reviewedBy: req.user.identifier, reviewedAt: new Date() };

  if (row.kind === 'profile') {
    const request = await ProfileChangeRequest.findOne(byRef).lean();
    if (request?.status === 'pending' && approved) {
      if (isManualCorrection(request.field) && response.length < 3) {
        return { error: { status: 400, message: 'Describe the correction made to the academic record' } };
      }
      const blocked = correctionBlocker(request);
      if (blocked) return { error: blocked };
    }
    return {
      apply: async () => {
        const done = await ProfileChangeRequest.findOneAndUpdate(
          { ...byRef, status: 'pending' },
          { $set: { status: approved ? 'approved' : 'rejected', reviewNote: response || decision, ...reviewed } },
          { new: true }
        ).lean();
        // An approved correction is written to the account, as a review in
        // the Department Office would do.
        if (done && approved) await applyCorrection(done);
      }
    };
  }

  if (row.kind === 'fee') {
    return {
      apply: async () => {
        const done = await FeeComplaint.findOneAndUpdate(
          { ...byRef, status: { $in: OPEN_FEE } },
          { $set: { status: approved ? 'Resolved' : 'Rejected', response, handledBy: req.user.identifier, handledAt: new Date() } },
          { new: true }
        ).lean();
        // A refund/concession only when this decision closed the complaint.
        const amount = Number(req.body.amount) || 0;
        if (done && approved && amount > 0) {
          await FeeAdjustment.create({
            rollno: row.rollno,
            semesterId: text(req.body.semesterId) || done.semesterId || '-',
            type: ['Refund', 'Concession', 'Scholarship', 'Waiver', 'Adjustment'].includes(req.body.adjustmentType) ? req.body.adjustmentType : 'Adjustment',
            amount,
            reason: response || 'Approved fee complaint',
            approvedBy: req.user.identifier
          });
        }
      }
    };
  }

  if (row.kind === 'admitCard') {
    const correction = await AdmitCardCorrection.findOne(byRef).lean();
    const blocked = admitCorrectionBlocker(correction, decision);
    if (blocked) return { error: blocked };
    return {
      apply: async () => {
        const done = await AdmitCardCorrection.findOneAndUpdate(
          { ...byRef, status: 'Pending' },
          { $set: { status: decision, remark: response, ...reviewed } },
          { new: true, runValidators: true }
        ).lean();
        // Same follow-up as the Exam Cell review: the card is corrected and
        // reissued, and the student is told.
        if (done) await completeAdmitCorrection(done, decision, req);
      }
    };
  }

  if (row.kind === 'revaluation') {
    const id = mongoose.isValidObjectId(row.sourceRef) ? row.sourceRef : null;
    const request = id ? await RevaluationRequest.findById(id).lean() : null;
    const open = request && OPEN_REVALUATION.includes(request.status);
    // Approving a revaluation means entering the revised marks, which only the
    // Exam Cell revaluation review does. Approving it here would mark it
    // approved with no marks and lock the Exam Cell out of it.
    if (open && approved) {
      return { error: { status: 409, code: 'USE_EXAM_CELL_REVIEW', message: 'Approve a marks review in the Exam Cell revaluation queue, where the revised marks are entered. It can be rejected here.' } };
    }
    return {
      apply: async () => {
        if (!open) return;
        const done = await RevaluationRequest.findOneAndUpdate(
          { _id: id, status: { $in: OPEN_REVALUATION } },
          { $set: { status: 'Rejected', remark: response, ...reviewed } },
          { new: true }
        ).lean();
        if (done) {
          await Notification.create({
            title: 'Revaluation request not accepted',
            message: `Your revaluation request for ${done.subjectId} (${done.sessionId}) was not accepted.${response ? ` Remark: ${response}` : ''} Your published marks are unchanged.`,
            audience: 'student', recipient: done.rollno, category: 'result', link: '/student/results',
            recordId: done.sessionId, collegeId: row.collegeId || collegeOf(req), createdBy: req.user.identifier
          });
        }
      }
    };
  }
  return { apply: async () => {} };
}

/** Only the current responsible office can close a request, and only once. */
export async function decide(req, res) {
  try {
    const decision = text(req.body.decision);
    if (!['Approved', 'Rejected'].includes(decision)) return res.status(400).json({ message: 'Decision must be Approved or Rejected' });
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Support request not found' });
    const doc = await SupportRequest.findOne({ _id: req.params.id, collegeId: collegeIdQuery(collegeOf(req)) });
    if (!doc) return res.status(404).json({ message: 'Support request not found' });
    const mine = (req.user.roles?.length ? req.user.roles : [{ role: req.user.role }]).map((r) => r.role);
    const allowed = OWNER_ROLES[doc.currentOwner] || [];
    if (!allowed.some((role) => mine.includes(role))) {
      return res.status(403).json({ message: `Only ${doc.currentOwner} can decide this request` });
    }
    if (CLOSED.includes(doc.status)) return res.status(409).json({ message: 'This request is already closed', code: 'ALREADY_DECIDED' });
    // Decided or withdrawn in its own module: the row is closed with that
    // real outcome (B5) instead of a desk decision that never reached the
    // request, and the caller is told so. Nothing else is changed.
    if (await settleDecidedSources([doc])) {
      const settled = await SupportRequest.findById(doc._id).lean();
      return res.json({
        ...view(settled), finalResponse: settled.response, alreadyDecided: true,
        message: `This request was already ${settled.decision === 'Withdrawn' ? 'withdrawn by the student' : `decided by ${doc.currentOwner}`}; its outcome is recorded here`
      });
    }

    const prepared = await prepareSourceDecision(doc, decision, req);
    if (prepared.error) {
      const { status, ...body } = prepared.error;
      return res.status(status).json(body);
    }

    // Close the row atomically: of two simultaneous decisions only one wins,
    // so the source is changed (and money moved) at most once.
    const response = text(req.body.response);
    const status = decision === 'Approved' ? 'Resolved' : 'Rejected';
    const fromOwner = doc.currentOwner;
    const closed = await SupportRequest.findOneAndUpdate(
      { _id: doc._id, status: { $nin: CLOSED } },
      {
        $set: { decision, status, decisionBy: req.user.identifier, decisionAt: new Date(), response },
        $push: { history: { action: `Decision: ${decision}`, actor: req.user.identifier, role: req.user.role, fromOwner, toOwner: '', note: response, at: new Date() } }
      },
      { new: true }
    );
    if (!closed) return res.status(409).json({ message: 'This request is already closed', code: 'ALREADY_DECIDED' });
    await prepared.apply();
    await recordAuthority(req, {
      action: 'support-decision', entityType: 'SupportRequest', entityId: closed.reference,
      decisionBy: req.user.identifier, fromStatus: 'Forwarded', toStatus: closed.status, comment: closed.response
    });
    await notifyDecision({
      recipient: closed.rollno,
      title: `Request ${closed.status.toLowerCase()}`,
      message: `Your request ${closed.reference}${closed.title ? ` (${closed.title})` : ''} was ${decision.toLowerCase()}${closed.response ? `: ${closed.response}` : '.'}`,
      reference: closed.reference, link: '/student/notices-support', recordId: closed.reference,
      createdBy: req.user.identifier, collegeId: closed.collegeId || collegeOf(req)
    });
    res.json({ ...view(closed), finalResponse: closed.response });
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
      collegeId: collegeOf(req),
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
      comment: `${audienceScope} · ${text(sender) || req.user.identifier}`
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not publish notice');
  }
}

import Bus from '../models/Bus.js';
import TransportPass from '../models/TransportPass.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import mongoose from 'mongoose';
import { crudHandlers, sendError } from '../utils/crud.js';
import { collegeQuery } from '../middleware/collegeScope.js';
import { notifyDecision } from '../utils/notify.js';
import { collegeOf } from '../utils/authority.js';
import { getSettings } from '../utils/settings.js';
import { parseStrictDate } from '../utils/validate.js';

// Buses and passes belong to one college: a member can only book a bus of
// their own college, and the office only sees and decides its own passes.
// Bus create/update/delete go through crudHandlers, which scopes by collegeId.

export const buses = crudHandlers(Bus, 'busNo');

export async function listBuses(req, res) {
  try {
    res.json(await Bus.find({ collegeId: collegeQuery(req) }).sort({ busNo: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch buses');
  }
}

export async function applyPass(req, res) {
  try {
    // A disabled service is hidden in the portal; the API refuses it too.
    const settings = await getSettings();
    if (settings.services?.transport !== true) return res.status(403).json({ message: 'Transport service is not enabled', code: 'SERVICE_DISABLED' });
    const { busNo, startDate, endDate } = req.body;
    if (typeof busNo !== 'string' || !busNo || !endDate) return res.status(400).json({ message: 'busNo and endDate are required' });
    const bus = await Bus.findOne({ busNo, collegeId: collegeQuery(req) }).lean();
    if (!bus) return res.status(404).json({ message: 'Bus not found' });
    if (bus.status && bus.status !== 'Active') return res.status(400).json({ message: 'This bus is not taking passes' });
    // Real calendar days only (B20): 2027-02-30 is refused, not rolled over.
    const start = startDate ? parseStrictDate(startDate) : new Date();
    const end = parseStrictDate(endDate);
    if (!start || !end) return res.status(400).json({ message: 'Invalid dates' });
    if (end <= start || end <= new Date()) return res.status(400).json({ message: 'Valid-until date must be in the future and after the start date' });
    const DAY = 86400000;
    if (start < new Date(Date.now() - 31 * DAY)) return res.status(400).json({ message: 'The start date cannot be more than a month in the past' });
    if (end - start > 366 * DAY) return res.status(400).json({ message: 'A pass can be valid for at most one year' });
    // A request nobody decided before its valid-until date can never be used.
    // It is closed as Expired so it no longer blocks a new application.
    await TransportPass.updateMany(
      { memberId: req.user.identifier, status: 'Pending', endDate: { $lt: new Date() } },
      { $set: { status: 'Expired', remark: 'Expired before a decision was made' } }
    );
    // One open pass per member: a Pending request or an Active pass not yet ended.
    const open = await TransportPass.findOne({
      memberId: req.user.identifier,
      $or: [{ status: 'Pending' }, { status: 'Active', endDate: { $gte: new Date() } }]
    }).select('busNo status -_id').lean();
    if (open) {
      return res.status(409).json({ message: `You already have a ${open.status.toLowerCase()} pass for bus ${open.busNo}`, code: 'DUPLICATE_PASS' });
    }

    const isFaculty = req.user.role === 'faculty';
    const Model = isFaculty ? Faculty : Student;
    const key = isFaculty ? 'facultyId' : 'rollno';
    const member = await Model.findOne({ [key]: req.user.identifier }).select('name -_id').lean();

    const doc = await TransportPass.create({
      collegeId: collegeOf(req),
      memberId: req.user.identifier,
      memberName: member?.name || req.user.name,
      memberRole: isFaculty ? 'faculty' : 'student',
      busNo,
      routeName: bus.routeName,
      startDate: start,
      endDate: end,
      // The fee comes from the bus route set by the office; a fee sent by
      // the applicant is ignored.
      fee: Number(bus.fee) || 0,
      status: 'Pending'
    });
    res.status(201).json(doc);
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: 'You already have a pending pass request', code: 'DUPLICATE_PASS' });
    }
    sendError(res, error, 'Could not apply for pass');
  }
}

export async function listPasses(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.user.role === 'student' || req.user.role === 'faculty') query.memberId = req.user.identifier;
    else query.collegeId = collegeQuery(req);
    res.json(await TransportPass.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch passes');
  }
}

export async function updatePass(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Pass not found' });
    const { status, fee } = req.body;
    const current = await TransportPass.findOne({ _id: req.params.id, collegeId: collegeQuery(req) }).lean();
    if (!current) return res.status(404).json({ message: 'Pass not found' });
    const data = {};
    if (status && status !== current.status) {
      // Pending -> Active/Rejected; Active -> Expired; a Rejected or Expired
      // pass is final (the member applies again).
      const allowed = { Pending: ['Active', 'Rejected'], Active: ['Expired'] };
      if (!(allowed[current.status] || []).includes(status)) {
        return res.status(409).json({ message: `A ${current.status} pass cannot become ${status}`, code: 'INVALID_TRANSITION' });
      }
      data.status = status;
      data.decidedBy = req.user.identifier;
      data.decidedAt = new Date();
    }
    if (fee !== undefined) {
      const amount = Number(fee);
      if (!Number.isFinite(amount) || amount < 0) return res.status(400).json({ message: 'Fee must be zero or more' });
      data.fee = amount;
    }
    if (req.body.remark !== undefined) data.remark = String(req.body.remark || '').trim();
    // Conditional on the status read above, so two people deciding at once
    // cannot both apply a transition.
    const doc = await TransportPass.findOneAndUpdate({ _id: current._id, collegeId: collegeQuery(req), status: current.status }, data, {
      new: true, runValidators: true
    }).lean();
    if (!doc) return res.status(409).json({ message: 'This pass was changed by someone else. Reload and try again.', code: 'STALE_PASS' });
    if (data.status && ['Active', 'Rejected'].includes(data.status)) {
      await notifyDecision({
        recipient: doc.memberId, role: doc.memberRole,
        title: data.status === 'Active' ? 'Bus pass approved' : 'Bus pass rejected',
        message: data.status === 'Active'
          ? `Your bus pass for ${doc.busNo}${doc.routeName ? ` (${doc.routeName})` : ''} is active until ${new Date(doc.endDate).toLocaleDateString('en-IN')}.`
          : `Your bus pass request for ${doc.busNo} was rejected${doc.remark ? `: ${doc.remark}` : '.'}`,
        link: doc.memberRole === 'student' ? '/student/transport' : '', recordId: String(doc._id),
        createdBy: req.user.identifier, collegeId: doc.collegeId || req.collegeId
      });
    }
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update pass');
  }
}

export async function transportStats(req, res) {
  try {
    const college = collegeQuery(req);
    const [buses, active, pending, total] = await Promise.all([
      Bus.countDocuments({ collegeId: college }),
      TransportPass.countDocuments({ collegeId: college, status: 'Active' }),
      TransportPass.countDocuments({ collegeId: college, status: 'Pending' }),
      TransportPass.countDocuments({ collegeId: college })
    ]);
    res.json({ buses, active, pending, total });
  } catch (error) {
    sendError(res, error, 'Could not load transport stats');
  }
}

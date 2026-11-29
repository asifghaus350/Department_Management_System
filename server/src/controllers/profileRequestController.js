import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import { sendError } from '../utils/crud.js';

const MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean };

// Sensitive fields are never edited directly - they go through an approval workflow.
const REQUESTABLE = {
  student: ['name'],
  faculty: ['name', 'qualification'],
  hod: ['name', 'qualification'],
  dean: ['name', 'qualification'],
  admin: ['name']
};

export async function createRequest(req, res) {
  try {
    const { field, value, reason } = req.body;
    const allowed = REQUESTABLE[req.user.role] || [];
    if (!allowed.includes(field)) {
      return res.status(400).json({ message: 'This field cannot be requested' });
    }
    const requestedValue = typeof value === 'string' ? value.trim() : '';
    if (!requestedValue) return res.status(400).json({ message: 'New value is required' });
    const note = typeof reason === 'string' ? reason.trim() : '';
    if (note.length < 3) return res.status(400).json({ message: 'Please provide a reason for this change' });

    const existing = await ProfileChangeRequest.findOne({
      userId: req.user.id, field, status: 'pending'
    });
    if (existing) return res.status(409).json({ message: 'A pending request already exists for this field' });

    const Model = MODELS[req.user.role];
    const user = await Model.findById(req.user.id).select(field).lean();
    if (!user) return res.status(404).json({ message: 'Account not found' });

    const doc = await ProfileChangeRequest.create({
      userId: req.user.id,
      role: req.user.role,
      identifier: req.user.identifier,
      name: req.user.name || '',
      field,
      currentValue: user[field] || '',
      requestedValue,
      reason: note
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit change request');
  }
}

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
    const requests = await ProfileChangeRequest.find({ status: 'pending' })
      .sort({ createdAt: 1 }).lean();
    res.json(requests);
  } catch (error) {
    sendError(res, error, 'Could not fetch pending requests');
  }
}

export async function reviewRequest(req, res) {
  try {
    const { status, reviewNote } = req.body;
    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Status must be approved or rejected' });
    }
    const request = await ProfileChangeRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ message: 'Request not found' });
    if (request.status !== 'pending') return res.status(409).json({ message: 'This request was already reviewed' });

    if (status === 'approved') {
      const allowed = REQUESTABLE[request.role] || [];
      if (!allowed.includes(request.field)) {
        return res.status(400).json({ message: 'This field cannot be changed' });
      }
      const Model = MODELS[request.role];
      const user = await Model.findById(request.userId);
      if (!user) return res.status(404).json({ message: 'Account not found' });
      user[request.field] = request.requestedValue;
      await user.save();
    }

    request.status = status;
    request.reviewedBy = req.user.identifier;
    request.reviewNote = typeof reviewNote === 'string' ? reviewNote.trim() : '';
    request.reviewedAt = new Date();
    await request.save();

    res.json(request);
  } catch (error) {
    sendError(res, error, 'Could not review change request');
  }
}

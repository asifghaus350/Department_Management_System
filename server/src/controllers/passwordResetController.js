import bcrypt from 'bcryptjs';
import PasswordResetRequest from '../models/PasswordResetRequest.js';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import { sendError } from '../utils/crud.js';

const MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean };
const KEYS = { admin: 'username', student: 'rollno', faculty: 'facultyId', hod: 'hodId', dean: 'deanId' };

// Public request. No email/OTP: an admin verifies the identity and resets manually.
export async function requestReset(req, res) {
  try {
    const { username, usertype, reason } = req.body;
    if (!username || !usertype) {
      return res.status(400).json({ message: 'Username and user type are required' });
    }
    if (!MODELS[usertype]) return res.status(400).json({ message: 'Invalid user type' });

    const Model = MODELS[usertype];
    const user = await Model.findOne({ [KEYS[usertype]]: String(username).trim() })
      .select('name -_id')
      .lean();
    const doc = await PasswordResetRequest.create({
      username: String(username).trim(),
      usertype,
      name: user?.name || '',
      reason: String(reason || '').trim()
    });
    res.status(201).json({
      message: 'Request submitted. The administrator will reset your password after verification.',
      request: doc
    });
  } catch (error) {
    sendError(res, error, 'Could not submit reset request');
  }
}

export async function listResetRequests(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    res.json(await PasswordResetRequest.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch reset requests');
  }
}

export async function resetPassword(req, res) {
  try {
    const { newPassword, remark } = req.body;
    if (!newPassword || String(newPassword).length < 4) {
      return res.status(400).json({ message: 'New password must be at least 4 characters' });
    }
    const request = await PasswordResetRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ message: 'Request not found' });
    if (request.status === 'Reset') return res.status(400).json({ message: 'This request is already reset' });

    const Model = MODELS[request.usertype];
    const result = await Model.findOneAndUpdate(
      { [KEYS[request.usertype]]: request.username },
      { password: await bcrypt.hash(String(newPassword), 10) },
      { new: true }
    );
    if (!result) return res.status(404).json({ message: 'User account not found' });

    request.status = 'Reset';
    request.remark = remark || 'Password reset by administrator';
    request.reviewedBy = req.user.identifier;
    request.reviewedAt = new Date();
    await request.save();

    res.json({ message: 'Password reset successfully', request });
  } catch (error) {
    sendError(res, error, 'Could not reset password');
  }
}

export async function rejectResetRequest(req, res) {
  try {
    const doc = await PasswordResetRequest.findByIdAndUpdate(
      req.params.id,
      {
        status: 'Rejected',
        remark: req.body.remark || 'Rejected by administrator',
        reviewedBy: req.user.identifier,
        reviewedAt: new Date()
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not reject request');
  }
}

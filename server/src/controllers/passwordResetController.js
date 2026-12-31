import bcrypt from 'bcryptjs';
import PasswordResetRequest from '../models/PasswordResetRequest.js';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import mongoose from 'mongoose';
import { sendError } from '../utils/crud.js';
import { collegeQuery } from '../middleware/collegeScope.js';

const MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean };
const KEYS = { admin: 'username', student: 'rollno', faculty: 'facultyId', hod: 'hodId', dean: 'deanId' };

// Public request. No email/OTP: an admin verifies the identity and resets manually.
export async function requestReset(req, res) {
  try {
    const { username, usertype, reason } = req.body;
    // Plain text only: an object would reach the query as an operator (B2/B3).
    if (typeof username !== 'string' || !username.trim() || typeof usertype !== 'string') {
      return res.status(400).json({ message: 'Username and user type are required' });
    }
    if (!Object.hasOwn(MODELS, usertype)) return res.status(400).json({ message: 'Invalid user type' });
    if (username.trim().length > 100) return res.status(400).json({ message: 'Username is too long' });
    if (reason !== undefined && typeof reason !== 'string') return res.status(400).json({ message: 'Reason must be text' });
    if (String(reason || '').trim().length > 500) return res.status(400).json({ message: 'Keep the reason under 500 characters' });

    const name = username.trim();
    const Model = MODELS[usertype];
    const user = await Model.findOne({ [KEYS[usertype]]: name }).select('name collegeId -_id').lean();
    // One open request per account is enough for the admin to act on.
    const open = await PasswordResetRequest.exists({ username: name, usertype, status: 'Pending' });
    if (!open) {
      await PasswordResetRequest.create({
        collegeId: user ? (user.collegeId || 'MAIN') : '',
        username: name,
        usertype,
        name: user?.name || '',
        reason: String(reason || '').trim()
      });
    }
    // The same answer whether or not the account exists, and nothing about the
    // account (its name) is sent to an anonymous caller (B2).
    res.status(201).json({
      message: 'Request submitted. The administrator will reset your password after verification.'
    });
  } catch (error) {
    sendError(res, error, 'Could not submit reset request');
  }
}

export async function listResetRequests(req, res) {
  try {
    // An admin sees only requests for accounts of their own college (B1).
    const query = { collegeId: collegeQuery(req) };
    if (typeof req.query.status === 'string' && req.query.status) query.status = req.query.status;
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
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const request = await PasswordResetRequest.findOne({ _id: req.params.id, collegeId: collegeQuery(req) });
    if (!request) return res.status(404).json({ message: 'Request not found' });
    if (request.status !== 'Pending') return res.status(409).json({ message: `This request is already ${request.status.toLowerCase()}` });

    const Model = MODELS[request.usertype];
    if (!Model) return res.status(404).json({ message: 'User account not found' });
    // The password changed is always an account of the admin's own college,
    // whatever the request says (B1).
    const result = await Model.findOneAndUpdate(
      { [KEYS[request.usertype]]: request.username, collegeId: collegeQuery(req) },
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
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const doc = await PasswordResetRequest.findOneAndUpdate(
      { _id: req.params.id, collegeId: collegeQuery(req), status: 'Pending' },
      {
        status: 'Rejected',
        remark: req.body.remark || 'Rejected by administrator',
        reviewedBy: req.user.identifier,
        reviewedAt: new Date()
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found or already decided' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not reject request');
  }
}

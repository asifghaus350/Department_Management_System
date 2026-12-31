import bcrypt from 'bcryptjs';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import ExamCell from '../models/ExamCell.js';
import { signToken } from '../middleware/auth.js';
import RoleAssignment from '../models/RoleAssignment.js';
import { sendError } from '../utils/crud.js';

const ROLE_CONFIG = {
  admin: { model: Admin, key: 'username', redirect: '/admin' },
  student: { model: Student, key: 'rollno', redirect: '/student' },
  faculty: { model: Faculty, key: 'facultyId', redirect: '/faculty' },
  hod: { model: Hod, key: 'hodId', redirect: '/hod' },
  dean: { model: Dean, key: 'deanId', redirect: '/dean' },
  examCell: { model: ExamCell, key: 'examCellId', redirect: '/exam-cell' }
};

const scopeForRole = (role, payload) => {
  if (role === 'dean') return { scopeType: 'school', scopeId: payload.schoolId || '' };
  if (role === 'hod') return { scopeType: 'department', scopeId: payload.departmentId || '' };
  if (role === 'admin') return { scopeType: 'college', scopeId: payload.collegeId || '' };
  return { scopeType: 'self', scopeId: '' };
};

async function activeAssignments(payload, usertype) {
  const rows = await RoleAssignment.find({
    identifier: payload.identifier,
    status: 'Active',
    $and: [
      { $or: [{ startDate: null }, { startDate: { $lte: new Date() } }] },
      { $or: [{ endDate: null }, { endDate: { $gt: new Date() } }] }
    ]
  }).sort({ startDate: 1 }).lean();
  if (rows.length) {
    const list = rows.map((row) => ({
      role: row.role,
      scopeType: row.scopeType,
      scopeId: row.scopeId,
      reference: row.appointmentRef || '',
      isPrimary: Boolean(row.isPrimary)
    }));
    // The account's own login role is always authorised, even if it predates
    // the role-assignment table (e.g. seeded faculty accounts).
    if (!list.some((entry) => entry.role === usertype)) {
      list.push({ role: usertype, ...scopeForRole(usertype, payload), isPrimary: rows.every((r) => !r.isPrimary) });
    }
    return list;
  }
  // Legacy accounts keep working even before any assignment has been recorded.
  return [{ role: usertype, ...scopeForRole(usertype, payload), isPrimary: true }];
}

export async function login(req, res) {
  const { username, password, usertype } = req.body;
  // Only plain text reaches the query (B3): an object such as {"$ne": ""}
  // would otherwise match the first account and test the password on it.
  if (typeof username !== 'string' || typeof password !== 'string' || typeof usertype !== 'string'
    || !username.trim() || !password || !usertype) {
    return res.status(400).json({ message: 'Username, password and user type are required' });
  }

  const config = Object.hasOwn(ROLE_CONFIG, usertype) ? ROLE_CONFIG[usertype] : null;
  if (!config) return res.status(400).json({ message: 'Invalid user type' });

  try {
    const user = await config.model.findOne({ [config.key]: username.trim() });
    const ok = user && (await bcrypt.compare(password, user.password));
    if (!ok) return res.status(401).json({ message: 'Invalid username or password' });

    if (user.accountStatus === 'Suspended') {
      return res.status(403).json({ message: 'This account is suspended. Contact the College Admin.' });
    }
    if (user.accountStatus === 'Inactive' || user.active === false) {
      return res.status(403).json({ message: 'This account is inactive. Contact the College Admin.' });
    }

    const payload = {
      id: user._id.toString(),
      role: usertype,
      loginRole: usertype,
      identifier: user[config.key],
      name: user.name || user[config.key],
      departmentId: user.departmentId || '',
      schoolId: user.schoolId || '',
      collegeId: user.collegeId || ''
    };
    const roles = await activeAssignments(payload, usertype);
    payload.roles = roles;
    payload.activeRole = (roles.find((r) => r.isPrimary) || roles[0]).role;
    payload.role = payload.activeRole;

    res.json({ token: signToken(payload), user: payload, redirect: config.redirect });
  } catch (error) {
    sendError(res, error, 'Login failed');
  }
}

export function me(req, res) {
  res.json({ user: req.user });
}

export async function myRoles(req, res) {
  try {
    const rows = await RoleAssignment.find({ identifier: req.user.identifier })
      .sort({ startDate: -1 }).lean();
    const assignments = rows.map((row) => ({ ...row, source: 'roleAssignment' }));
    (req.user.roles || []).forEach((entry) => {
      if (!assignments.some((row) => row.role === entry.role)) {
        assignments.push({ ...entry, status: 'Active', source: 'account' });
      }
    });
    res.json({
      activeRole: req.user.activeRole || req.user.role,
      assignments,
      // The active role is the one shown in the portal header.
      roles: req.user.roles || [{ role: req.user.role, scopeType: 'self', scopeId: '' }]
    });
  } catch (error) {
    sendError(res, error, 'Could not load role assignments');
  }
}

export function setActiveRole(req, res) {
  const role = String(req.body.role || '').trim();
  const authorised = req.user.roles || [{ role: req.user.role }];
  if (!authorised.some((entry) => entry.role === role)) {
    return res.status(403).json({ message: 'You are not authorised for this role' });
  }
  const user = { ...req.user, activeRole: role, role };
  res.json({ token: signToken(user), user });
}

export async function changePassword(req, res) {
  const { currentPassword, newPassword } = req.body;
  // Text only (B12): a number or object made bcrypt throw and answer 500.
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
    return res.status(400).json({ message: 'Both current and new password are required' });
  }
  if (newPassword.length < 4) {
    return res.status(400).json({ message: 'New password must be at least 4 characters' });
  }
  if (newPassword.length > 128) {
    return res.status(400).json({ message: 'New password must be at most 128 characters' });
  }

  // The account the login belongs to, not the role in use (B13): a faculty
  // member acting as HOD changes the Faculty account's password.
  const config = ROLE_CONFIG[req.user.loginRole || req.user.role];
  try {
    if (!config) return res.status(404).json({ message: 'User not found' });
    const user = await config.model.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (!(await bcrypt.compare(currentPassword, user.password))) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }
    user.password = await bcrypt.hash(newPassword, 10);
    await user.save();
    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    sendError(res, error, 'Could not change password');
  }
}

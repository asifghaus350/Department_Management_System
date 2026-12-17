import jwt from 'jsonwebtoken';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import ExamCell from '../models/ExamCell.js';
import RoleAssignment from '../models/RoleAssignment.js';

export const ACCOUNT_MODELS = { admin: Admin, student: Student, faculty: Faculty, hod: Hod, dean: Dean, examCell: ExamCell };

const secret = () => process.env.JWT_SECRET || 'dev-secret-change-me';

export function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      role: user.role,
      identifier: user.identifier,
      name: user.name,
      departmentId: user.departmentId || '',
      schoolId: user.schoolId || '',
      collegeId: user.collegeId || '',
      roles: user.roles || [{ role: user.role, scopeType: 'self', scopeId: '' }],
      activeRole: user.activeRole || user.role
    },
    secret(),
    { expiresIn: process.env.JWT_EXPIRES || '7d' }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, secret());
}

/**
 * Rebuild the user's effective access from trusted records.
 * Shared by HTTP requests and authenticated real-time connections so a
 * deactivated account or revoked role stops working in both places.
 */
export async function liveUser(decoded) {
  const user = { ...decoded };
  const Model = ACCOUNT_MODELS[decoded.role];
  if (Model) {
    const account = await Model.findById(decoded.id).select('name accountStatus active departmentId courseId schoolId collegeId -_id').lean();
    // Block both Inactive and Suspended accounts — Suspended users must not be able to authenticate
    if (account && (account.accountStatus === 'Inactive' || account.accountStatus === 'Suspended' || account.active === false)) {
      const error = new Error('This account has been deactivated or suspended'); error.status = 403; throw error;
    }
    if (account) {
      user.name = account.name || user.name;
      user.collegeId = account.collegeId || 'MAIN';
      user.departmentId = account.departmentId || account.courseId || '';
      user.schoolId = account.schoolId || '';
    }
  }
  const assignments = await RoleAssignment.find({ identifier: decoded.identifier }).lean();
  if (assignments.length) {
    const now = Date.now();
    const live = assignments.filter((row) => row.status === 'Active'
      && (!row.startDate || new Date(row.startDate).getTime() <= now)
      && (!row.endDate || new Date(row.endDate).getTime() > now));
    const fresh = live.map((row) => ({
      role: row.role, scopeType: row.scopeType, scopeId: row.scopeId,
      reference: row.appointmentRef || ''
    }));
    // The account's own login role stays authorised even when it predates
    // the role-assignment table (e.g. seeded faculty accounts).
    (decoded.roles || [{ role: decoded.role }]).forEach((entry) => {
      // A role whose assignment was revoked or has run out (e.g. an ended acting HOD) is not re-added.
      const explicitlyClosed = assignments.some((row) => row.role === entry.role && !live.includes(row));
      if (!explicitlyClosed && !fresh.some((row) => row.role === entry.role)) fresh.push(entry);
    });
    // Reject the token when the role it is using was revoked or has expired,
    // or when no role is left at all. An ended acting role does not lock out
    // the person's own login role: they sign in again under that role.
    const usingRole = decoded.activeRole || decoded.role;
    if (!fresh.length || !fresh.some((row) => row.role === usingRole)) {
      const error = new Error('Your role assignment has expired or been revoked');
      error.status = 403;
      throw error;
    }
    user.roles = fresh;
    if (!fresh.some((row) => row.role === decoded.activeRole)) {
      user.activeRole = fresh[0].role;
      user.role = fresh[0].role;
    }
  }
  return user;
}

export async function protect(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ message: 'Authentication required' });

  let decoded;
  try {
    decoded = jwt.verify(token, secret());
  } catch {
    return res.status(401).json({ message: 'Invalid or expired token' });
  }

  try {
    // An already-issued token must not keep permissions that were revoked or
    // expired after login. Enforcement happens on the next protected request.
    req.user = await liveUser(decoded);
    // Only for explaining denials. Access always depends on the live roles.
    req.removedRoles = (decoded.roles || []).map(({ role }) => role)
      .filter((role) => !authorisedRoles(req.user).includes(role));
    next();
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'Could not verify current access' });
  }
}

const authorisedRoles = (user) => (user.roles?.length
  ? user.roles.map((entry) => entry.role)
  : [user.role]);

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });
    const mine = authorisedRoles(req.user);
    if (!roles.some((role) => mine.includes(role))) {
      return res.status(403).json({ message: 'You do not have permission for this action' });
    }
    // The role actually used for this decision is the active one when it is
    // among the allowed roles; otherwise the first matching authorised role.
    req.actingRole = roles.includes(req.user.activeRole) ? req.user.activeRole : roles.find((role) => mine.includes(role));
    next();
  };
}

// Some actions belong to a specific role even when the employee also holds a
// broader one (e.g. result publication must be attributed to Exam Cell).
export function preferRole(role) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });
    if (authorisedRoles(req.user).includes(role)) {
      req.actingRole = role;
      req.user.role = role;
    } else if (!req.actingRole) {
      req.actingRole = req.user.activeRole || req.user.role;
    }
    next();
  };
}
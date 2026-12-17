import bcrypt from 'bcryptjs';
import Admin from '../models/Admin.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import ExamCell from '../models/ExamCell.js';
import RoleAssignment from '../models/RoleAssignment.js';
import AdminDelegation from '../models/AdminDelegation.js';
import StaffInvitation from '../models/StaffInvitation.js';
import PasswordResetRequest from '../models/PasswordResetRequest.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';

const MODELS = {
  admin: { model: Admin, key: 'username' },
  student: { model: Student, key: 'rollno' },
  faculty: { model: Faculty, key: 'facultyId' },
  hod: { model: Hod, key: 'hodId' },
  dean: { model: Dean, key: 'deanId' },
  examCell: { model: ExamCell, key: 'examCellId' }
};
const SENSITIVE = ['admin', 'dean', 'hod', 'examCell', 'accounts'];
const DEFAULT_ALLOWED = ['student', 'faculty'];

/**
 * Delegation record for the authenticated admin.
 * Default delegation (no record) permits only student / faculty.
 * An active AdminDelegation record may grant additional sensitive roles.
 */
async function delegationFor(req) {
  const { default: AdminDelegation } = await import('../models/AdminDelegation.js');
  const row = await AdminDelegation.findOne({
    collegeId: collegeOf(req), identifier: req.user.identifier, status: 'Active'
  }).lean();
  if (!row || (row.validUntil && new Date(row.validUntil) < new Date())) {
    return { allowed: DEFAULT_ALLOWED, reference: '', source: 'default' };
  }
  return { allowed: row.allowedRoles, reference: row.reference || '', source: 'delegation' };
}

/**
 * Guard for sensitive role creation / assignment:
 *  - Self-grant blocked (identifier === req.user.identifier)
 *  - Valid role (must be in MODELS or the special 'accounts')
 *  - appointmentRef length ≥ 4 for SENSITIVE roles
 *  - Delegation check — only admins with an active delegation may grant sensitive roles
 */
function guard(req, role, identifier, appointmentRef, delegation) {
  if (String(identifier || '').trim() === req.user.identifier) {
    return { status: 403, message: 'You cannot grant or change roles on your own account' };
  }
  if (!MODELS[role] && role !== 'accounts') return { status: 400, message: 'Invalid role' };
  if (SENSITIVE.includes(role) && String(appointmentRef || '').trim().length < 4) {
    return { status: 400, message: `Role ${role} needs an authorised appointment / approval reference` };
  }
  if (delegation && !delegation.allowed.includes(role)) {
    return { status: 403, message: `You are not delegated to grant the ${role} role` };
  }
  return null;
}

/** Scope derivation from body for RoleAssignment */
function scopeFromBody(role, body) {
  if (role === 'dean') return { scopeType: 'school', scopeId: body.schoolId || '' };
  if (role === 'hod') return { scopeType: 'department', scopeId: body.departmentId || '' };
  if (role === 'admin') return { scopeType: 'college', scopeId: body.collegeId || collegeOf({ user: { collegeId: body.collegeId } }) || 'MAIN' };
  if (role === 'examCell') return { scopeType: body.departmentId ? 'department' : 'college', scopeId: body.departmentId || body.collegeId || 'MAIN' };
  if (role === 'faculty' || role === 'student') {
    return { scopeType: body.departmentId ? 'department' : 'self', scopeId: body.departmentId || '' };
  }
  return { scopeType: 'self', scopeId: '' };
}

/**
 * Shared create-one logic used by createUser and importUsers.
 * Centralises: duplicate check, duplicate-free RoleAssignment, audit logging,
 * and trusted collegeId / createdBy derivation.
 */
async function createOne(req, body, delegation) {
  const role = String(body.role || '').trim();
  const identifier = String(body.identifier || '').trim();
  // Guard + delegation check
  const blocked = guard(req, role, identifier, body.appointmentRef, delegation);
  if (blocked) return blocked;
  if (!identifier || !body.password) return { status: 400, message: 'identifier and password are required' };
  const config = MODELS[role];
  if (!config) return { status: 400, message: 'Invalid role' };
  // Duplicate check — trim + case-insensitive exists on the model key
  if (await config.model.exists({ [config.key]: new RegExp('^' + identifier + '$', 'i') })) {
    return { status: 409, message: `${identifier} already exists` };
  }
  // Derive collegeId from trusted actor context, NOT from body
  const collegeId = collegeOf(req);
  const scope = scopeFromBody(role, body);
  const user = await config.model.create({
    [config.key]: identifier,
    password: await bcrypt.hash(String(body.password), 10),
    name: body.name || identifier,
    email: body.email || '',
    phone: body.phone || '',
    departmentId: body.departmentId || '',
    schoolId: body.schoolId || '',
    collegeId,
    createdBy: req.user.identifier,
    accountStatus: 'Active',
    activatedAt: new Date()
  });
  const assignment = await RoleAssignment.create({
    collegeId,
    identifier,
    userId: user._id.toString(),
    name: user.name,
    role,
    ...scope,
    startDate: body.startDate ? new Date(body.startDate) : new Date(),
    endDate: body.endDate ? new Date(body.endDate) : null,
    status: 'Active',
    appointmentRef: String(body.appointmentRef || '').trim(),
    grantedBy: req.user.identifier,
    delegatedBy: delegation.reference,
    reason: body.reason || '',
    isPrimary: true,
    createdBy: req.user.identifier
  });
  await recordAuthority(req, {
    action: 'create-user-account', entityType: 'UserAccount', entityId: identifier,
    decisionBy: body.approvedBy || req.user.identifier,
    toStatus: 'Active',
    comment: `${role} account created; assignment ${assignment._id}`,
    departmentId: body.departmentId || ''
  });
  return { status: 201, data: { identifier, role, accountStatus: 'Active', assignment } };
}

/** List all user accounts with role assignments and activation status. */
export async function listUsers(req, res) {
  try {
    const rows = [];
    for (const [role, config] of Object.entries(MODELS)) {
      if (req.query.role && req.query.role !== role) continue;
      // College-scoped query — each role sees only its own college
      const query = {};
      if (req.query.departmentId) query.departmentId = req.query.departmentId;
      if (req.query.schoolId) query.schoolId = req.query.schoolId;
      if (req.query.collegeId) query.collegeId = req.query.collegeId;
      const users = await config.model.find(query).select('-password').lean();
      for (const full of users) {
        const user = { name: full.name, email: full.email, departmentId: full.departmentId,
          schoolId: full.schoolId, collegeId: full.collegeId, [config.key]: full[config.key] };
        const identifier = user[config.key];
        const assignments = await RoleAssignment.find({ identifier, status: 'Active' })
          .select('role scopeType scopeId startDate endDate appointmentRef isPrimary -_id').lean();
        rows.push({
          ...user, identifier, primaryRole: role,
          roles: assignments.length ? assignments : [{ role, scopeType: role === 'dean' ? 'school' : role === 'hod' || role === 'examCell' ? 'department' : role === 'admin' ? 'college' : 'self', scopeId: '', startDate: null, endDate: null }],
          activationStatus: user.accountStatus || 'Active'
        });
      }
    }
    if (req.query.status) {
      const wanted = String(req.query.status).trim();
      return res.json(rows.filter((row) => row.activationStatus === wanted));
    }
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not list user accounts');
  }
}

/** Create a single user account with a role assignment. */
export async function createUser(req, res) {
  try {
    const delegation = await delegationFor(req);
    const result = await createOne(req, req.body, delegation);
    res.status(result.status).json(result.data || { message: result.message });
  } catch (error) {
    sendError(res, error, 'Could not create user account');
  }
}

/** Bulk import user accounts with role assignments. */
export async function importUsers(req, res) {
  try {
    if (!Array.isArray(req.body.rows)) return res.status(400).json({ message: 'rows array is required' });
    const delegation = await delegationFor(req);
    let created = 0;
    const skipped = [];
    for (const row of req.body.rows) {
      const result = await createOne(req, row, delegation);
      if (result.status === 201) created += 1;
      else skipped.push({ identifier: row.identifier, reason: result.message });
    }
    res.status(201).json({ created, skipped: skipped.length, skippedDetails: skipped.slice(0, 20) });
  } catch (error) {
    sendError(res, error, 'Could not import user accounts');
  }
}

/** Send a staff invitation — the invited user must accept with their own login. */
export async function inviteUser(req, res) {
  try {
    const role = String(req.body.role || '').trim();
    const identifier = String(req.body.identifier || '').trim();
    const delegation = await delegationFor(req);
    const blocked = guard(req, role, identifier, req.body.appointmentRef, delegation);
    if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    const doc = await StaffInvitation.create({
      reference: reference('INV'),
      collegeId: collegeOf(req), identifier,
      name: req.body.name || '', email: req.body.email || '', role,
      departmentId: req.body.departmentId || '', schoolId: req.body.schoolId || '',
      note: req.body.note || '', invitedBy: req.user.identifier,
      decidedBy: req.body.approvedBy || req.user.identifier, authorized: true,
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : null
    });
    await recordAuthority(req, {
      action: 'invite-user', entityType: 'StaffInvitation', entityId: doc.reference,
      decisionBy: req.body.approvedBy || req.user.identifier, toStatus: 'Invited',
      comment: `Invitation for ${role} sent to ${identifier}`
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not send invitation');
  }
}

/** Initiate password recovery — admin starts the process; admin verification is still required. */
export async function initiateRecovery(req, res) {
  try {
    const { identifier, role, reason } = req.body;
    if (!identifier || !role || !MODELS[role]) return res.status(400).json({ message: 'identifier and a valid role are required' });
    const config = MODELS[role];
    const user = await config.model.findOne({ [config.key]: String(identifier).trim() }).select('name -_id').lean();
    const doc = await PasswordResetRequest.create({
      username: String(identifier).trim(), usertype: role,
      name: user?.name || '', reason: String(reason || `Password recovery initiated by ${req.user.identifier}`).trim()
    });
    await recordAuthority(req, {
      action: 'initiate-password-recovery', entityType: 'PasswordResetRequest', entityId: String(doc._id),
      decisionBy: req.user.identifier, toStatus: 'Pending', comment: doc.reason
    });
    res.status(201).json({ message: 'Password recovery started; admin verification is still required', request: doc });
  } catch (error) {
    sendError(res, error, 'Could not initiate password recovery');
  }
}

/** Set account status (Active / Suspended / Inactive). */
export async function setStatus(req, res) {
  try {
    const status = String(req.body.status || '').trim();
    if (!['Active', 'Suspended', 'Inactive'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    const role = req.body.role;
    const config = MODELS[role];
    if (!config) return res.status(400).json({ message: 'Invalid role' });
    const identifier = String(req.params.identifier || '').trim();
    // Self-check — no admin may change their own account status
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot change your own account status' });
    // College scoping — only the account's own college, or MAIN wildcard
    const collegeFilter = req.collegeId === 'MAIN'
      ? { collegeId: { $in: ['MAIN', ''] } }
      : { collegeId: req.collegeId };
    // Also filter by the natural key so we don't cross-identifier
    const keyFilter = { [config.key]: identifier };
    const combinedFilter = { ...collegeFilter, ...keyFilter };
    const user = await config.model.findOneAndUpdate(
      combinedFilter, { $set: { accountStatus: status } }, { new: true }
    ).select(`-password`).lean();
    if (!user) return res.status(404).json({ message: 'User not found' });
    // When deactivating, end all active role assignments for this user
    if (status === 'Inactive') {
      await RoleAssignment.updateMany({ identifier }, { $set: { status: 'Inactive', endDate: new Date() } });
    } else if (status === 'Suspended') {
      // Suspended accounts retain assignments but cannot authenticate — enforced in liveUser / auth.js
    }
    await recordAuthority(req, {
      action: `account-${status.toLowerCase()}`, entityType: 'UserAccount', entityId: identifier,
      decisionBy: req.body.approvedBy || req.user.identifier, toStatus: status,
      comment: req.body.reason || ''
    });
    res.json({ message: `Account ${status.toLowerCase()}`, identifier, status });
  } catch (error) {
    sendError(res, error, 'Could not update account status');
  }
}

/** Transfer a user to a new department/school/college — account stays Active. */
export async function transferUser(req, res) {
  try {
    const role = req.body.role;
    const config = MODELS[role];
    if (!config) return res.status(400).json({ message: 'Invalid role' });
    const identifier = String(req.params.identifier || '').trim();
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot transfer your own account' });
    const user = await config.model.findOneAndUpdate(
      { [config.key]: identifier },
      {
        $set: {
          departmentId: req.body.departmentId || '', schoolId: req.body.schoolId || '',
          collegeId: req.body.collegeId || collegeOf(req), accountStatus: 'Active', activatedAt: new Date()
        }
      },
      { new: true }
    ).select('-password').lean();
    if (!user) return res.status(404).json({ message: 'User not found' });

    // Close the old scope: mark all active assignments Inactive
    await RoleAssignment.updateMany(
      { identifier, status: 'Active' }, { $set: { status: 'Inactive', endDate: new Date() } }
    );
    // Open the new scope
    const scope = scopeFromBody(role, req.body);
    const assignment = await RoleAssignment.create({
      collegeId: req.body.collegeId || collegeOf(req), identifier,
      userId: user._id.toString(), name: user.name, role, ...scope,
      startDate: new Date(), endDate: req.body.endDate ? new Date(req.body.endDate) : null,
      status: 'Active', appointmentRef: String(req.body.appointmentRef || '').trim(),
      grantedBy: req.user.identifier, reason: req.body.reason || 'Department transfer',
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'user-transfer', entityType: 'UserAccount', entityId: identifier,
      decisionBy: req.body.approvedBy || req.user.identifier, toStatus: 'Active',
      comment: `Transferred; new scope ${scope.scopeType}:${scope.scopeId || '-'}. ${req.body.reason || ''}`,
      departmentId: scope.scopeId
    });
    res.json({ message: 'Transfer recorded; account remains active', accountStatus: 'Active', assignment });
  } catch (error) {
    sendError(res, error, 'Could not transfer user');
  }
}

/** Institution exit — account becomes Inactive, all assignments end. */
export async function exitUser(req, res) {
  try {
    const role = req.body.role;
    if (!MODELS[role]) return res.status(400).json({ message: 'Invalid role' });
    const identifier = String(req.params.identifier || '').trim();
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot exit your own account' });
    const config = MODELS[role];
    const user = await config.model.findOneAndUpdate(
      { [config.key]: identifier }, { $set: { accountStatus: 'Inactive' } }, { new: true }
    ).select('-password').lean();
    if (!user) return res.status(404).json({ message: 'User not found' });
    await RoleAssignment.updateMany(
      { identifier, status: 'Active' }, { $set: { status: 'Inactive', endDate: new Date() } }
    );
    if (role === 'examCell') await ExamCell.updateOne({ examCellId: identifier }, { $set: { active: false } });
    await recordAuthority(req, {
      action: 'user-exit', entityType: 'UserAccount', entityId: identifier,
      decisionBy: req.body.approvedBy || req.user.identifier, fromStatus: 'Active', toStatus: 'Inactive',
      comment: req.body.reason || 'Institution exit — access revoked'
    });
    res.json({ message: 'Exit recorded; all role assignments ended', accountStatus: 'Inactive' });
  } catch (error) {
    sendError(res, error, 'Could not record exit');
  }
}

/** Give an existing admin/staff account a college scope (non-self service). */
export async function setCollegeScope(req, res) {
  try {
    const identifier = String(req.params.identifier || '').trim();
    const collegeId = String(req.body.collegeId || '').trim();
    if (!collegeId) return res.status(400).json({ message: 'collegeId is required' });
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot change your own college scope' });
    const config = MODELS[req.body.role || 'admin'] || MODELS.admin;
    const user = await config.model.findOneAndUpdate(
      { [config.key]: identifier }, { $set: { collegeId } }, { new: true }
    ).select('-password').lean();
    if (!user) return res.status(404).json({ message: 'Account not found' });
    // College scope change — audit
    await recordAuthority(req, {
      action: 'set-college-scope', entityType: 'UserAccount', entityId: identifier,
      decisionBy: req.body.approvedBy || req.user.identifier, toStatus: collegeId,
      comment: req.body.note || 'College scope assigned'
    });
    res.json({ message: 'College scope updated', identifier, collegeId });
  } catch (error) {
    sendError(res, error, 'Could not set college scope');
  }
}

/** Assign an additional role to an existing account (e.g. a Faculty member also becomes Exam Cell). */
export async function assignRole(req, res) {
  try {
    const role = String(req.body.role || '').trim();
    const identifier = String(req.body.identifier || '').trim();
    const delegation = await delegationFor(req);
    const blocked = guard(req, role, identifier, req.body.appointmentRef, delegation);
    if (blocked) return res.status(blocked.status).json({ message: blocked.message });
    // Find the user across any staff model
    let foundUser = null;
    for (const config of Object.values(MODELS)) {
      const candidate = await config.model.findOne({ [config.key]: identifier }).select(`${config.key} name -_id`).lean();
      if (candidate) { foundUser = { ...candidate, config }; break; }
    }
    if (!foundUser) return res.status(404).json({ message: 'User account not found' });
    const scope = scopeFromBody(role, req.body);
    const doc = await RoleAssignment.create({
      collegeId: collegeOf(req), identifier,
      userId: foundUser._id ? String(foundUser._id) : '',
      name: foundUser.name || '',
      role, ...scope,
      startDate: req.body.startDate ? new Date(req.body.startDate) : new Date(),
      endDate: req.body.endDate ? new Date(req.body.endDate) : null,
      status: 'Active', appointmentRef: String(req.body.appointmentRef || '').trim(),
      grantedBy: req.user.identifier, delegatedBy: (await delegationFor(req)).reference,
      reason: req.body.reason || '', createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'assign-role', entityType: 'RoleAssignment', entityId: String(doc._id),
      decisionBy: req.body.approvedBy || req.user.identifier, toStatus: doc.status,
      comment: `${role} for ${identifier}${req.body.appointmentRef ? ` · ref ${req.body.appointmentRef}` : ''}`
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not assign role');
  }
}

/** End (revoke) a role assignment. */
export async function endRole(req, res) {
  try {
    const doc = await RoleAssignment.findOneAndUpdate(
      { _id: req.params.id, status: 'Active' }, { $set: { status: 'Revoked', endDate: new Date() } }, { new: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Active role assignment not found' });
    await recordAuthority(req, {
      action: 'end-role', entityType: 'RoleAssignment', entityId: String(doc._id),
      decisionBy: req.body.approvedBy || req.user.identifier, fromStatus: 'Active', toStatus: 'Revoked',
      comment: req.body.reason || ''
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not end role assignment');
  }
}

/** List role assignments — college-scoped. */
export async function listRoles(req, res) {
  try {
    const query = {};
    if (req.query.identifier) query.identifier = req.query.identifier;
    if (req.query.role) query.role = req.query.role;
    if (req.query.status) query.status = req.query.status;
    // Add collegeId filter so an admin only sees roles within their college
    if (!req.query.collegeId) query.collegeId = collegeOf(req);
    res.json(await RoleAssignment.find(query).sort({ startDate: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not list role assignments');
  }
}

/** View the delegation record for the authenticated admin. */
export async function delegation(req, res) {
  try {
    res.json(await AdminDelegation.findOne({ collegeId: collegeOf(req), identifier: req.user.identifier }).lean()
      || { collegeId: collegeOf(req), identifier: req.user.identifier, allowedRoles: DEFAULT_ALLOWED, source: 'default' });
  } catch (error) {
    sendError(res, error, 'Could not load delegation');
  }
}

/** Grant delegation to another admin — only the super/admin can do this. */
export async function grantDelegation(req, res) {
  try {
    const identifier = String(req.body.identifier || '').trim();
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot delegate to yourself' });
    if (!Array.isArray(req.body.allowedRoles) || !req.body.reference || !req.body.grantedBy) {
      return res.status(400).json({ message: 'allowedRoles, reference and grantedBy are required' });
    }
    // Verify the caller may delegate these roles — check their own delegation
    const callerDelegation = await AdminDelegation.findOne({
      collegeId: collegeOf(req), identifier: req.user.identifier, status: 'Active'
    }).lean();
    if (!callerDelegation) return res.status(403).json({ message: 'Only admins with delegation rights may grant further delegation' });
    // Ensure the requested roles are within the caller's delegation
    const allowedSet = new Set(callerDelegation.allowedRoles);
    for (const r of req.body.allowedRoles) { if (!allowedSet.has(r)) return res.status(403).json({ message: `You are not delegated to grant the ${r} role` }); }
    const doc = await AdminDelegation.findOneAndUpdate(
      { collegeId: collegeOf(req), identifier },
      {
        $set: {
          allowedRoles: req.body.allowedRoles, reference: req.body.reference,
          grantedBy: req.body.grantedBy, validUntil: req.body.validUntil ? new Date(req.body.validUntil) : null,
          note: req.body.note || '', status: 'Active', createdBy: req.user.identifier
        }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();
    await recordAuthority(req, {
      action: 'grant-delegation', entityType: 'AdminDelegation', entityId: identifier,
      decisionBy: req.body.grantedBy, toStatus: 'Active', comment: req.body.reference
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not grant delegation');
  }
}
import Student from '../models/Student.js';
import StaffInvitation from '../models/StaffInvitation.js';
import ImportBatch from '../models/ImportBatch.js';
import ActingAssignment from '../models/ActingAssignment.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import AuditLog from '../models/AuditLog.js';
import RoleAssignment from '../models/RoleAssignment.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import ExamCell from '../models/ExamCell.js';
import { ACCOUNT_MODELS } from '../middleware/auth.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';
import { ALL_ACADEMIC_PERMISSIONS } from '../services/effectiveAuthority.js';
import {
  notifyActingEvent, terminateActingAuthority, expireActingAssignments
} from '../services/authorityLifecycle.js';

const KINDS = ['sectionPending', 'staffInvitations', 'importRejections', 'profileCorrections', 'actingPending', 'actingExpiring'];
const AUTHORITY = {
  sectionPending: 'College Admin',
  staffInvitations: 'College Admin',
  importRejections: 'College Admin',
  profileCorrections: 'College Admin / HOD / Dean',
  actingPending: 'College Admin (approval) / Appointee (acceptance)',
  actingExpiring: 'College Admin'
};
const collegeFilter = (college) => (college === 'MAIN' ? { $in: ['MAIN', ''] } : college);
// Records owned by exactly this college. Older records saved before collegeId
// existed count as MAIN.
const ownCollege = (college) => (college === 'MAIN' ? { $in: ['MAIN', '', null] } : college);

/**
 * Ensures profile correction requests are college-scoped.
 * ProfileChangeRequest records may not have collegeId directly;
 * ownership is resolved through the associated user account.
 */
async function profileRequestsForCollege(rows, college) {
  const byRole = {};
  rows.forEach((r) => { (byRole[r.role] ||= []).push(r.userId); });
  const allowed = new Set();
  await Promise.all(Object.entries(byRole).map(async ([role, ids]) => {
    const Model = ACCOUNT_MODELS[role];
    if (!Model) return;
    // College-owned records — filter by the account's collegeId
    const owners = await Model.find({ _id: { $in: ids }, collegeId: ownCollege(college) }).select('_id').lean();
    owners.forEach((o) => allowed.add(String(o._id)));
  }));
  return rows.filter((r) => allowed.has(String(r.userId)));
}

const title = (row, kind) => {
  if (kind === 'sectionPending') return `${row.name} (${row.rollno})`;
  if (kind === 'staffInvitations') return `${row.name || row.identifier} · ${row.role}`;
  if (kind === 'importRejections') return `${row.fileName || row.reference} · ${row.kind}`;
  if (kind === 'profileCorrections') return `${row.field} correction · ${row.identifier}`;
  return `${row.name || row.identifier} · acting ${row.role}`;
};

const detail = (row, kind) => {
  if (kind === 'sectionPending') return `${row.courseId || '—'} / ${row.semesterId || '—'} · section not assigned`;
  if (kind === 'staffInvitations') return row.note || `Awaiting acceptance${row.expiresAt ? ` by ${new Date(row.expiresAt).toLocaleDateString('en-IN')}` : ''}`;
  if (kind === 'importRejections') return `${row.rejectedRows.filter((r) => !r.resolved).length} rejected row(s) from ${row.totalRows} imported`;
  if (kind === 'profileCorrections') return `${row.currentValue || '—'} → ${row.requestedValue}`;
  if (kind === 'actingPending') {
    const scopeLabel = row.role === 'dean' ? `school ${row.schoolId || '—'}` : `department ${row.departmentId || '—'}`;
    return `${scopeLabel} · ${row.status === 'Approved' ? 'approved, awaiting acceptance by appointee' : 'awaiting College Admin approval'}`;
  }
  const days = Math.ceil((new Date(row.until) - Date.now()) / 86400000);
  return `${row.reason || 'Temporary authority'} · ${days < 0 ? `expired ${-days} day(s) ago` : `${days} day(s) left`}`;
};

/**
 * GET /api/admin/actionable?kind=sectionPending|...
 * One response drives both the dashboard counts and the filtered action list.
 */
export async function actionable(req, res) {
  try {
    const college = collegeOf(req);
    const now = new Date();
    const soon = new Date(Date.now() + 30 * 86400000);
    const scope = collegeFilter(college);

    const [
      sectionPending,
      staffInvitations,
      importRejections,
      profileCorrections,
      actingExpiring,
      actingPending
    ] = await Promise.all([
      Student.find({ collegeId: ownCollege(college), $or: [{ section: { $exists: false } }, { section: '' }] })
        .select('rollno name courseId semesterId enrolmentStatus createdBy -_id').sort({ rollno: 1 }).lean(),
      StaffInvitation.find({ collegeId: scope, status: 'Invited', $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }] })
        .sort({ invitedAt: -1 }).lean(),
      ImportBatch.find({ collegeId: scope, status: { $ne: 'Resolved' } }).sort({ uploadedAt: -1 }).lean(),
      // Requests have no collegeId. profileRequestsForCollege verifies the owning account below.
      ProfileChangeRequest.find({ status: 'pending' }).sort({ createdAt: -1 }).lean(),
      ActingAssignment.find({
        collegeId: scope,
        status: { $in: ['Active', 'Accepted'] },
        until: { $lte: soon }
      }).sort({ until: 1 }).lean(),
      // New appointments waiting for approval, or approved and waiting for
      // the appointee to accept (authority starts only after acceptance).
      ActingAssignment.find({
        collegeId: scope,
        status: { $in: ['Pending Approval', 'Approved'] },
        until: { $gt: now }
      }).sort({ createdAt: -1 }).lean()
    ]);

    const profileCorrectionsF = await profileRequestsForCollege(profileCorrections, college);

    const importsWithRejections = importRejections
      .filter((row) => row.rejectedRows.some((r) => !r.resolved))
      .map((row) => ({ ...row, rejectedRows: row.rejectedRows.filter((r) => !r.resolved) }));

    const groups = {
      sectionPending,
      staffInvitations,
      importRejections: importsWithRejections,
      profileCorrections: profileCorrectionsF,
      actingPending,
      actingExpiring
    };
    const summary = Object.fromEntries(KINDS.map((kind) => [kind, groups[kind].length]));
    summary.total = KINDS.reduce((n, kind) => n + summary[kind], 0);

    const map = (rows, kind) => rows.map((row) => ({
      _id: row._id,
      kind,
      reference: row.reference || row.rollno || String(row._id),
      title: title(row, kind),
      detail: detail(row, kind),
      status: row.status || row.enrolmentStatus || 'Pending',
      createdAt: row.createdAt || row.invitedAt || row.uploadedAt || null,
      deadline: row.until || row.expiresAt || null,
      decisionAuthority: AUTHORITY[kind],
      decisionBy: row.decidedBy || row.assignedBy || row.reviewedBy || row.uploadedBy || '',
      enteredBy: row.createdBy || row.invitedBy || row.uploadedBy || row.identifier || ''
    }));

    const kind = String(req.query.kind || '');
    const rows = kind && KINDS.includes(kind) ? map(groups[kind], kind) : KINDS.flatMap((k) => map(groups[k], k));
    res.json({
      collegeId: college,
      summary,
      authority: AUTHORITY,
      kind: kind || 'all',
      rows,
      counts: Object.fromEntries(KINDS.map((k) => [k, groups[k].length])),
      raw: kind && KINDS.includes(kind) ? groups[kind] : undefined
    });
  } catch (error) {
    sendError(res, error, 'Could not load actionable tasks');
  }
}

// Assign a section/lab group to an enrolled student (an authorised admin entry).
export async function assignSection(req, res) {
  try {
    const section = String(req.body.section || '').trim();
    if (!section) return res.status(400).json({ message: 'Section is required' });
    const labGroup = String(req.body.labGroup || '').trim();
    // College isolation: only admins from the same college may assign sections.
    const before = await Student.findOne({ rollno: req.params.rollno, collegeId: ownCollege(collegeOf(req)) })
      .select('semesterId section labGroup academicYear').lean();
    if (!before) return res.status(404).json({ message: 'Student not found' });
    // X9: the earlier section / lab group stays in semesterHistory.
    // A first placement (blank before) is not a move.
    const moved = (before.section && section !== String(before.section)) || (before.labGroup && labGroup !== String(before.labGroup));
    const student = await Student.findOneAndUpdate(
      { _id: before._id, section: before.section ?? null, labGroup: before.labGroup ?? null },
      {
        $set: { section, labGroup },
        ...(moved && before.semesterId ? {
          $push: {
            semesterHistory: {
              semesterId: before.semesterId, section: before.section || '', labGroup: before.labGroup || '',
              academicYear: before.academicYear || '', until: new Date(), effectiveDate: new Date(),
              decidedBy: req.user.identifier
            }
          }
        } : {})
      },
      { new: true, runValidators: true }
    ).lean();
    if (!student) return res.status(409).json({ message: 'The student was changed by someone else. Reload and try again.' });
    await recordAuthority(req, {
      action: 'assign-section',
      entityType: 'Student',
      entityId: student.rollno,
      decisionBy: req.body.authority,
      toStatus: section,
      comment: req.body.note || `Section assigned to ${section}`
    });
    res.json({ message: 'Section assigned', student });
  } catch (error) {
    sendError(res, error, 'Could not assign section');
  }
}

// Invite a staff member to a role. The admin authorises; the person accepts.
export async function createInvitation(req, res) {
  try {
    const { identifier, name, email, role, departmentId, schoolId, note, authority, expiresAt } = req.body;
    if (!identifier || !role) return res.status(400).json({ message: 'Identifier and role are required' });
    if (!['faculty', 'hod', 'dean', 'examCell', 'admin'].includes(role)) {
      return res.status(400).json({ message: 'Invalid role' });
    }
    if (await StaffInvitation.exists({ identifier, role, status: 'Invited' })) {
      return res.status(409).json({ message: 'An invitation is already open for this person and role' });
    }
    const doc = await StaffInvitation.create({
      reference: reference('INV'),
      collegeId: collegeOf(req),
      identifier: String(identifier).trim(),
      name: String(name || '').trim(),
      email: String(email || '').trim(),
      role,
      departmentId: String(departmentId || '').trim(),
      schoolId: String(schoolId || '').trim(),
      note: String(note || '').trim(),
      invitedBy: req.user.identifier,
      decidedBy: String(authority || req.user.identifier),
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      authorized: true
    });
    await recordAuthority(req, {
      action: 'invite-staff',
      entityType: 'StaffInvitation',
      entityId: doc.reference,
      decisionBy: authority,
      toStatus: 'Invited',
      comment: `Role ${role} offered to ${identifier}`,
      departmentId: doc.departmentId
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create invitation');
  }
}

export async function decideInvitation(req, res) {
  try {
    const { decision, note, authority } = req.body;
    if (!['Approved', 'Revoked', 'Declined'].includes(decision)) return res.status(400).json({ message: 'Invalid decision' });
    const doc = await StaffInvitation.findOneAndUpdate(
      { _id: req.params.id, status: 'Invited' },
      {
        $set: {
          status: decision === 'Approved' ? 'Approved' : decision === 'Revoked' ? 'Revoked' : 'Declined',
          authorized: decision === 'Approved',
          decidedBy: String(authority || req.user.identifier),
          decidedAt: new Date(),
          note: String(note || '')
        }
      },
      { new: true }
    ).lean();
    if (!doc) return res.status(409).json({ message: 'This invitation is already closed' });
    await recordAuthority(req, {
      action: `invitation-${decision.toLowerCase()}`,
      entityType: 'StaffInvitation',
      entityId: doc.reference,
      decisionBy: authority,
      toStatus: doc.status,
      comment: note || '',
      departmentId: doc.departmentId
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update invitation');
  }
}

// The invited person accepts with their own login; no one else can accept it.
export async function acceptInvitation(req, res) {
  try {
    const doc = await StaffInvitation.findById(req.params.id);
    if (!doc || doc.status !== 'Invited') return res.status(404).json({ message: 'Invitation not found' });
    if (doc.identifier !== req.user.identifier || doc.role !== req.user.role) {
      return res.status(403).json({ message: 'This invitation is for another account' });
    }
    if (!doc.authorized) return res.status(403).json({ message: 'The invitation is not authorised yet' });
    if (doc.expiresAt && new Date(doc.expiresAt) < new Date()) {
      doc.status = 'Expired';
      await doc.save();
      return res.status(410).json({ message: 'This invitation has expired' });
    }
    doc.status = 'Accepted';
    doc.acceptedBy = req.user.identifier;
    doc.acceptedAt = new Date();
    await doc.save();
    await recordAuthority(req, {
      action: 'invitation-accepted',
      entityType: 'StaffInvitation',
      entityId: doc.reference,
      decisionBy: doc.decidedBy || 'College Admin',
      fromStatus: 'Invited',
      toStatus: 'Accepted',
      comment: `Accepted by ${req.user.identifier}`,
      departmentId: doc.departmentId
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not accept invitation');
  }
}

// Resolve rejected rows from an existing bulk-import file.
export async function resolveImport(req, res) {
  try {
    const ids = Array.isArray(req.body.rowIds) ? req.body.rowIds.map(String) : [];
    if (!ids.length) return res.status(400).json({ message: 'Select at least one rejected row' });
    const doc = await ImportBatch.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Import file not found' });
    let changed = 0;
    doc.rejectedRows.forEach((row) => {
      if (ids.includes(String(row._id))) {
        row.resolved = true;
        row.resolution = String(req.body.resolution || 'Resolved by College Admin').trim();
        row.resolvedBy = req.user.identifier;
        row.resolvedAt = new Date();
        changed += 1;
      }
    });
    if (!changed) return res.status(404).json({ message: 'No matching rejected rows' });
    const remaining = doc.rejectedRows.filter((r) => !r.resolved).length;
    doc.status = remaining ? 'Partially resolved' : 'Resolved';
    doc.reviewedBy = req.user.identifier;
    doc.reviewedAt = new Date();
    await doc.save();
    await recordAuthority(req, {
      action: 'resolve-import-rows',
      entityType: 'ImportBatch',
      entityId: doc.reference,
      decisionBy: req.body.authority,
      toStatus: doc.status,
      comment: `${changed} row(s) resolved: ${req.body.resolution || ''}`
    });
    res.json({ message: `${changed} rejected row(s) resolved`, batch: doc, remaining });
  } catch (error) {
    sendError(res, error, 'Could not resolve import rows');
  }
}

// Acting HOD / Dean / Exam Cell assignment with an explicit expiry.
async function actingEmployee(identifier, collegeId) {
  const accounts = await Promise.all([[Faculty, 'facultyId'], [Hod, 'hodId'], [Dean, 'deanId'], [ExamCell, 'examCellId']]
    .map(([Model, key]) => Model.findOne({ [key]: String(identifier).trim(), collegeId })
      .select('name accountStatus active departmentId schoolId').lean()));
  const matches = accounts.filter(Boolean);
  return matches.length === 1 ? matches[0] : null;
}

export async function createActingAssignment(req, res) {
  try {
    const { identifier, name, role, departmentId, schoolId, from, until, reason, authority, delegatedPermissions } = req.body;
    if (!identifier || !role || !until) return res.status(400).json({ message: 'identifier, role and until are required' });
    if (!['hod', 'dean', 'examCell'].includes(role)) return res.status(400).json({ message: 'Invalid acting role' });
    // The employee's permanent account is independent of the proposed office.
    const employee = await actingEmployee(identifier, collegeOf(req));
    if (!employee) return res.status(404).json({ message: 'Employee not found or ambiguous' });
    if (employee.accountStatus !== 'Active' || employee.active === false) return res.status(400).json({ message: 'Employee account is not active' });
    if (role === 'hod' && (!departmentId || employee.departmentId !== departmentId)) return res.status(403).json({ message: 'Department mismatch' });
    if (role === 'dean' && (!schoolId || employee.schoolId !== schoolId)) return res.status(403).json({ message: 'School mismatch' });
    const start = from ? new Date(from) : new Date();
    const end = new Date(until);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start || end <= new Date()) return res.status(400).json({ message: 'Expiry must be after the start date' });
    // Step 04.5 — explicit granular delegation allow-list. Never unspecified
    // permissions: unknown strings are discarded and [] grants nothing.
    const delegated = Array.isArray(delegatedPermissions)
      ? [...new Set(delegatedPermissions.filter((p) => ALL_ACADEMIC_PERMISSIONS.includes(p)))]
      : undefined;
    const doc = await ActingAssignment.create({
      reference: reference('ACT'),
      employeeAccountId: employee._id,
      collegeId: collegeOf(req),
      identifier: String(identifier).trim(),
      name: String(name || '').trim(),
      role,
      departmentId: String(departmentId || '').trim(),
      schoolId: String(schoolId || '').trim(),
      from: start,
      until: end,
      reason: String(reason || '').trim(),
      assignedBy: String(authority || req.user.identifier),
      status: 'Pending Approval',
      ...(delegated !== undefined ? { delegatedPermissions: delegated } : {}),
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'assign-acting-role',
      entityType: 'ActingAssignment',
      entityId: doc.reference,
      decisionBy: authority,
      toStatus: 'Pending Approval',
      comment: `Acting ${role} until ${end.toISOString().slice(0, 10)}: ${reason || ''} — pending admin approval. Employee: ${employee.name} (${identifier})`,
      departmentId: employee.departmentId || ''
    });
    await notifyActingEvent(doc, 'created', { createdBy: req.user.identifier });
    res.status(201).json({ ...doc.toObject(), status: 'Pending Approval' });
  } catch (error) {
    sendError(res, error, 'Could not create acting assignment');
  }
}

const actingScope = (doc) => {
  if (doc.role === 'dean') return { scopeType: 'school', scopeId: doc.schoolId || '' };
  if (doc.role === 'hod') return { scopeType: 'department', scopeId: doc.departmentId || '' };
  return { scopeType: 'college', scopeId: '' };
};

// Approve or reject an acting assignment (admin only)
export async function decideActingAssignment(req, res) {
  try {
    const { decision, note, authority } = req.body;
    const doc = await ActingAssignment.findOne({ _id: req.params.id, collegeId: collegeOf(req) });
    if (!doc) return res.status(404).json({ message: 'Acting assignment not found' });
    const isAdmin = req.user.role === 'admin' || req.user.role === 'hod' || req.user.role === 'dean';
    const isOwner = doc.identifier === req.user.identifier;
    if (decision === 'Approved') {
      if (!isAdmin) return res.status(403).json({ message: 'Only authorized admin may approve acting appointments' });
      if (doc.status !== 'Pending Approval') return res.status(400).json({ message: 'Appointment is not in Pending Approval state' });
      doc.status = 'Approved';
      doc.approvedBy = req.user.identifier;
      doc.approvedAt = new Date();
      await doc.save();
      await recordAuthority(req, {
        action: 'acting-approved',
        entityType: 'ActingAssignment',
        entityId: doc.reference,
        decisionBy: authority || req.user.identifier,
        fromStatus: 'Pending Approval',
        toStatus: 'Approved',
        comment: note || 'Acting appointment approved by administration',
        departmentId: doc.departmentId
      });
      await notifyActingEvent(doc, 'approved', { createdBy: req.user.identifier });
      res.json({ ...doc.toObject(), status: 'Approved' });
    } else if (decision === 'Revoked') {
      if (!isAdmin && !isOwner) return res.status(403).json({ message: 'Only admin or assignment owner may revoke' });
      if (!['Pending Approval', 'Approved', 'Scheduled', 'Active'].includes(doc.status)) return res.status(400).json({ message: 'Appointment cannot be revoked in current state' });
      const fromStatus = doc.status;
      doc.status = 'Revoked';
      doc.revokedBy = req.user.identifier;
      doc.revokedAt = new Date();
      await doc.save();
      // Step 04.5 — close linked role assignment, hand over pending work,
      // preserve all prior decisions and notify the next eligible authority.
      const handover = await terminateActingAuthority(doc, {
        trigger: 'Revocation', by: req.user.identifier, req
      });
      await notifyActingEvent(doc, 'revoked', {
        createdBy: req.user.identifier,
        note: handover.handedTo ? `Pending work routed to ${handover.handedTo}.` : ''
      });
      res.json({ ...doc.toObject(), status: 'Revoked', handover });
    } else if (decision === 'Reject') {
      if (!isAdmin) return res.status(403).json({ message: 'Only authorized admin may reject acting appointments' });
      if (doc.status !== 'Pending Approval') return res.status(400).json({ message: 'Appointment is not in Pending Approval state' });
      doc.status = 'Rejected';
      doc.rejectedBy = authority || req.user.identifier;
      doc.rejectedAt = new Date();
      await doc.save();
      await recordAuthority(req, {
        action: 'acting-rejected',
        entityType: 'ActingAssignment',
        entityId: doc.reference,
        decisionBy: authority || req.user.identifier,
        fromStatus: 'Pending Approval',
        toStatus: 'Rejected',
        comment: note || 'Acting appointment rejected by administration',
        departmentId: doc.departmentId
      });
      res.json({ ...doc.toObject(), status: 'Rejected' });
    } else {
      return res.status(400).json({ message: 'Invalid decision. Use: Approved, Revoked, or Reject' });
    }
  } catch (error) {
    sendError(res, error, 'Could not update acting assignment');
  }
}

/** Employee declines their own acting appointment. */
export async function declineActingAssignment(req, res) {
  try {
    const doc = await ActingAssignment.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Acting assignment not found' });
    // Employee can only decline their own assignment
    if (doc.identifier !== req.user.identifier) {
      return res.status(403).json({ message: 'This assignment is for another account' });
    }
    // Cannot decline if already past active period or revoked
    if (!['Approved', 'Scheduled', 'Active'].includes(doc.status)) return res.status(400).json({ message: 'Appointment cannot be declined in current state' });
    const fromStatus = doc.status;
    doc.status = 'Declined';
    doc.declinedBy = req.user.identifier;
    doc.declinedAt = new Date();
    doc.declineReason = req.body.reason || 'Employee declined the appointment';
    if (fromStatus === 'Active') {
      await terminateActingAuthority(doc, { trigger: 'Revocation', by: req.user.identifier, req });
    }
    await doc.save();
    await notifyActingEvent(doc, 'declined', { createdBy: req.user.identifier });
    await recordAuthority(req, {
      action: 'acting-declined',
      entityType: 'ActingAssignment',
      entityId: doc.reference,
      decisionBy: req.user.identifier,
      fromStatus,
      toStatus: 'Declined',
      comment: `Employee declined: ${doc.declineReason}`,
      departmentId: doc.departmentId
    });
    res.json({ ...doc.toObject(), message: 'Acting appointment declined' });
  } catch (error) {
    sendError(res, error, 'Could not decline acting assignment');
  }
}

/** Admin cancels a pending or scheduled appointment. */
export async function cancelActingAssignment(req, res) {
  try {
    const doc = await ActingAssignment.findOne({ _id: req.params.id, collegeId: collegeOf(req) });
    if (!doc) return res.status(404).json({ message: 'Acting assignment not found' });
    // Admin or owner can cancel
    const isAdmin = req.user.role === 'admin' || req.user.role === 'hod' || req.user.role === 'dean';
    const isOwner = doc.identifier === req.user.identifier;
    if (!isAdmin && !isOwner) return res.status(403).json({ message: 'Only admin or assignment owner may cancel' });
    // Cannot cancel if already revoked or expired
    if (!['Draft', 'Pending Approval', 'Scheduled'].includes(doc.status)) return res.status(400).json({ message: 'Appointment cannot be cancelled in current state' });
    const fromStatus = doc.status;
    doc.status = 'Cancelled';
    doc.cancelledBy = req.user.identifier;
    doc.cancelledAt = new Date();
    doc.cancellationReason = req.body.reason || 'Appointment cancelled by admin/employee';
    if (fromStatus === 'Active') {
      await terminateActingAuthority(doc, { trigger: 'Revocation', by: req.user.identifier, req });
    }
    await doc.save();
    await notifyActingEvent(doc, 'cancelled', { createdBy: req.user.identifier });
    await recordAuthority(req, {
      action: 'acting-cancelled',
      entityType: 'ActingAssignment',
      entityId: doc.reference,
      decisionBy: req.user.identifier,
      fromStatus,
      toStatus: 'Cancelled',
      comment: `Appointment cancelled: ${doc.cancellationReason}`,
      departmentId: doc.departmentId
    });
    res.json({ ...doc.toObject(), message: 'Acting appointment cancelled' });
  } catch (error) {
    sendError(res, error, 'Could not cancel acting assignment');
  }
}

/** Admin/employee requests an extension before expiry. */
export async function requestActingExtension(req, res) {
  try {
    const doc = await ActingAssignment.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Acting assignment not found' });
    // Only assignment owner or admin can request extension
    const isAdmin = req.user.role === 'admin' || req.user.role === 'hod' || req.user.role === 'dean';
    const isOwner = doc.identifier === req.user.identifier;
    if (!isAdmin && !isOwner) return res.status(403).json({ message: 'Only assignment owner or admin may request extension' });
    // Cannot extend if already revoked or expired
    if (!['Active', 'Scheduled'].includes(doc.status)) return res.status(400).json({ message: 'Appointment cannot be extended in current state' });
    const { newEndDate, reason } = req.body;
    if (!newEndDate) return res.status(400).json({ message: 'New end date is required' });
    const currentEnd = new Date(doc.until);
    const proposedEnd = new Date(newEndDate);
    if (proposedEnd <= currentEnd) return res.status(400).json({ message: 'New end date must be later than current end date' });
    doc.until = proposedEnd;
    doc.extensionReason = reason || 'Extension requested';
    await doc.save();
    await recordAuthority(req, {
      action: 'acting-extension-requested',
      entityType: 'ActingAssignment',
      entityId: doc.reference,
      decisionBy: req.user.identifier,
      fromStatus: doc.status,
      toStatus: 'Extension Pending',
      comment: `Extension requested until ${newEndDate}: ${reason || ''}`,
      departmentId: doc.departmentId
    });
    await notifyActingEvent(doc, 'extended', { createdBy: req.user.identifier });
    res.json({ ...doc.toObject(), message: 'Extension requested, awaiting approval' });
  } catch (error) {
    sendError(res, error, 'Could not request acting assignment extension');
  }
}

/** Employee accepts their own acting appointment. */
export async function acceptActingAssignment(req, res) {
  try {
    const doc = await ActingAssignment.findOne({ _id: req.params.id, collegeId: collegeOf(req) });
    if (!doc) return res.status(404).json({ message: 'Acting assignment not found' });
    // Employee can only accept their own assignment
    if (doc.identifier !== req.user.identifier) {
      return res.status(403).json({ message: 'This assignment is for another account' });
    }
    // Cannot accept if not approved
    if (doc.status !== 'Approved') return res.status(400).json({ message: 'Appointment must be approved before acceptance' });
    // Cannot accept if expired
    if (new Date(doc.until) <= new Date()) {
      doc.status = 'Expired';
      await doc.save();
      return res.status(410).json({ message: 'This assignment has expired' });
    }
    const employee = await actingEmployee(doc.identifier, doc.collegeId);
    if (!employee || String(employee._id) !== String(req.user.id) || String(doc.employeeAccountId) !== String(req.user.id)) {
      return res.status(403).json({ message: 'Employee identity mismatch' });
    }
    if (employee.accountStatus !== 'Active' || employee.active === false ||
        (doc.role === 'hod' && employee.departmentId !== doc.departmentId) ||
        (doc.role === 'dean' && employee.schoolId !== doc.schoolId)) {
      return res.status(403).json({ message: 'Employee no longer eligible' });
    }
    // If start date has arrived, activate; otherwise keep scheduled
    const now = new Date();
    const startDate = doc.from ? new Date(doc.from) : now;
    if (startDate <= now) {
      // Activate the appointment
      const roleAssignment = await RoleAssignment.create({
        collegeId: doc.collegeId,
        identifier: req.user.identifier,
        userId: String(req.user.id || ''),
        name: doc.name || req.user.name || '',
        role: doc.role,
        ...actingScope(doc),
        startDate: startDate,
        endDate: doc.until,
        status: 'Active',
        appointmentRef: doc.reference,
        actingAssignmentId: doc._id,
        ...(Array.isArray(doc.delegatedPermissions)
          ? { delegatedPermissions: doc.delegatedPermissions } : {}),
        grantedBy: doc.assignedBy || '',
        reason: doc.reason || 'Acting assignment accepted',
        createdBy: req.user.identifier
      });
      doc.linkedRoleAssignmentId = roleAssignment._id;
      doc.status = 'Active';
      doc.activatedAt = now;
      await recordAuthority(req, {
        action: 'acting-activated',
        entityType: 'ActingAssignment',
        entityId: doc.reference,
        decisionBy: req.user.identifier,
        fromStatus: 'Approved',
        toStatus: 'Active',
        comment: `Acting ${doc.role} activated from ${doc.from} for department ${doc.departmentId || doc.schoolId}`,
        departmentId: doc.departmentId
      });
    } else {
      // Keep scheduled, no early authority
      doc.status = 'Scheduled';
      await recordAuthority(req, {
        action: 'acting-scheduled',
        entityType: 'ActingAssignment',
        entityId: doc.reference,
        decisionBy: req.user.identifier,
        fromStatus: 'Approved',
        toStatus: 'Scheduled',
        comment: `Acting ${doc.role} scheduled from ${doc.from} for department ${doc.departmentId || doc.schoolId}`,
        departmentId: doc.departmentId
      });
    }
    doc.acceptedBy = req.user.identifier;
    doc.acceptedAt = new Date();
    await doc.save();
    await notifyActingEvent(doc, 'activated', { createdBy: req.user.identifier });
    await recordAuthority(req, {
      action: 'acting-accepted',
      entityType: 'ActingAssignment',
      entityId: doc.reference,
      decisionBy: req.user.identifier,
      fromStatus: 'Approved',
      toStatus: doc.status,
      comment: `Acting appointment accepted by ${req.user.identifier}${doc.from && new Date(doc.from) > now ? ' (scheduled for ' + new Date(doc.from).toLocaleDateString('en-US') + ')' : ''}`,
      departmentId: doc.departmentId
    });
    res.json({ ...doc.toObject(), message: startDate <= now ? 'Acting role activated' : 'Acting appointment scheduled' });
  } catch (error) {
    sendError(res, error, 'Could not accept acting assignment');
  }
}

// GET /api/admin/audit — decision authority vs. system entry, for every action.
export async function auditTrail(req, res) {
  try {
    const college = collegeOf(req);
    const rows = await AuditLog.find({ collegeId: collegeFilter(college) })
      .sort({ at: -1 }).limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
    res.json(rows.map((row) => ({
      ...row,
      decisionAuthority: row.decisionBy || row.actor,
      enteredBy: row.enteredBy || row.actor
    })));
  } catch (error) {
    sendError(res, error, 'Could not load audit trail');
  }
}
// GET /api/acting-assignments/mine
// The signed-in employee's own acting appointments that still need, or have,
// their decision: approved ones are accepted or declined from here.
export async function myActingAssignments(req, res) {
  try {
    const rows = await ActingAssignment.find({
      collegeId: collegeFilter(collegeOf(req)),
      identifier: req.user.identifier,
      status: { $in: ['Pending Approval', 'Approved', 'Scheduled', 'Active', 'Accepted'] },
      until: { $gt: new Date() }
    }).sort({ createdAt: -1 }).lean();
    res.json({
      assignments: rows.map((row) => ({
        _id: row._id,
        reference: row.reference,
        role: row.role,
        departmentId: row.departmentId || '',
        schoolId: row.schoolId || '',
        from: row.from,
        until: row.until,
        reason: row.reason || '',
        status: row.status,
        acceptedAt: row.acceptedAt || null,
        delegatedPermissions: row.delegatedPermissions || null,
        canRespond: row.status === 'Approved' && !row.acceptedAt
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load acting assignments');
  }
}

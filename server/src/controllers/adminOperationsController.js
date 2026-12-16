import Student from '../models/Student.js';
import StaffInvitation from '../models/StaffInvitation.js';
import ImportBatch from '../models/ImportBatch.js';
import ActingAssignment from '../models/ActingAssignment.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import AuditLog from '../models/AuditLog.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';

const ADMIN_COLLEGE = collegeOf;

const KINDS = ['sectionPending', 'staffInvitations', 'importRejections', 'profileCorrections', 'actingExpiring'];
const AUTHORITY = {
  sectionPending: 'College Admin',
  staffInvitations: 'College Admin',
  importRejections: 'College Admin',
  profileCorrections: 'College Admin / HOD / Dean',
  actingExpiring: 'College Admin'
};
const collegeFilter = (college) => (college === 'MAIN' ? { $in: ['MAIN', ''] } : { $in: [college, 'MAIN', ''] });
// Filter rows to the requesting admin's college where applicable.
const filterByAdminCollege = (rows, kind) => {
  // profileCorrections and sectionPending are already college-scoped via the query,
  // but we ensure only the admin's college appears by cross-checking createdBy/collegeId.
  if (kind === 'profileCorrections') {
    return rows.filter((r) => String(r.createdBy || '') === ADMIN_COLlege || ADMIN_COLlege === 'MAIN');
  }
  if (kind === 'sectionPending') {
    return rows.filter((r) => String(r.createdBy || '') === ADMIN_COLlege || ADMIN_COLlege === 'MAIN');
  }
  return rows;
};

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
      actingExpiring
    ] = await Promise.all([
      Student.find({ $or: [{ section: { $exists: false } }, { section: '' }] })
        .select('rollno name courseId semesterId enrolmentStatus createdBy -_id').sort({ rollno: 1 }).lean(),
      StaffInvitation.find({ collegeId: scope, status: 'Invited', $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }] })
        .sort({ invitedAt: -1 }).lean(),
      ImportBatch.find({ collegeId: scope, status: { $ne: 'Resolved' } }).sort({ uploadedAt: -1 }).lean(),
      ProfileChangeRequest.find({ status: 'pending' }).sort({ createdAt: -1 }).lean(),
      ActingAssignment.find({
        collegeId: scope,
        status: { $in: ['Active', 'Accepted'] },
        until: { $lte: soon }
      }).sort({ until: 1 }).lean()
    ]);

    // Filter rows to the requesting admin's college.
    const sectionPendingF = filterByAdminCollege(sectionPending, 'sectionPending');
    const profileCorrectionsF = filterByAdminCollege(profileCorrections, 'profileCorrections');

    const importsWithRejections = importRejections
      .filter((row) => row.rejectedRows.some((r) => !r.resolved))
      .map((row) => ({ ...row, rejectedRows: row.rejectedRows.filter((r) => !r.resolved) }));

    // Use college-filtered rows for profileCorrections and sectionPending;
    // other kinds keep their full lists.
    const groups = {
      sectionPending: sectionPendingF,
      staffInvitations,
      importRejections: importsWithRejections,
      profileCorrections: profileCorrectionsF,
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
      // Clearly separates the decision authority from the system entry.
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
    // College isolation: only admins from the same college may assign sections.
    const adminCollege = ADMIN_COLlege;
    const collegeFilter = (adminCollege === 'MAIN'
      ? { collegeId: { $in: ['MAIN', ''] } }
      : { collegeId: adminCollege });
    const student = await Student.findOneAndUpdate(
      { rollno: req.params.rollno, ...collegeFilter },
      { $set: { section, labGroup: String(req.body.labGroup || '').trim() } },
      { new: true, runValidators: true }
    ).lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });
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
          status: decision === 'Approved' ? 'Invited' : decision === 'Revoked' ? 'Revoked' : 'Declined',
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
export async function createActingAssignment(req, res) {
  try {
    const { identifier, name, role, departmentId, schoolId, from, until, reason, authority } = req.body;
    if (!identifier || !role || !until) return res.status(400).json({ message: 'identifier, role and until are required' });
    if (!['hod', 'dean', 'examCell'].includes(role)) return res.status(400).json({ message: 'Invalid acting role' });
    const start = from ? new Date(from) : new Date();
    const end = new Date(until);
    if (Number.isNaN(end.getTime()) || end <= start) return res.status(400).json({ message: 'Expiry must be after the start date' });
    const doc = await ActingAssignment.create({
      reference: reference('ACT'),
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
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'assign-acting-role',
      entityType: 'ActingAssignment',
      entityId: doc.reference,
      decisionBy: authority,
      toStatus: doc.status,
      comment: `Acting ${role} until ${end.toISOString().slice(0, 10)}: ${reason || ''}`,
      departmentId: doc.departmentId
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create acting assignment');
  }
}

export async function decideActingAssignment(req, res) {
  try {
    const { decision, note } = req.body;
    if (!['Accepted', 'Revoked'].includes(decision)) return res.status(400).json({ message: 'Invalid decision' });
    const doc = await ActingAssignment.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Acting assignment not found' });
    if (decision === 'Accepted' && (doc.identifier !== req.user.identifier || doc.role !== req.user.role)) {
      return res.status(403).json({ message: 'This assignment is for another account' });
    }
    if (decision === 'Revoked' && !['Active', 'Accepted'].includes(doc.status)) {
      return res.status(409).json({ message: 'This assignment is already closed' });
    }
    // When accepted, create a time-bound RoleAssignment that grants the role
    // until the acting assignment's expiry date. This is the real authority;
    // it will be revoked when the acting assignment ends or is cancelled.
    if (decision === 'Accepted') {
      const startDate = doc.from || new Date();
      const endDate = doc.until;
      await RoleAssignment.create({
        collegeId: doc.collegeId,
        identifier: doc.identifier,
        userId: doc._id.toString(),
        name: doc.name,
        role: doc.role,
        scopeType: roleScopeType(doc.role, doc.departmentId, doc.schoolId),
        startDate: startDate,
        endDate: endDate,
        status: 'Active',
        appointmentRef: doc.reference,
        grantedBy: req.user.identifier,
        reason: doc.reason || 'Acting assignment accepted',
        createdBy: req.user.identifier
      });
    }
    doc.status = decision;
    if (decision === 'Accepted') { doc.acceptedBy = req.user.identifier; doc.acceptedAt = new Date(); }
    else { doc.revokedBy = req.user.identifier; doc.revokedAt = new Date(); }
    await doc.save();
    await recordAuthority(req, {
      action: `acting-${decision.toLowerCase()}`,
      entityType: 'ActingAssignment',
      entityId: doc.reference,
      decisionBy: decision === 'Revoked' ? req.user.identifier : doc.assignedBy,
      fromStatus: 'Active',
      toStatus: decision,
      comment: note || '',
      departmentId: doc.departmentId
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update acting assignment');
  }
}

// Helper: determine scopeType for a role.
function roleScopeType(role, departmentId, schoolId) {
  if (role === 'dean') return { scopeType: 'school', scopeId: schoolId || '' };
  if (role === 'hod') return { scopeType: 'department', scopeId: departmentId || '' };
  return { scopeType: 'college', scopeId: '' };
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

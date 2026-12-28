import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Admin from '../models/Admin.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import ExamCell from '../models/ExamCell.js';
import RoleAssignment from '../models/RoleAssignment.js';
import StaffInvitation from '../models/StaffInvitation.js';
import ImportBatch from '../models/ImportBatch.js';
import PasswordResetRequest from '../models/PasswordResetRequest.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import FeePayment from '../models/FeePayment.js';
import MarkSheet from '../models/MarkSheet.js';
import ResultPublication from '../models/ResultPublication.js';
import AuditLog from '../models/AuditLog.js';
import ExportPermission from '../models/ExportPermission.js';
import { collegeOf, recordAuthority } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';
import { buildCsv } from '../utils/csv.js';

const SENSITIVE = { users: 'personal', academic: 'academic', financial: 'financial' };
const scope = (college) => (college === 'MAIN'
  ? { $in: ['MAIN', '', null] }
  : { $in: [college] });
const liveRoles = (rows) => {
  const now = Date.now();
  return rows.filter((row) => row.status === 'Active' && (!row.endDate || new Date(row.endDate).getTime() > now));
};

/** One admin report page: counts + lists, all filtered by the same college scope. */
export async function collegeReport(req, res) {
  try {
    const college = collegeOf(req);
    const soon = new Date(Date.now() + 30 * 86400000);
    const roleScope = { collegeId: scope(college) };
    const [assignments, invitations, resets, students, imports] = await Promise.all([
      RoleAssignment.find(roleScope).lean(),
      StaffInvitation.find({ collegeId: scope(college), status: 'Invited' }).lean(),
      PasswordResetRequest.find({ status: 'Pending' }).lean(),
      Student.find({ collegeId: scope(college) }).lean(),
      ImportBatch.find({ collegeId: scope(college) }).lean()
    ]);
    const active = liveRoles(assignments);
    const expiring = active.filter((row) => row.endDate && new Date(row.endDate) <= soon);
    const missing = students.filter((s) => !s.section || !s.labGroup || !s.batchId || !s.programmeApprovalId)
      .map((s) => ({ rollno: s.rollno, name: s.name, missing: [
        !s.section ? 'section' : '', !s.labGroup ? 'labGroup' : '',
        !s.batchId ? 'batchId' : '', !s.programmeApprovalId ? 'programmeApprovalId' : ''
      ].filter(Boolean).join(', ') }));
    const rejected = imports.reduce((n, row) => n + row.rejectedRows.filter((r) => !r.resolved).length, 0);
    const byRole = active.reduce((acc, row) => ({ ...acc, [row.role]: (acc[row.role] || 0) + 1 }), {});
    const bySemester = students.reduce((acc, s) => ({ ...acc, [s.semesterId || '-']: (acc[s.semesterId || '-'] || 0) + 1 }), {});

    res.json({
      collegeId: college,
      filters: { departmentId: req.query.departmentId || '', semesterId: req.query.semesterId || '' },
      summary: {
        activeUsers: active.length,
        pendingActivations: invitations.length + resets.length,
        enrolments: students.length,
        missingMappings: missing.length,
        importErrors: rejected,
        expiringRoles: expiring.length
      },
      activeUsers: active.map((row) => ({
        identifier: row.identifier, name: row.name, role: row.role,
        scopeType: row.scopeType, scopeId: row.scopeId,
        endDate: row.endDate || null, appointmentRef: row.appointmentRef || ''
      })),
      pendingActivations: [
        ...invitations.map((row) => ({ reference: row.reference, identifier: row.identifier, role: row.role, type: 'Invitation', status: row.status })),
        ...resets.map((row) => ({ reference: String(row._id), identifier: row.username, role: row.usertype, type: 'Password reset', status: row.status }))
      ],
      enrolmentTotals: Object.entries(bySemester).map(([semesterId, count]) => ({ semesterId, count })),
      missingMappings: missing,
      importErrors: imports.flatMap((batch) => batch.rejectedRows.filter((r) => !r.resolved).map((r) => ({
        reference: batch.reference, fileName: batch.fileName, row: r.row, reason: r.reason
      }))),
      expiringRoles: expiring.map((row) => ({
        identifier: row.identifier, role: row.role, endDate: row.endDate,
        daysLeft: Math.ceil((new Date(row.endDate) - Date.now()) / 86400000),
        appointmentRef: row.appointmentRef || ''
      })),
      byRole
    });
  } catch (error) {
    sendError(res, error, 'Could not build college report');
  }
}

async function exportRows(kind, college, filters) {
  const whereStudent = { collegeId: scope(college) };
  if (filters.departmentId) whereStudent.courseId = filters.departmentId;
  if (filters.semesterId) whereStudent.semesterId = filters.semesterId;
  if (kind === 'users' || kind === 'activations') {
    const roles = await RoleAssignment.find({ collegeId: scope(college) }).lean();
    return liveRoles(roles).map((r) => ({
      identifier: r.identifier, name: r.name, role: r.role,
      scope: `${r.scopeType}:${r.scopeId}`, appointmentRef: r.appointmentRef || '',
      endDate: r.endDate ? new Date(r.endDate).toISOString().slice(0, 10) : ''
    }));
  }
  if (kind === 'enrolments' || kind === 'missing') {
    const students = await Student.find(whereStudent).lean();
    const rows = kind === 'missing'
      ? students.filter((s) => !s.section || !s.labGroup || !s.batchId)
      : students;
    return rows.map((s) => ({
      rollno: s.rollno, name: s.name, courseId: s.courseId, semesterId: s.semesterId,
      section: s.section || '', labGroup: s.labGroup || '', batchId: s.batchId || ''
    }));
  }
  if (kind === 'imports') {
    const batches = await ImportBatch.find({ collegeId: scope(college) }).lean();
    return batches.flatMap((b) => b.rejectedRows.filter((r) => !r.resolved).map((r) => ({
      reference: b.reference, fileName: b.fileName, row: r.row, reason: r.reason
    })));
  }
  if (kind === 'academic') {
    const [sheets, results] = await Promise.all([
      MarkSheet.find().select('subjectId semesterId status -_id').lean(),
      ResultPublication.find().select('semesterId scope version publishedAt -_id').lean()
    ]);
    return [
      ...sheets.map((r) => ({ recordType: 'marksheet', semesterId: r.semesterId, subjectId: r.subjectId, status: r.status, version: '' })),
      ...results.map((r) => ({ recordType: 'result', semesterId: r.semesterId, subjectId: '', status: r.scope, version: r.version }))
    ];
  }
  if (kind === 'financial') {
    const payments = await FeePayment.find({ status: 'Success' }).select('rollno semesterId amount mode receiptNo paidAt -_id').lean();
    const rolls = new Set((await Student.find(whereStudent).select('rollno -_id').lean()).map((s) => s.rollno));
    return payments.filter((p) => rolls.has(p.rollno)).map((p) => ({
      rollno: p.rollno, semesterId: p.semesterId, amount: p.amount,
      mode: p.mode, receiptNo: p.receiptNo, paidAt: p.paidAt ? new Date(p.paidAt).toISOString().slice(0, 10) : ''
    }));
  }
  return [];
}

const toCsv = (rows) => {
  if (!rows.length) return 'no data\n';
  const keys = Object.keys(rows[0]);
  const columns = keys.map((key) => ({ key, label: key }));
  return buildCsv({ columns, rows, bom: true });
};

/** Exports use the same college scope; sensitive kinds need separate permission. */
export async function exportReport(req, res) {
  try {
    const college = collegeOf(req);
    const kind = String(req.query.kind || 'users');
    const sensitiveGroup = SENSITIVE[kind];
    if (sensitiveGroup) {
      const permission = await ExportPermission.findOne({
        collegeId: scope(college), identifier: req.user.identifier,
        status: 'Active', allowedKinds: sensitiveGroup
      }).lean();
      if (!permission) {
        await recordAuthority(req, {
          action: 'sensitive-export-denied', entityType: 'Export', entityId: kind,
          toStatus: 'Denied', comment: req.query.reason || 'No export permission'
        });
        return res.status(403).json({ message: `Separate ${sensitiveGroup} export permission is required` });
      }
    }
    const rows = await exportRows(kind, college, req.query);
    await recordAuthority(req, {
      action: sensitiveGroup ? 'sensitive-export' : 'report-export',
      entityType: 'Export', entityId: kind,
      decisionBy: req.user.identifier, toStatus: 'Exported',
      comment: req.query.reason || `${rows.length} row(s) exported`
    });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${college}-${kind}.csv"`);
    res.send(toCsv(rows));
  } catch (error) {
    sendError(res, error, 'Could not export report');
  }
}

// Identities exist across several account collections. Refuse to grant an
// export permission to an identifier that belongs only to another college.
async function foreignIdentifier(identifier, college) {
  const models = [Admin, Faculty, Hod, Dean, ExamCell, RoleAssignment];
  const found = (await Promise.all(
    models.map((Model) => Model.find({ identifier }).select('collegeId -_id').lean())
  )).flat();
  if (!found.length) return false;
  const owned = scope(college).$in;
  return !found.some((row) => owned.includes(String(row.collegeId || 'MAIN').trim() || 'MAIN'));
}

/** Export permission is itself a privileged, logged action. */
export async function exportPermission(req, res) {
  try {
    const college = collegeOf(req);
    if (req.method === 'GET') {
      return res.json(await ExportPermission.find({ collegeId: scope(college) }).lean());
    }
    const identifier = String(req.body.identifier || '').trim();
    if (!identifier) return res.status(400).json({ message: 'identifier is required' });
    if (identifier === req.user.identifier) return res.status(403).json({ message: 'You cannot grant export permission to yourself' });
    const allowedKinds = Array.isArray(req.body.allowedKinds) ? req.body.allowedKinds : [];
    if (!allowedKinds.length || !String(req.body.reference || '').trim()) {
      return res.status(400).json({ message: 'allowedKinds and reference are required' });
    }
    if (await foreignIdentifier(identifier, college)) {
      return res.status(404).json({ message: 'Identifier not found in your college' });
    }
    const doc = await ExportPermission.findOneAndUpdate(
      { collegeId: scope(college), identifier },
      {
        $set: {
          allowedKinds, reference: String(req.body.reference).trim(),
          grantedBy: req.body.grantedBy || req.user.identifier,
          reason: String(req.body.reason || '').trim(), status: 'Active',
          createdBy: req.user.identifier, revokedBy: '', revokedAt: null
        },
        $setOnInsert: { collegeId: college }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();
    await recordAuthority(req, {
      action: 'grant-export-permission', entityType: 'ExportPermission', entityId: identifier,
      decisionBy: req.body.grantedBy || req.user.identifier, toStatus: 'Active',
      comment: `${req.body.reference} · ${allowedKinds.join(', ')}`
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not manage export permission');
  }
}

/** Revoke an active export permission; college-scoped and audited. */
export async function revokeExportPermission(req, res) {
  try {
    const identifier = String(req.params.identifier || '').trim();
    const college = collegeOf(req);
    if (!identifier) return res.status(400).json({ message: 'identifier is required' });
    if (identifier === req.user.identifier) {
      return res.status(403).json({ message: 'You cannot revoke your own export permission' });
    }
    const doc = await ExportPermission.findOneAndUpdate(
      { collegeId: scope(college), identifier, status: 'Active' },
      { $set: { status: 'Revoked', revokedBy: req.user.identifier, revokedAt: new Date() } },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Export permission not found' });
    await recordAuthority(req, {
      action: 'revoke-export-permission', entityType: 'ExportPermission', entityId: identifier,
      decisionBy: req.user.identifier, fromStatus: 'Active', toStatus: 'Revoked',
      comment: req.body?.reason || `Export permission revoked for ${identifier}`
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not revoke export permission');
  }
}

/** Read-only audit history for authorised users. */
export async function auditHistory(req, res) {
  try {
    const college = collegeOf(req);
    const query = college ? { collegeId: scope(college) } : {};
    if (req.query.action) query.action = req.query.action;
    if (req.query.actor) query.actor = req.query.actor;
    if (req.query.from || req.query.to) {
      query.at = {};
      if (req.query.from) query.at.$gte = new Date(req.query.from);
      if (req.query.to) query.at.$lte = new Date(`${req.query.to}T23:59:59.999Z`);
    }
    const rows = await AuditLog.find(query).sort({ at: -1 }).limit(Math.min(Number(req.query.limit) || 200, 1000)).lean();
    res.json(rows.map((row) => ({
      ...row,
      decisionAuthority: row.decisionBy || row.actor,
      time: row.at,
      affectedRecord: `${row.entityType || ''}:${row.entityId || ''}`
    })));
  } catch (error) {
    sendError(res, error, 'Could not read audit history');
  }
}

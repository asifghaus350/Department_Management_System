import AcademicEscalation from '../models/AcademicEscalation.js';
import TimetableChange from '../models/TimetableChange.js';
import Timetable from '../models/Timetable.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import { assertAcademicAuthority, ACADEMIC_PERMISSIONS as P } from '../services/effectiveAuthority.js';
import { notifyAuthorityOnce, findAlternativeReviewerIfNeeded } from '../services/escalationSupport.js';
import { recordAuthority, reference } from '../utils/authority.js';
import { collegeIdQuery, resolveCollegeId } from '../middleware/collegeScope.js';
import { sendError } from '../utils/crud.js';

const ACTIVE = ['Pending', 'Under Review', 'Returned'];

function fail(status, message, code = 'ESCALATION_ERROR') {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function pushHistory(doc, action, req, fromStatus, toStatus, comment = '') {
  const a = req.authority;
  doc.history = doc.history || [];
  doc.history.push({
    action, actor: req.user.identifier, role: req.user.role,
    actingRole: a?.effectiveAcademicRole || req.actingRole || '',
    actingAssignmentId: a?.actingAssignmentId || '',
    fromStatus, toStatus, comment, at: new Date()
  });
}

async function resolveOriginal(req, body) {
  const college = resolveCollegeId(req.collegeId);
  const type = String(body.originalType || 'Academic');
  const id = String(body.originalId || '');
  if (!['Timetable', 'TeachingAllocation', 'TimetableChange', 'Academic'].includes(type)) {
    throw fail(400, 'Invalid originalType');
  }
  if (!id || type === 'Academic') return { type, doc: null };
  if (!/^[a-f0-9]{24}$/i.test(id)) throw fail(400, 'Invalid originalId');
  const models = {
    TimetableChange, Timetable, TeachingAllocation
  };
  const doc = await models[type].findOne({ _id: id, collegeId: collegeIdQuery(college) }).lean();
  if (!doc) throw fail(404, 'Original request not found');
  return { type, doc };
}

export async function createEscalation(req, res) {
  try {
    const authority = await assertAcademicAuthority(req, P.ESCALATION_CREATE);
    const college = resolveCollegeId(authority.collegeId);
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 3) return res.status(400).json({ message: 'An escalation reason is required' });
    const category = String(req.body.category || 'AuthorizedReviewRequest');
    if (!['NoEligibleReviewer', 'AcademicDisagreement', 'CrossDepartment',
      'UnresolvedAllocation', 'AuthorizedReviewRequest', 'SelfApprovalRouting'].includes(category)) {
      return res.status(400).json({ message: 'Invalid escalation category' });
    }
    const { type, doc } = await resolveOriginal(req, req.body);
    const departmentId = String(req.body.departmentId || doc?.courseId || authority.departmentId || '');
    const schoolId = String(req.body.schoolId || authority.schoolId || '');
    // College and department isolation from trusted authority — never body.
    if (authority.isActing && authority.effectiveAcademicRole === 'hod'
        && authority.departmentId && departmentId !== authority.departmentId) {
      return res.status(403).json({ message: 'Cannot escalate outside your authorized department' });
    }
    if (authority.isActing && authority.effectiveAcademicRole === 'dean'
        && authority.schoolId && schoolId !== authority.schoolId) {
      return res.status(403).json({ message: 'Cannot escalate outside your authorized school' });
    }
    const activeKey = doc ? `${college}|${type}|${doc._id}` : '';
    if (activeKey) {
      const duplicate = await AcademicEscalation.findOne({ activeKey }).lean();
      if (duplicate) {
        return res.status(409).json({
          message: 'An active escalation already exists for this request',
          code: 'DUPLICATE_ESCALATION', escalation: duplicate
        });
      }
      // Escalation loop guard: an escalation cannot originate from an already
      // escalated request that this user created or decided.
      if (doc.escalationId) {
        const prior = await AcademicEscalation.findById(doc.escalationId).lean();
        if (prior && [prior.escalatedBy, prior.decidedBy].includes(req.user.identifier)) {
          return res.status(409).json({ message: 'Escalation loop prevented', code: 'ESCALATION_LOOP' });
        }
      }
    }
    const created = await AcademicEscalation.create({
      reference: reference('ESC'),
      collegeId: college,
      departmentId,
      schoolId,
      originalType: type,
      originalId: doc ? String(doc._id) : '',
      activeKey,
      escalatedBy: req.user.identifier,
      escalatedByEmployeeId: authority.employeeId || null,
      originalAuthority: req.user.identifier,
      reviewingAuthority: String(req.body.reviewingAuthority || ''),
      reason,
      category,
      status: 'Pending'
    });
    pushHistory(created, 'created', req, '', 'Pending', reason);
    await created.save();
    await recordAuthority(req, {
      action: 'escalation-created', entityType: 'AcademicEscalation',
      entityId: String(created._id), toStatus: 'Pending', comment: reason,
      departmentId, reference: created.reference, requestId: activeKey || created.reference,
      reason
    });
    // Notify the reviewing Dean(s) or HOD(s) in the authorized school/department.
    await findAlternativeReviewerIfNeeded({ req, escalation: created });
    res.status(201).json(created);
  } catch (error) {
    sendError(res, error, 'Could not create escalation');
  }
}

export async function listEscalations(req, res) {
  try {
    const authority = await assertAcademicAuthority(req, P.ESCALATION_REVIEW);
    const query = { collegeId: collegeIdQuery(authority.collegeId) };
    if (authority.effectiveAcademicRole === 'hod' && authority.departmentId) {
      query.departmentId = authority.departmentId;
    } else if (authority.effectiveAcademicRole === 'dean' && authority.schoolId) {
      query.schoolId = authority.schoolId;
    }
    if (req.query.status) query.status = String(req.query.status);
    if (req.query.category) query.category = String(req.query.category);
    const items = await AcademicEscalation.find(query).sort({ createdAt: -1 })
      .limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
    res.json(items);
  } catch (error) {
    sendError(res, error, 'Could not load escalations');
  }
}

export async function getEscalation(req, res) {
  try {
    const authority = await assertAcademicAuthority(req, P.ESCALATION_REVIEW);
    const row = await AcademicEscalation.findOne({
      _id: req.params.id, collegeId: collegeIdQuery(authority.collegeId)
    }).lean();
    if (!row) return res.status(404).json({ message: 'Escalation not found' });
    res.json(row);
  } catch (error) {
    sendError(res, error, 'Could not load escalation');
  }
}

export async function decideEscalation(req, res) {
  try {
    const decision = String(req.body.decision || req.body.action || '').trim().toLowerCase();
    const required = ['approve', 'reject', 'return', 'resolve', 'review'].includes(decision)
      ? (['approve', 'reject', 'resolve'].includes(decision) ? P.ESCALATION_DECIDE : P.ESCALATION_RETURN)
      : P.ESCALATION_REVIEW;
    const authority = await assertAcademicAuthority(req, required);
    const statusTo = {
      approve: 'Approved', reject: 'Rejected', return: 'Returned',
      resolve: 'Resolved', review: 'Under Review'
    }[decision];
    if (!statusTo) return res.status(400).json({ message: 'Invalid escalation decision' });
    const remarks = String(req.body.remarks || req.body.note || req.body.reason || '').trim();
    if (decision === 'reject' && remarks.length < 3) {
      return res.status(400).json({ message: 'A rejection reason is required' });
    }
    const row = await AcademicEscalation.findOne({
      _id: req.params.id, collegeId: collegeIdQuery(authority.collegeId)
    });
    if (!row) return res.status(404).json({ message: 'Escalation not found' });
    if (!ACTIVE.includes(row.status)) {
      return res.status(409).json({ message: `Cannot decide an escalation in ${row.status} state` });
    }
    // Self-approval prevention on escalation decisions.
    if (['approve', 'reject', 'resolve', 'return'].includes(decision)) {
      const ids = [String(req.user.identifier || ''), authority.employeeId ? String(authority.employeeId) : ''].filter(Boolean);
      if (ids.includes(String(row.escalatedBy))) {
        const alternative = await notifyAlternativeEscalationReviewer(row, req);
        return res.status(403).json({
          message: 'You cannot decide your own escalation',
          code: 'SELF_APPROVAL_BLOCKED',
          routedTo: alternative?.identifier || ''
        });
      }
    }
    if (authority.isActing && authority.effectiveAcademicRole === 'dean'
        && authority.schoolId && row.schoolId && row.schoolId !== authority.schoolId) {
      return res.status(403).json({ message: 'Escalation is outside your authorized school' });
    }
    if (authority.isActing && authority.effectiveAcademicRole === 'hod'
        && authority.departmentId && row.departmentId && row.departmentId !== authority.departmentId) {
      return res.status(403).json({ message: 'Escalation is outside your authorized department' });
    }
    const fromStatus = row.status;
    if (['Approved', 'Rejected', 'Resolved'].includes(statusTo)) {
      if (!authority.permissions.includes(P.ESCALATION_DECIDE)) {
        return res.status(403).json({ message: 'You do not have escalation.decide permission' });
      }
    }
    row.status = statusTo;
    row.decision = statusTo;
    row.decisionRemarks = remarks;
    row.decidedBy = req.user.identifier;
    row.decidedByEmployeeId = authority.employeeId || null;
    row.decidedRole = authority.effectiveAcademicRole || req.user.role;
    row.decidedActingAssignmentId = authority.actingAssignmentId || '';
    if (['Approved', 'Rejected', 'Resolved'].includes(statusTo)) {
      row.decidedAt = new Date();
      row.completedAt = new Date();
      row.activeKey = '';
    }
    pushHistory(row, `decision-${decision}`, req, fromStatus, statusTo, remarks);
    await row.save();
    await recordAuthority(req, {
      action: `escalation-${decision}`, entityType: 'AcademicEscalation',
      entityId: String(row._id), fromStatus, toStatus: statusTo,
      comment: remarks || `Escalation ${decision}`, departmentId: row.departmentId,
      reference: row.reference, requestId: String(row._id), reason: remarks
    });
    await notifyAuthorityOnce({
      recipient: row.escalatedBy, audience: 'hod',
      title: `Escalation ${statusTo.toLowerCase()}: ${row.reference}`,
      message: `Your escalation ${row.reference} was ${statusTo.toLowerCase()} by ${req.user.identifier}. ${remarks}`.trim(),
      category: 'request', link: '/hod/timetable', recordId: String(row._id),
      createdBy: req.user.identifier, collegeId: row.collegeId, departmentId: row.departmentId
    });
    res.json(row);
  } catch (error) {
    sendError(res, error, 'Could not decide escalation');
  }
}

export async function withdrawEscalation(req, res) {
  try {
    const authority = await assertAcademicAuthority(req, P.ESCALATION_REVIEW);
    const row = await AcademicEscalation.findOne({
      _id: req.params.id, collegeId: collegeIdQuery(authority.collegeId)
    });
    if (!row) return res.status(404).json({ message: 'Escalation not found' });
    if (row.escalatedBy !== req.user.identifier) {
      return res.status(403).json({ message: 'Only the requester may withdraw an escalation' });
    }
    if (!ACTIVE.includes(row.status)) {
      return res.status(409).json({ message: 'Escalation is already closed' });
    }
    const fromStatus = row.status;
    row.status = 'Withdrawn';
    row.activeKey = '';
    row.completedAt = new Date();
    pushHistory(row, 'withdrawn', req, fromStatus, 'Withdrawn', String(req.body.reason || ''));
    await row.save();
    await recordAuthority(req, {
      action: 'escalation-withdrawn', entityType: 'AcademicEscalation',
      entityId: String(row._id), fromStatus, toStatus: 'Withdrawn',
      departmentId: row.departmentId, reference: row.reference,
      comment: String(req.body.reason || '')
    });
    res.json(row);
  } catch (error) {
    sendError(res, error, 'Could not withdraw escalation');
  }
}

async function findAlternativeReviewer(req, row, { excludeIdentifier = '' } = {}) {
  const { findAlternativeReviewer: find } = await import('../services/effectiveAuthority.js');
  return find({
    collegeId: row.collegeId, departmentId: row.departmentId,
    schoolId: row.schoolId, excludeIdentifier, role: 'dean'
  });
}

async function notifyAlternativeEscalationReviewer(row, req) {
  const ids = [String(req.user.identifier || ''), String(row.escalatedBy || '')];
  const alternative = await findAlternativeReviewer(req, row, { excludeIdentifier: ids[0] });
  if (alternative) {
    await row.updateOne({ $set: { reviewingAuthority: alternative.deanId || alternative.hodId } });
    await notifyAuthorityOnce({
      recipient: alternative.deanId || alternative.hodId,
      audience: 'dean',
      title: `Escalation review restricted: ${row.reference}`,
      message: `Escalation ${row.reference} was created by ${req.user.identifier} and requires independent review.`,
      category: 'request', link: '/dean/timetable-oversight',
      recordId: String(row._id), createdBy: req.user.identifier,
      collegeId: row.collegeId, departmentId: row.departmentId
    });
  }
  return alternative;
}

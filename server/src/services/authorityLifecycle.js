import ActingAssignment from '../models/ActingAssignment.js';
import RoleAssignment from '../models/RoleAssignment.js';
import AuthorityHandover from '../models/AuthorityHandover.js';
import AcademicEscalation from '../models/AcademicEscalation.js';
import TimetableChange from '../models/TimetableChange.js';
import Timetable from '../models/Timetable.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Notification from '../models/Notification.js';
import { recordAuthority, reference } from '../utils/authority.js';
import { resolveCollegeId } from '../middleware/collegeScope.js';

/**
 * Step 04.5 — Acting authority lifecycle, notification, expiry and handover.
 * Pending academic work is never deleted; it is routed to the next eligible
 * authority with a deduplicated handover audit trail.
 */

export async function notifyAuthorityOnce({
  recipient = '', audience = 'hod', title, message, category = 'request',
  link = '', recordId = '', createdBy = 'system', collegeId = 'MAIN', departmentId = ''
}) {
  if (!recipient) return null;
  const college = resolveCollegeId(collegeId);
  const existing = await Notification.findOne({
    recipient, audience, title, category,
    recordId: String(recordId || ''), collegeId: college
  }).select('_id').lean();
  if (existing) return existing;
  return Notification.create({
    recipient, audience, title, message, category, link,
    recordId: String(recordId || ''), createdBy, collegeId: college, departmentId: departmentId || ''
  });
}

/** Notify the acting employee and the department's permanent authority. */
export async function notifyActingEvent(acting, event, { createdBy = 'system', note = '' } = {}) {
  const college = resolveCollegeId(acting.collegeId);
  const audience = acting.role === 'dean' ? 'dean' : 'hod';
  const title = `Acting ${acting.role} appointment ${event}`;
  const message = `Acting ${acting.role} (${acting.departmentId || acting.schoolId}) at ${college} is ${event}.${note ? ` ${note}` : ''}`;
  const tasks = [
    notifyAuthorityOnce({
      recipient: acting.identifier, audience, title, message,
      category: 'request', link: audience === 'hod' ? '/hod/timetable' : '/dean/timetable-oversight',
      recordId: String(acting.reference), createdBy, collegeId: college,
      departmentId: acting.departmentId || ''
    })
  ];
  if (acting.role === 'hod') {
    const hods = await Hod.find({ departmentId: acting.departmentId, collegeId: college })
      .select('hodId -_id').lean();
    tasks.push(...hods.map((h) => notifyAuthorityOnce({
      recipient: h.hodId, audience: 'hod', title, message,
      category: 'request', link: '/hod/timetable',
      recordId: String(acting.reference), createdBy, collegeId: college,
      departmentId: acting.departmentId || ''
    })));
  } else if (acting.role === 'dean') {
    const deans = await Dean.find({ schoolId: acting.schoolId, collegeId: college })
      .select('deanId -_id').lean();
    tasks.push(...deans.map((d) => notifyAuthorityOnce({
      recipient: d.deanId, audience: 'dean', title, message,
      category: 'request', link: '/dean/timetable-oversight',
      recordId: String(acting.reference), createdBy, collegeId: college,
      departmentId: acting.schoolId || ''
    })));
  }
  return Promise.all(tasks);
}

/** Determine the next eligible academic authority for pending work. */
export async function nextEligibleAuthority(acting, { excludeIdentifier = '' } = {}) {
  const college = resolveCollegeId(acting.collegeId);
  if (acting.role === 'hod') {
    const hods = await Hod.find({ departmentId: acting.departmentId, collegeId: college })
      .select('hodId name -_id').lean();
    const permanent = hods.find((h) => h.hodId !== excludeIdentifier && h.hodId !== acting.identifier);
    if (permanent) return { identifier: permanent.hodId, name: permanent.name, role: 'hod', type: 'ReturningHod' };
    const replacement = await ActingAssignment.findOne({
      collegeId: college, role: 'hod', departmentId: acting.departmentId,
      status: 'Active', acceptedAt: { $ne: null }, suspended: { $ne: true },
      from: { $lte: new Date() }, until: { $gt: new Date() },
      identifier: { $ne: acting.identifier }, _id: { $ne: acting._id }
    }).lean();
    if (replacement) {
      return { identifier: replacement.identifier, name: replacement.name, role: 'hod', type: 'Replacement' };
    }
    const deans = await Dean.find({ schoolId: acting.schoolId || '', collegeId: college })
      .select('deanId name -_id').lean();
    if (deans.length) return { identifier: deans[0].deanId, name: deans[0].name, role: 'dean', type: 'EscalatedToDean' };
    return null;
  }
  const deans = await Dean.find({ schoolId: acting.schoolId, collegeId: college })
    .select('deanId name -_id').lean();
  const permanent = deans.find((d) => d.deanId !== excludeIdentifier && d.deanId !== acting.identifier);
  if (permanent) return { identifier: permanent.deanId, name: permanent.name, role: 'dean', type: 'ReturningDean' };
  const replacement = await ActingAssignment.findOne({
    collegeId: college, role: 'dean', schoolId: acting.schoolId,
    status: 'Active', acceptedAt: { $ne: null }, suspended: { $ne: true },
    from: { $lte: new Date() }, until: { $gt: new Date() },
    identifier: { $ne: acting.identifier }, _id: { $ne: acting._id }
  }).lean();
  if (replacement) {
    return { identifier: replacement.identifier, name: replacement.name, role: 'dean', type: 'Replacement' };
  }
  return null;
}

async function recordHandover({
  acting, next, trigger, entityType = '', entityId = '', reason = '', by = 'system'
}) {
  const college = resolveCollegeId(acting.collegeId);
  const handoverKey = `${college}|${acting.reference || acting._id}|${entityType}|${entityId || 'scope'}`;
  try {
    return await AuthorityHandover.findOneAndUpdate(
      { handoverKey },
      {
        $setOnInsert: {
          handoverKey, collegeId: college,
          departmentId: acting.departmentId || '', schoolId: acting.schoolId || '',
          actingAssignmentId: String(acting._id || ''), actingReference: acting.reference || '',
          fromAuthority: acting.identifier, toAuthority: next?.identifier || '',
          trigger, entityType, entityId: String(entityId || ''), reason,
          status: next ? 'HandedOver' : 'Unassigned', createdBy: by
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
  } catch (error) {
    if (error.code === 11000) return AuthorityHandover.findOne({ handoverKey }).lean();
    throw error;
  }
}

/**
 * Hand over all pending responsibility when an acting appointment ends.
 * Original request documents are preserved and annotated, never recreated.
 */
export async function handoverPendingWork(acting, { trigger = 'Expiry', by = 'system' } = {}) {
  const college = resolveCollegeId(acting.collegeId);
  const next = await nextEligibleAuthority(acting, { excludeIdentifier: acting.identifier });
  const summary = {
    timetableChanges: 0, timetableDrafts: 0, allocations: 0, escalations: 0,
    handedTo: next?.identifier || '', records: []
  };

  const handoverTargets = [];
  if (acting.role === 'hod' && acting.departmentId) {
    const [changes, drafts, allocations] = await Promise.all([
      TimetableChange.find({
        collegeId: college, courseId: acting.departmentId,
        status: { $in: ['Pending', 'Returned', 'AwaitingSubstituteAcceptance'] },
        active: { $ne: false }
      }).lean(),
      Timetable.find({
        collegeId: college, courseId: acting.departmentId,
        status: { $in: ['Pending', 'Approved'] }, publishedAt: null
      }).lean(),
      TeachingAllocation.find({
        collegeId: college, courseId: acting.departmentId, status: 'Proposed'
      }).lean()
    ]);
    changes.forEach((c) => handoverTargets.push({ type: 'TimetableChange', doc: c }));
    drafts.forEach((d) => handoverTargets.push({ type: 'Timetable', doc: d }));
    allocations.forEach((a) => handoverTargets.push({ type: 'TeachingAllocation', doc: a }));
  }
  if (acting.role === 'dean' && acting.schoolId) {
    const escalations = await AcademicEscalation.find({
      collegeId: college, schoolId: acting.schoolId,
      status: { $in: ['Pending', 'Under Review', 'Returned'] }
    }).lean();
    escalations.forEach((e) => handoverTargets.push({ type: 'AcademicEscalation', doc: e }));
  }
  const escalationsByRequester = await AcademicEscalation.find({
    collegeId: college,
    status: { $in: ['Pending', 'Under Review', 'Returned'] },
    $or: [{ escalatedBy: acting.identifier }, { reviewingAuthority: acting.identifier }]
  }).lean();
  escalationsByRequester.forEach((e) => {
    if (!handoverTargets.some((t) => t.type === 'AcademicEscalation' && String(t.doc._id) === String(e._id))) {
      handoverTargets.push({ type: 'AcademicEscalation', doc: e });
    }
  });

  for (const { type, doc } of handoverTargets) {
    const handover = await recordHandover({
      acting, next, trigger, entityType: type, entityId: doc._id,
      reason: `Pending ${type} preserved after acting ${acting.role} ${trigger.toLowerCase()}`,
      by
    });
    const update = { handoverTo: next?.identifier || '', handoverAt: new Date() };
    if (type === 'TimetableChange') {
      await TimetableChange.updateOne({ _id: doc._id }, {
        $set: { ...update, ...(next ? { routedTo: next.identifier } : {}) },
        $push: {
          routingHistory: {
            from: acting.identifier, to: next?.identifier || '',
            reason: `Authority ${trigger.toLowerCase()} / handover ${handover.handoverKey}`,
            at: new Date()
          }
        }
      });
      summary.timetableChanges++;
    } else if (type === 'Timetable') {
      summary.timetableDrafts++;
    } else if (type === 'TeachingAllocation') {
      await TeachingAllocation.updateOne({ _id: doc._id }, { $set: update });
      summary.allocations++;
    } else if (type === 'AcademicEscalation') {
      await AcademicEscalation.updateOne({ _id: doc._id }, {
        $set: { ...update, ...(next ? { reviewingAuthority: next.identifier } : {}) }
      });
      summary.escalations++;
    }
    summary.records.push({ type, id: String(doc._id), handoverKey: handover.handoverKey, to: next?.identifier || '' });
  }

  // Scope-level handover record even when no individual pending rows exist.
  await recordHandover({
    acting, next, trigger, reason: `Acting ${acting.role} ${trigger.toLowerCase()}`, by
  });

  if (next) {
    await notifyAuthorityOnce({
      recipient: next.identifier,
      audience: next.role,
      title: `Pending ${acting.role} work handed over`,
      message: `${summary.timetableChanges + summary.timetableDrafts + summary.allocations + summary.escalations} pending academic item(s) from ${acting.identifier} are awaiting your review.`,
      category: 'request',
      link: next.role === 'hod' ? '/hod/timetable' : '/dean/timetable-oversight',
      recordId: String(acting.reference || acting._id),
      createdBy: by,
      collegeId: college,
      departmentId: acting.departmentId || acting.schoolId || ''
    });
  }
  return summary;
}

/** Close linked role assignments and hand over pending work on revoke/expiry. */
export async function terminateActingAuthority(acting, { trigger = 'Revocation', by = 'system', req = null } = {}) {
  const college = resolveCollegeId(acting.collegeId);
  await RoleAssignment.updateMany(
    {
      collegeId: college, appointmentRef: acting.reference,
      identifier: acting.identifier, role: acting.role, status: 'Active'
    },
    { $set: { status: trigger === 'Expiry' ? 'Expired' : 'Revoked', endDate: new Date() } }
  );
  const handover = await handoverPendingWork(acting, { trigger, by });
  if (req) {
    await recordAuthority(req, {
      action: trigger === 'Expiry' ? 'acting-expired' : 'acting-revoked',
      entityType: 'ActingAssignment',
      entityId: String(acting.reference || acting._id),
      fromStatus: acting.status,
      toStatus: trigger === 'Expiry' ? 'Expired' : 'Revoked',
      comment: `Pending work preserved; handed to ${handover.handedTo || 'none'}`,
      departmentId: acting.departmentId || acting.schoolId || ''
    });
  }
  return handover;
}

/**
 * Called on protected reads/writes to expire assignments whose `until` passed
 * and immediately route pending work to the next eligible authority.
 */
export async function expireActingAssignments({ collegeId = null, req = null } = {}) {
  const now = new Date();
  const query = { status: { $in: ['Active', 'Accepted'] }, until: { $lte: now } };
  if (collegeId) query.collegeId = resolveCollegeId(collegeId);
  const stale = await ActingAssignment.find(query).lean();
  const expired = [];
  for (const doc of stale) {
    const claimed = await ActingAssignment.updateOne({ _id: doc._id, status: { $in: ['Active', 'Accepted'] } }, {
      $set: { status: 'Expired', handoverCompletedAt: new Date() }
    });
    // Concurrent requests (and the realtime sweep) can find the same stale
    // appointment; only the call that actually flipped it hands work over and
    // notifies, so handover and the "expired" notice happen exactly once.
    if (!claimed.modifiedCount) continue;
    const handover = await terminateActingAuthority(doc, { trigger: 'Expiry', by: 'system', req });
    await notifyActingEvent(doc, 'expired', { note: 'Pending work has been routed to the next eligible authority.' });
    expired.push({ reference: doc.reference, handover });
  }
  return expired;
}

/** Route a self-created request to an eligible alternative reviewer. */
export async function routeToAlternativeReviewer({ req, change, slot, reason }) {
  const college = resolveCollegeId(req.collegeId || req.user?.collegeId);
  const departmentId = change.courseId || slot?.courseId || req.authority?.departmentId || req.user.departmentId;
  const schoolId = req.authority?.schoolId || req.user.schoolId || '';
  // Prefer another Hod in the department, then an alternative Acting HOD,
  // then the Dean (escalation path). Never the requester or linked account.
  const hods = await Hod.find({ departmentId, collegeId: college }).select('hodId name -_id').lean();
  let alternative = hods.find((h) => !isLinkedIdentity(req, h.hodId, h._id)) || null;
  if (!alternative) {
    const acting = await ActingAssignment.findOne({
      collegeId: college, role: 'hod', departmentId, status: 'Active',
      acceptedAt: { $ne: null }, suspended: { $ne: true },
      from: { $lte: new Date() }, until: { $gt: new Date() }
    }).lean();
    if (acting && !isLinkedIdentity(req, acting.identifier, acting.employeeAccountId)) {
      alternative = { hodId: acting.identifier, name: acting.name };
    }
  }
  if (!alternative) {
    const deans = await Dean.find({ schoolId, collegeId: college }).select('deanId name -_id').lean();
    const dean = deans.find((d) => !isLinkedIdentity(req, d.deanId, d._id));
    if (dean) alternative = { hodId: dean.deanId, name: dean.name, role: 'dean' };
  }
  if (!alternative) return null;

  const reviewerIdentifier = alternative.hodId;
  const validChangeId = change?._id && /^[a-f0-9]{24}$/i.test(String(change._id)) ? String(change._id) : '';
  if (validChangeId) {
    await TimetableChange.updateOne({ _id: validChangeId }, {
      $set: { routedTo: reviewerIdentifier },
      $push: {
        routingHistory: {
          from: req.user.identifier, to: reviewerIdentifier,
          reason: reason || 'Self-approval prevented; routed to alternative reviewer',
          at: new Date()
        }
      }
    });
  }
  await notifyAuthorityOnce({
    recipient: reviewerIdentifier,
    audience: alternative.role || 'hod',
    title: 'Self-approval restricted: review required',
    message: `Request ${validChangeId || (change?.courseId || 'academic work')} was created by ${req.user.identifier} and routed to you for independent review.`,
    category: 'request',
    link: validChangeId ? `/hod/timetable?change=${encodeURIComponent(validChangeId)}` : '/hod/allocations',
    recordId: validChangeId || String(change?.courseId || 'allocation'),
    createdBy: req.user.identifier,
    collegeId: college,
    departmentId
  });
  return alternative;
}

function isLinkedIdentity(req, identifier, employeeId) {
  const ids = [String(req.user?.identifier || ''), String(req.authority?.identifier || ''),
    String(req.authority?.employeeId || ''), String(req.user?.id || '')];
  if (identifier && ids.includes(String(identifier))) return true;
  if (employeeId && [String(req.authority?.employeeId || ''), String(req.user?.id || '')]
    .filter(Boolean).includes(String(employeeId))) return true;
  return false;
}

export { reference };

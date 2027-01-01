import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Student from '../models/Student.js';
import Course from '../models/Course.js';
import Semester from '../models/Semester.js';
import Batch from '../models/Batch.js';
import ProgrammeApproval from '../models/ProgrammeApproval.js';
import ImportBatch from '../models/ImportBatch.js';
import PromotionDecision from '../models/PromotionDecision.js';
import Attendance from '../models/Attendance.js';
import ResultPublication from '../models/ResultPublication.js';
import FeePayment from '../models/FeePayment.js';
import AdmitCard from '../models/AdmitCard.js';
import CertificateRequest from '../models/CertificateRequest.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import {
  requestCollegeFilter, collegeQuery, collegeIdQuery, collegeOwns, academicCollegeFor, sameCollege
} from '../middleware/collegeScope.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { sendError } from '../utils/crud.js';

const text = (value) => String(value ?? '').trim();
const ROLL_OK = /^[A-Za-z0-9][A-Za-z0-9._\/-]{2,30}$/;

async function validateRows(rows) {
  if (!Array.isArray(rows)) return null;
  const [courses, semesters, batches, approvals, existing] = await Promise.all([
    Course.find().select('courseId -_id').lean(),
    Semester.find().select('semesterId courseId -_id').lean(),
    Batch.find().select('batchId -_id').lean(),
    ProgrammeApproval.find().select('code').lean(),
    Student.find().select('rollno -_id').lean()
  ]);
  const courseIds = new Set(courses.map((c) => c.courseId));
  const semesterMap = Object.fromEntries(semesters.map((s) => [s.semesterId, s]));
  const batchIds = new Set(batches.map((b) => b.batchId));
  const approvalIds = new Set(approvals.map((a) => String(a._id)));
  const existingRolls = new Set(existing.map((s) => s.rollno));
  const seen = new Set();

  return rows.map((raw, index) => {
    const row = Number(raw.row) || index + 1;
    const rollno = text(raw.rollno);
    const reasons = [];
    if (!rollno) reasons.push('Missing roll number');
    else if (!ROLL_OK.test(rollno)) reasons.push('Invalid roll number format');
    else if (existingRolls.has(rollno)) reasons.push('Already imported');
    else if (seen.has(rollno)) reasons.push('Duplicate roll number in this file');
    if (!text(raw.name)) reasons.push('Missing name');
    const courseId = text(raw.courseId);
    if (courseId && !courseIds.has(courseId)) reasons.push('Unknown programme/department');
    const semesterId = text(raw.semesterId);
    if (!semesterId) reasons.push('Missing semester');
    else if (!semesterMap[semesterId]) reasons.push('Unknown semester');
    else if (courseId && semesterMap[semesterId].courseId && semesterMap[semesterId].courseId !== courseId) {
      reasons.push('Semester belongs to another programme');
    }
    const batchId = text(raw.batchId);
    if (batchId && !batchIds.has(batchId)) reasons.push('Unknown batch');
    const programmeApprovalId = text(raw.programmeApprovalId);
    if (programmeApprovalId && !approvalIds.has(programmeApprovalId)) reasons.push('Unknown approved programme version');
    const labGroup = text(raw.labGroup);
    if (labGroup && !/^[A-Za-z0-9]{1,3}$/.test(labGroup)) reasons.push('Invalid lab group');
    const section = text(raw.section);
    if (section && !/^[A-Za-z0-9]{1,3}$/.test(section)) reasons.push('Invalid section');

    if (rollno) seen.add(rollno);
    const duplicate = reasons.some((r) => /already imported|duplicate/i.test(r));
    return {
      row, rollno, name: text(raw.name), courseId, semesterId,
      batchId, programmeApprovalId, section, labGroup,
      status: reasons.length ? (duplicate ? 'duplicate' : 'invalid') : 'valid',
      reason: reasons.join('; '),
      values: raw
    };
  });
}

/** GET-free preview: POST /api/admin/enrolments/preview — no DB writes. */
// An admin works only on the students, semesters and promotion decisions of
// their own college. Records without a collegeId are legacy MAIN rows.
const ownStudents = (req) => ({ collegeId: collegeQuery(req) });
async function ownSemester(req, semesterId) {
  if (!semesterId) return false;
  const college = await academicCollegeFor('semester', semesterId);
  return college !== null && sameCollege(req, college);
}

export async function previewImport(req, res) {
  try {
    const checked = await validateRows(req.body.rows);
    if (!checked) return res.status(400).json({ message: 'rows array is required' });
    const counts = {
      total: checked.length,
      valid: checked.filter((r) => r.status === 'valid').length,
      duplicate: checked.filter((r) => r.status === 'duplicate').length,
      invalid: checked.filter((r) => r.status === 'invalid').length
    };
    res.json({ counts, rows: checked });
  } catch (error) {
    sendError(res, error, 'Could not preview admission list');
  }
}

/** POST /api/admin/enrolments/import — only valid rows; retry-safe by rollno. */
export async function importEnrolments(req, res) {
  try {
    const checked = await validateRows(req.body.rows);
    if (!checked) return res.status(400).json({ message: 'rows array is required' });
    const valid = checked.filter((r) => r.status === 'valid');
    const rejected = checked.filter((r) => r.status !== 'valid');
    const password = await bcrypt.hash(text(req.body.defaultPassword) || 'student123', 10);
    let created = 0;

    for (const row of valid) {
      // Re-check at write time so a parallel retry cannot double-import.
      if (await Student.exists({ rollno: row.rollno })) continue;
      const approval = row.programmeApprovalId
        ? await ProgrammeApproval.findById(row.programmeApprovalId).select('syllabusVersion -_id').lean()
        : null;
      await Student.create({
        rollno: row.rollno,
        name: row.name,
        password,
        courseId: row.courseId,
        semesterId: row.semesterId,
        section: row.section,
        labGroup: row.labGroup,
        batchId: row.batchId,
        programmeApprovalId: row.programmeApprovalId,
        syllabusVersion: approval?.syllabusVersion || text(row.values.syllabusVersion),
        collegeId: collegeOf(req),
        academicYear: text(row.values.academicYear),
        enrolledOn: row.values.enrolledOn ? new Date(row.values.enrolledOn) : new Date(),
        enrolmentStatus: text(row.values.enrolmentStatus) || 'Active',
        createdBy: req.user.identifier
      });
      created += 1;
    }

    if (rejected.length) {
      await ImportBatch.create({
        reference: reference('IMP'),
        collegeId: collegeOf(req),
        kind: 'students',
        fileName: text(req.body.fileName),
        totalRows: checked.length,
        acceptedRows: created,
        rejectedRows: rejected.map((r) => ({ row: r.row, values: JSON.stringify(r.values).slice(0, 500), reason: r.reason })),
        uploadedBy: req.user.identifier
      });
    }
    await recordAuthority(req, {
      action: 'import-enrolments', entityType: 'ImportBatch',
      entityId: text(req.body.fileName) || 'admission list',
      decisionBy: req.body.authority || req.user.identifier,
      toStatus: 'Imported',
      comment: `${created} enrolled, ${rejected.length} rejected`
    });
    res.status(201).json({
      created,
      rejected: rejected.length,
      rejectedDetails: rejected.map(({ row, rollno, status, reason }) => ({ row, rollno, status, reason })),
      message: 'Import complete. Retrying a corrected file will not duplicate existing students.'
    });
  } catch (error) {
    sendError(res, error, 'Could not import admission list');
  }
}

/** Roll-number verification before any action is taken. */
export async function verifyRollNumber(req, res) {
  try {
    const rollno = text(req.params.rollno);
    const formatOk = ROLL_OK.test(rollno);
    const student = await Student.findOne({ rollno, ...ownStudents(req) }).select('-password -__v').lean();
    res.json({
      rollno,
      formatOk,
      exists: Boolean(student),
      valid: formatOk && Boolean(student),
      reasons: [
        ...(formatOk ? [] : ['Invalid roll number format']),
        ...(student ? [] : ['No enrolment record for this roll number'])
      ],
      student: student || null
    });
  } catch (error) {
    sendError(res, error, 'Could not verify roll number');
  }
}

export async function listEnrolments(req, res) {
  try {
    const query = { ...ownStudents(req) };
    for (const key of ['courseId', 'semesterId', 'section', 'labGroup', 'batchId', 'enrolmentStatus']) {
      if (typeof req.query[key] === 'string' && req.query[key]) query[key] = req.query[key];
    }
    if (req.query.search) {
      const q = text(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [{ rollno: { $regex: q, $options: 'i' } }, { name: { $regex: q, $options: 'i' } }];
    }
    const rows = await Student.find(query).select('-password -__v').sort({ rollno: 1 }).limit(500).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not list enrolments');
  }
}

/** Section + lab-group + programme/batch placement with an audit entry. */
export async function setPlacement(req, res) {
  try {
    const rollno = text(req.params.rollno);
    const set = {};
    for (const key of ['section', 'labGroup', 'batchId', 'programmeApprovalId', 'semesterId']) {
      if (req.body[key] !== undefined) set[key] = text(req.body[key]);
    }
    if (!Object.keys(set).length) return res.status(400).json({ message: 'Nothing to update' });
    if (set.semesterId !== undefined && !await ownSemester(req, set.semesterId)) {
      return res.status(400).json({ message: 'Semester not found' });
    }
    const before = await Student.findOne({ rollno, ...ownStudents(req) }).select('semesterId section labGroup academicYear -_id').lean();
    if (!before) return res.status(404).json({ message: 'Student not found' });
    // X9: a change of semester, section or lab group keeps the earlier
    // placement in semesterHistory (attendance, results and fees of that
    // period are found through it), like a transfer or a promotion. The
    // update only applies to the placement that was read, so a concurrent
    // change can never drop a history entry.
    // Filling in a section or lab group that was blank is a first placement,
    // not a move, and leaves no history entry.
    const moved = ['semesterId', 'section', 'labGroup'].some((k) => set[k] !== undefined
      && String(set[k] || '') !== String(before[k] || '') && (k === 'semesterId' || String(before[k] || '') !== ''));
    const update = moved && before.semesterId
      ? {
        $set: set,
        $push: {
          semesterHistory: {
            semesterId: before.semesterId, section: before.section || '', labGroup: before.labGroup || '',
            academicYear: before.academicYear || '', until: new Date(), effectiveDate: new Date(),
            decidedBy: req.user.identifier
          }
        }
      }
      : { $set: set };
    const student = await Student.findOneAndUpdate(
      { rollno, ...ownStudents(req), semesterId: before.semesterId ?? null, section: before.section ?? null, labGroup: before.labGroup ?? null },
      update, { new: true, runValidators: true }
    ).select('-password -__v').lean();
    if (!student) return res.status(409).json({ message: 'The student was changed by someone else. Reload and try again.' });
    await recordAuthority(req, {
      action: 'enrolment-placement', entityType: 'Student', entityId: rollno,
      decisionBy: req.body.authority || req.user.identifier,
      toStatus: `section ${student.section || '-'} / lab ${student.labGroup || '-'}`,
      comment: req.body.note || ''
    });
    res.json(student);
  } catch (error) {
    sendError(res, error, 'Could not update placement');
  }
}

/** Approved transfer with an effective date; the account stays active. */
export async function transferEnrolment(req, res) {
  try {
    const rollno = text(req.params.rollno);
    const effectiveDate = new Date(req.body.effectiveDate);
    if (Number.isNaN(effectiveDate.getTime())) return res.status(400).json({ message: 'A valid effectiveDate is required' });
    if (text(req.body.authorityRef).length < 4) return res.status(400).json({ message: 'Approved transfer needs an authority reference' });
    const before = await Student.findOne({ rollno, ...ownStudents(req) }).select('semesterId section labGroup batchId academicYear -_id').lean();
    if (!before) return res.status(404).json({ message: 'Student not found' });
    const set = { semesterId: text(req.body.semesterId) || before.semesterId };
    if (set.semesterId !== before.semesterId && !await ownSemester(req, set.semesterId)) {
      return res.status(400).json({ message: 'Semester not found' });
    }
    for (const key of ['section', 'labGroup', 'batchId', 'programmeApprovalId', 'academicYear']) {
      if (req.body[key] !== undefined) set[key] = text(req.body[key]);
    }
    const student = await Student.findOneAndUpdate(
      { rollno, ...ownStudents(req) },
      {
        $set: set,
        $push: {
          semesterHistory: {
            semesterId: before.semesterId, section: before.section || '', labGroup: before.labGroup || '',
            academicYear: before.academicYear || '', until: effectiveDate,
            effectiveDate, decisionRef: text(req.body.authorityRef), decidedBy: text(req.body.decidedBy) || req.user.identifier
          }
        }
      },
      { new: true, runValidators: true }
    ).select('-password -__v').lean();
    await recordAuthority(req, {
      action: 'enrolment-transfer', entityType: 'Student', entityId: rollno,
      decisionBy: req.body.decidedBy || req.body.authority || req.user.identifier,
      fromStatus: before.semesterId, toStatus: student.semesterId,
      comment: `Effective ${effectiveDate.toISOString().slice(0, 10)} · ${req.body.authorityRef}`
    });
    res.json({ message: 'Transfer applied from the effective date', student });
  } catch (error) {
    sendError(res, error, 'Could not apply transfer');
  }
}

/** Designated authority records the promotion decision; admin applies it. */
export async function promotionDecision(req, res) {
  try {
    const { fromSemesterId, toSemesterId, effectiveDate, decision = 'Approved' } = req.body;
    if (!fromSemesterId || !toSemesterId || !effectiveDate) {
      return res.status(400).json({ message: 'fromSemesterId, toSemesterId and effectiveDate are required' });
    }
    if (fromSemesterId === toSemesterId) {
      return res.status(400).json({ message: 'Source and target semesters must differ' });
    }
    if (!['Approved', 'Rejected'].includes(decision)) return res.status(400).json({ message: 'Invalid decision' });
    if (decision === 'Approved' && text(req.body.authorityRef).length < 4) {
      return res.status(400).json({ message: 'Approved promotion needs an authority/reference number' });
    }
    const date = new Date(effectiveDate);
    if (Number.isNaN(date.getTime())) return res.status(400).json({ message: 'Invalid effectiveDate' });
    const [from, to] = await Promise.all([
      Semester.findOne({ semesterId: fromSemesterId }).lean(),
      Semester.findOne({ semesterId: toSemesterId }).lean()
    ]);
    if (!from || !to || !await ownSemester(req, fromSemesterId) || !await ownSemester(req, toSemesterId)) {
      return res.status(404).json({ message: 'Semester not found' });
    }
    if (from.courseId && to.courseId && from.courseId !== to.courseId) {
      return res.status(400).json({ message: 'Target semester belongs to another programme' });
    }
    const doc = await PromotionDecision.create({
      reference: reference('PROM'),
      collegeId: collegeOf(req), fromSemesterId, toSemesterId,
      batchId: text(req.body.batchId), section: text(req.body.section),
      effectiveDate: date, decision,
      authorityRef: text(req.body.authorityRef),
      decidedBy: text(req.body.decidedBy) || req.user.identifier,
      note: text(req.body.note),
      status: decision === 'Approved' ? 'Pending' : 'Rejected',
      createdBy: req.user.identifier
    });
    await recordAuthority(req, {
      action: 'promotion-decision', entityType: 'PromotionDecision', entityId: doc.reference,
      decisionBy: doc.decidedBy, toStatus: decision,
      comment: `${fromSemesterId} → ${toSemesterId} effective ${date.toISOString().slice(0, 10)} · ${doc.authorityRef}`
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not record promotion decision');
  }
}

export async function listPromotionDecisions(req, res) {
  try {
    const query = { collegeId: collegeQuery(req) };
    if (typeof req.query.status === 'string' && req.query.status) query.status = req.query.status;
    res.json(await PromotionDecision.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not list promotion decisions');
  }
}

/** Admin applies an approved decision; idempotent per decision reference. */
export async function applyPromotion(req, res) {
  try {
    const id = req.body.decisionId || req.params.id;
    const decision = mongoose.isValidObjectId(id) ? await PromotionDecision.findById(id) : null;
    if (!decision || !collegeOwns(req.collegeId ?? req.user?.collegeId, decision.collegeId)) {
      return res.status(404).json({ message: 'Promotion decision not found' });
    }
    if (decision.decision !== 'Approved') return res.status(409).json({ message: 'Only approved decisions can be applied' });
    if (decision.status === 'Applied') {
      return res.json({ message: 'Already applied', appliedCount: decision.appliedCount, decision });
    }
    if (decision.fromSemesterId === decision.toSemesterId) {
      return res.status(409).json({ message: 'Source and target semesters must differ' });
    }
    // Only the deciding college's students are promoted.
    const query = { semesterId: decision.fromSemesterId, collegeId: collegeIdQuery(decision.collegeId) };
    if (decision.section) query.section = decision.section;
    if (decision.batchId) query.batchId = decision.batchId;
    const students = await Student.find(query).lean();
    let appliedCount = 0;
    for (const student of students) {
      if (student.semesterHistory?.some((h) => h.decisionRef === decision.reference)) continue;
      await Student.updateOne(
        { _id: student._id },
        {
          $set: { semesterId: decision.toSemesterId },
          $push: {
            semesterHistory: {
              semesterId: student.semesterId, section: student.section || '', labGroup: student.labGroup || '',
              academicYear: student.academicYear || '', until: decision.effectiveDate,
              effectiveDate: decision.effectiveDate, decisionRef: decision.reference, decidedBy: decision.decidedBy
            }
          }
        }
      );
      appliedCount += 1;
    }
    decision.status = 'Applied';
    decision.appliedCount = appliedCount;
    decision.appliedBy = req.user.identifier;
    decision.appliedAt = new Date();
    await decision.save();
    await recordAuthority(req, {
      action: 'apply-promotion', entityType: 'PromotionDecision', entityId: decision.reference,
      decisionBy: decision.decidedBy, fromStatus: decision.fromSemesterId, toStatus: decision.toSemesterId,
      comment: `Applied by admin from ${decision.effectiveDate.toISOString().slice(0, 10)} to ${appliedCount} student(s)`
    });
    res.json({ message: `Promotion applied to ${appliedCount} student(s)`, appliedCount, decision });
  } catch (error) {
    sendError(res, error, 'Could not apply promotion');
  }
}

/** Official profile correction: current/proposed value, reason, evidence. */
// Profile corrections of this college's students and staff only (HA3).
const correctionScope = (req) => requestCollegeFilter(req, 'identifier', ['student', 'faculty', 'hod', 'dean', 'admin']);

export async function profileCorrections(req, res) {
  try {
    const query = await correctionScope(req);
    if (req.query.status) query.status = req.query.status;
    const rows = await ProfileChangeRequest.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows.map((row) => ({
      ...row,
      currentValue: row.currentValue,
      proposedValue: row.requestedValue,
      documents: row.documents || [],
      verified: Boolean(row.verifiedAt)
    })));
  } catch (error) {
    sendError(res, error, 'Could not load profile corrections');
  }
}

/** Verification step before the authorised decision (existing review endpoint). */
export async function verifyProfileCorrection(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Correction request not found' });
    const doc = await ProfileChangeRequest.findOne({ _id: req.params.id, ...await correctionScope(req) });
    if (!doc) return res.status(404).json({ message: 'Correction request not found' });
    if (doc.status !== 'pending') return res.status(409).json({ message: 'This request is already decided' });
    doc.verifiedBy = req.user.identifier;
    doc.verifiedAt = new Date();
    doc.verificationNote = text(req.body.note);
    await doc.save();
    await recordAuthority(req, {
      action: 'profile-correction-verified', entityType: 'ProfileChangeRequest',
      entityId: doc.reference || String(doc._id),
      decisionBy: req.body.authority || req.user.identifier,
      toStatus: 'Verified',
      comment: doc.verificationNote
    });
    res.json({ ...doc.toObject(), verified: true });
  } catch (error) {
    sendError(res, error, 'Could not verify correction');
  }
}

/** Old semester attendance/results/documents remain reachable after promotion. */
export async function recordHistory(req, res) {
  try {
    const rollno = text(req.params.rollno);
    const student = await Student.findOne({ rollno, ...ownStudents(req) }).select('rollno name semesterId section labGroup semesterHistory -_id').lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const oldSemesters = [...new Set([
      ...(student.semesterHistory || []).map((h) => h.semesterId),
      student.semesterId
    ])];
    const [attendance, results, receipts, admitCards, certificates] = await Promise.all([
      Attendance.countDocuments({ rollno }),
      ResultPublication.countDocuments({ 'rows.rollno': rollno }),
      FeePayment.countDocuments({ rollno, status: 'Success' }),
      AdmitCard.countDocuments({ rollno }),
      CertificateRequest.countDocuments({ rollno })
    ]);
    res.json({
      student,
      semesterHistory: student.semesterHistory || [],
      accessibleSemesters: oldSemesters,
      historicalRecords: { attendance, results, receipts, admitCards, certificates },
      notes: 'Old attendance, results, receipts and documents stay linked to the roll number and original semester.'
    });
  } catch (error) {
    sendError(res, error, 'Could not load enrolment history');
  }
}

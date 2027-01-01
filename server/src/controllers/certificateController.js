import mongoose from 'mongoose';
import CertificateRequest from '../models/CertificateRequest.js';
import Student from '../models/Student.js';
import Course from '../models/Course.js';
import BookIssue from '../models/BookIssue.js';
import { sendError } from '../utils/crud.js';
import { duesAcrossSemesters } from '../utils/fees.js';
import { getSettings } from '../utils/settings.js';
import { collegeQuery } from '../middleware/collegeScope.js';
import { notifyDecision } from '../utils/notify.js';
import { collegeOf } from '../utils/authority.js';

const ENROLLED = ['Active', 'Provisional'];
// One-time certificates: once approved or issued they are not requested again.
const ONE_TIME = ['Transfer Certificate', 'Migration Certificate'];

// What the server checks for each type. "HOD approval" is the review step
// itself, and "No disciplinary action" has no record in this system to check
// against, so neither blocks a request here. Fee dues block only the
// certificates for leaving (TC, Migration): a Bonafide is often needed to get
// the loan that pays the fee.
const CHECKS = {
  Bonafide: ['enrolled'],
  'Transfer Certificate': ['noDues', 'noBooks'],
  'Migration Certificate': ['graduated', 'noDues'],
  'Character Certificate': ['enrolled']
};

/** Reasons this student cannot request `type` now; [] means eligible. */
export async function certificateBlockers(student, type) {
  // Own keys only: "constructor" or "toString" are not certificate types (B12).
  const checks = Object.hasOwn(CHECKS, type) ? CHECKS[type] : null;
  if (!checks) return ['Unknown certificate type'];
  const reasons = [];
  if (checks.includes('enrolled') && !ENROLLED.includes(student.enrolmentStatus || 'Active')) {
    reasons.push('Needs active enrolment');
  }
  if (checks.includes('graduated') && student.enrolmentStatus !== 'Graduated') {
    reasons.push('Available after you pass the final semester');
  }
  if (checks.includes('noDues')) {
    // Every semester's fee, not only the current one (B6).
    const dues = await duesAcrossSemesters(student);
    if (dues.balance > 0) {
      reasons.push(`Clear pending fee dues first (balance ${dues.balance}: ${dues.semesters.map((s) => `${s.semesterId} ${s.balance}`).join(', ')})`);
    }
  }
  if (checks.includes('noBooks') && await BookIssue.exists({ memberId: student.rollno, memberRole: 'student', status: 'Issued' })) {
    reasons.push('Return all library books first');
  }
  return reasons;
}

export async function createCertificateRequest(req, res) {
  try {
    const { type, purpose } = req.body;
    if (typeof type !== 'string' || !type) return res.status(400).json({ message: 'Certificate type is required' });
    if (!Object.hasOwn(CHECKS, type)) return res.status(400).json({ message: 'Unknown certificate type' });
    if (purpose !== undefined && typeof purpose !== 'string') return res.status(400).json({ message: 'Purpose must be text' });
    if (String(purpose || '').trim().length > 500) return res.status(400).json({ message: 'Keep the purpose under 500 characters' });
    const settings = await getSettings();
    if (settings.services?.certificates === false) return res.status(403).json({ message: 'Certificate service is not enabled' });
    const student = await Student.findOne({ rollno: req.user.identifier })
      .select('rollno name courseId semesterId semesterHistory enrolmentStatus collegeId -_id')
      .lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const open = await CertificateRequest.exists({ rollno: student.rollno, type, status: 'Pending' });
    if (open) return res.status(409).json({ message: `You already have a pending ${type} request`, code: 'DUPLICATE_REQUEST' });
    if (ONE_TIME.includes(type) && await CertificateRequest.exists({ rollno: student.rollno, type, status: { $in: ['Approved', 'Issued'] } })) {
      return res.status(409).json({ message: `${type} has already been issued to you`, code: 'ALREADY_ISSUED' });
    }
    const reasons = await certificateBlockers(student, type);
    if (reasons.length) return res.status(400).json({ message: reasons.join('. '), code: 'NOT_ELIGIBLE', reasons });
    const doc = await CertificateRequest.create({
      collegeId: student.collegeId || collegeOf(req),
      rollno: req.user.identifier,
      studentName: student?.name || req.user.name,
      courseId: student?.courseId || '',
      semesterId: student?.semesterId || '',
      type,
      purpose: String(purpose || '').trim()
    });
    res.status(201).json(doc);
  } catch (error) {
    if (error?.code === 11000 && String(error.message).includes('one_pending_certificate_per_type')) {
      return res.status(409).json({ message: 'You already have a pending request for this certificate', code: 'DUPLICATE_REQUEST' });
    }
    sendError(res, error, 'Could not submit certificate request');
  }
}

export async function listCertificateRequests(req, res) {
  try {
    const query = {};
    if (req.user.role === 'student') query.rollno = req.user.identifier;
    // Staff only ever see their own college's requests (N2).
    else query.collegeId = collegeQuery(req);
    if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    else if (req.user.role === 'dean') {
      const departments = await Course.find({ schoolId: req.user.schoolId }).select('courseId -_id').lean();
      query.courseId = { $in: departments.map((d) => d.courseId) };
    }
    if (req.query.status) query.status = req.query.status;
    res.json(await CertificateRequest.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch certificate requests');
  }
}

export async function reviewCertificateRequest(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Rejected', 'Issued'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const doc = await CertificateRequest.findOne({ _id: req.params.id, collegeId: collegeQuery(req) }).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    if (req.user.role === 'hod' && doc.courseId !== req.user.departmentId) {
      return res.status(404).json({ message: 'Request not found' });
    }
    if (doc.status === 'Withdrawn') return res.status(409).json({ message: 'The student withdrew this request', code: 'WITHDRAWN' });
    if (req.user.role === 'dean') {
      const course = await Course.findOne({ courseId: doc.courseId, schoolId: req.user.schoolId })
        .select('courseId -_id').lean();
      if (!course) return res.status(404).json({ message: 'Request not found' });
    }
    // A decision is final (MA12): Pending can be approved, rejected or issued;
    // Approved can only move on to Issued; Rejected and Issued are closed.
    // The current status is part of the update, so two reviewers cannot both win.
    const FROM = { Approved: ['Pending'], Rejected: ['Pending'], Issued: ['Pending', 'Approved'] };
    if (!FROM[status].includes(doc.status)) {
      return res.status(409).json({ message: `This request is already ${doc.status.toLowerCase()}`, code: 'ALREADY_DECIDED' });
    }
    const data = { status, remark: remark || '', reviewedBy: req.user.identifier, reviewedAt: new Date() };
    if (status === 'Issued') data.issuedAt = new Date();
    const updated = await CertificateRequest.findOneAndUpdate({ _id: doc._id, collegeId: collegeQuery(req), status: doc.status }, data, {
      new: true,
      runValidators: true
    }).lean();
    if (!updated) return res.status(409).json({ message: 'This request was decided meanwhile', code: 'ALREADY_DECIDED' });
    await notifyDecision({
      recipient: updated.rollno,
      title: `${updated.type} certificate ${status.toLowerCase()}`,
      message: status === 'Issued'
        ? `Your ${updated.type} certificate has been issued.${updated.remark ? ` ${updated.remark}` : ''}`
        : `Your ${updated.type} certificate request was ${status.toLowerCase()}${updated.remark ? `: ${updated.remark}` : '.'}`,
      reference: `CR-${updated._id}`, recordId: String(updated._id),
      createdBy: req.user.identifier, collegeId: updated.collegeId || req.collegeId
    });
    res.json(updated);
  } catch (error) {
    sendError(res, error, 'Could not review certificate request');
  }
}

const esc = (value) => String(value || '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
}[c]));

export async function printCertificate(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).send('Request not found');
    const doc = await CertificateRequest.findOne({ _id: req.params.id, collegeId: collegeQuery(req) }).lean();
    if (!doc) return res.status(404).send('Request not found');
    if (req.user.role === 'student' && doc.rollno !== req.user.identifier) {
      return res.status(403).send('Not your certificate');
    }
    if (req.user.role === 'hod' && doc.courseId !== req.user.departmentId) {
      return res.status(404).send('Request not found');
    }
    if (req.user.role === 'dean' && !await Course.exists({
      courseId: doc.courseId, schoolId: req.user.schoolId
    })) {
      return res.status(404).send('Request not found');
    }
    if (!['Approved', 'Issued'].includes(doc.status)) {
      return res.status(400).send('Certificate is not approved yet');
    }
    const body = {
      Bonafide: `${doc.studentName} is a bonafide student of this department, enrolled in ${doc.courseId}, semester ${doc.semesterId}, during the academic session.`,
      'Transfer Certificate': `${doc.studentName} is hereby transferred from this department after completing the prescribed course of study.`,
      'Migration Certificate': `${doc.studentName} is eligible for a migration certificate to continue studies at another university.`,
      'Character Certificate': `${doc.studentName} has maintained good conduct and character during the period of study in this department.`
    }[doc.type] || '';
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.type)}</title>
<style>body{font-family:Georgia,serif;margin:60px;color:#222}.wrap{border:8px double #333;padding:50px;text-align:center}h1{letter-spacing:3px}h2{margin-top:0}p{font-size:17px;line-height:1.9;text-align:justify}.sig{margin-top:70px;display:flex;justify-content:space-between;font-size:15px}</style>
</head><body><div class="wrap"><h2>DEPARTMENT OF MANAGEMENT</h2><h1>${esc(doc.type.toUpperCase())}</h1><p>This is to certify that</p><h3>${esc(doc.studentName)}</h3><p>Roll number ${esc(doc.rollno)}</p><p>${esc(body)}</p><p>Issued on ${doc.issuedAt ? new Date(doc.issuedAt).toLocaleDateString() : new Date().toLocaleDateString()}</p><div class="sig"><span>Student signature</span><span>Head of Department</span></div></div></body></html>`);
  } catch (error) {
    sendError(res, error, 'Could not generate certificate');
  }
}

// POST /api/certificates/:id/withdraw: the student takes back a pending request.
export async function withdrawCertificateRequest(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const mine = { _id: req.params.id, rollno: req.user.identifier };
    const doc = await CertificateRequest.findOneAndUpdate(
      { ...mine, status: 'Pending' },
      { $set: { status: 'Withdrawn', withdrawnAt: new Date() } },
      { new: true }
    ).lean();
    if (doc) return res.json(doc);
    if (await CertificateRequest.exists(mine)) return res.status(409).json({ message: 'Only a pending request can be withdrawn', code: 'NOT_PENDING' });
    res.status(404).json({ message: 'Request not found' });
  } catch (error) {
    sendError(res, error, 'Could not withdraw request');
  }
}

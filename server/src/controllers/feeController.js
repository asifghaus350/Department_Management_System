import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { collegeQuery, requestCollegeFilter } from '../middleware/collegeScope.js';
import FeeStructure, { FEE_CATEGORIES } from '../models/FeeStructure.js';
import FeePayment, { PAYMENT_MODES } from '../models/FeePayment.js';
import FeeAdjustment, { ADJUSTMENT_TYPES } from '../models/FeeAdjustment.js';
import FeeComplaint, { COMPLAINT_TYPES } from '../models/FeeComplaint.js';
import Student from '../models/Student.js';
import Semester from '../models/Semester.js';
import Notification from '../models/Notification.js';
import {
  computeFee, feeStatusFor, newAttemptRef, newReceiptNo, structureAsOf, structureForStudent, STRUCTURE_TERMS
} from '../utils/fees.js';
import {
  createOrder, fetchOrderPayments, fetchPayment, onlineEnabled, razorpayKeys,
  validCheckoutSignature, validWebhookSignature
} from '../utils/razorpay.js';
import { getSettings } from '../utils/settings.js';
import { loadStudent, studentSemesters } from './studentPortalController.js';
import { sendError } from '../utils/crud.js';
import { emitSync } from '../realtime/index.js';
import { parseStrictDate } from '../utils/validate.js';
import { notifyStudents } from '../utils/notify.js';
import { academicToday } from '../utils/academicTime.js';

const ATTEMPT_TIMEOUT_MS = 30 * 60 * 1000;
const OFFLINE_MODES = PAYMENT_MODES.filter((m) => m !== 'Online');
const isId = (id) => mongoose.isValidObjectId(id);
const collegeStudentQuery = (req, rollno) => ({
  rollno,
  collegeId: collegeQuery(req)
});

async function notify(rollno, title, message, createdBy, category = 'general', link = '', recordId = '', collegeId = 'MAIN') {
  // A notification failure must never undo a successful money movement.
  try {
    await Notification.create({ title, message, audience: 'student', recipient: rollno, createdBy, category, link, recordId, collegeId: collegeId || 'MAIN' });
  } catch (error) {
    console.error('Fee notification could not be saved:', error.message);
  }
}

// How a payment row is shown to the student.
export function paymentState(p, now = Date.now()) {
  if (p.status === 'Success') return 'Paid';
  if (p.status === 'Failed') return 'Failed';
  if (p.status === 'Pending') return 'Verification pending';
  return now - new Date(p.createdAt).getTime() > ATTEMPT_TIMEOUT_MS ? 'Not completed' : 'In progress';
}

function cleanStructure(body) {
  const heads = (Array.isArray(body.heads) ? body.heads : [])
    .map((h) => ({
      name: String(h.name || '').trim(),
      category: FEE_CATEGORIES.includes(h.category) ? h.category : 'Other',
      amount: Number(h.amount) || 0
    }))
    .filter((h) => h.name);
  const installments = (Array.isArray(body.installments) ? body.installments : [])
    .map((i, n) => ({ label: String(i.label || `Instalment ${n + 1}`).trim(), amount: Number(i.amount) || 0, dueDate: i.dueDate }))
    .filter((i) => i.amount > 0 && i.dueDate);
  return {
    courseId: body.courseId,
    semesterId: body.semesterId,
    session: body.session || '',
    heads,
    installments,
    allowPartial: body.allowPartial !== false,
    dueDate: body.dueDate,
    lateFinePerDay: Number(body.lateFinePerDay) || 0,
    maxLateFine: Number(body.maxLateFine) || 0,
    notes: body.notes || ''
  };
}

/* ---------------- Fee structures (admin) ---------------- */

export async function listStructures(req, res) {
  try {
    const query = req.user.role === 'hod' ? { courseId: req.user.departmentId } : {};
    res.json(await FeeStructure.find(query).sort({ courseId: 1, semesterId: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch fee structures');
  }
}

export async function saveStructure(req, res) {
  try {
    const data = cleanStructure(req.body);
    if (!data.semesterId || !data.dueDate) {
      return res.status(400).json({ message: 'Semester and due date are required' });
    }
    if (!data.heads.length) return res.status(400).json({ message: 'Add at least one fee head' });
    if (data.installments.length) {
      const total = data.heads.reduce((n, h) => n + h.amount, 0);
      const planned = data.installments.reduce((n, i) => n + i.amount, 0);
      if (planned !== total) {
        return res.status(400).json({ message: `Instalments add up to ${planned} but the fee total is ${total}` });
      }
    }
    const semester = await Semester.findOne({ semesterId: data.semesterId }).lean();
    if (!semester) return res.status(404).json({ message: 'Semester not found' });
    data.courseId = semester.courseId || data.courseId;

    let doc;
    let previousTerms = null;
    if (req.params.id) {
      if (!isId(req.params.id)) return res.status(404).json({ message: 'Fee structure not found' });
      const previous = await FeeStructure.findById(req.params.id).lean();
      if (!previous) return res.status(404).json({ message: 'Fee structure not found' });
      previousTerms = previous;
      // X8: keep the version being replaced, so students who have already left
      // this semester keep the fee they were charged. Written in the same
      // update as the change; a concurrent edit must reload and retry.
      const terms = (row) => JSON.stringify(STRUCTURE_TERMS.map((k) => (row[k] instanceof Date ? row[k].toISOString() : row[k] ?? null)));
      const changed = terms(previous) !== terms({ ...data, dueDate: data.dueDate ? new Date(data.dueDate) : data.dueDate });
      const update = changed
        ? {
          $set: data,
          $push: {
            revisions: {
              ...Object.fromEntries(STRUCTURE_TERMS.map((k) => [k, previous[k]])),
              validUntil: new Date(), replacedBy: req.user.identifier
            }
          }
        }
        : { $set: data };
      doc = await FeeStructure.findOneAndUpdate(
        { _id: previous._id, updatedAt: previous.updatedAt }, update, { new: true, runValidators: true }
      ).lean();
      if (!doc) return res.status(409).json({ message: 'The fee structure was changed by someone else. Reload and try again.' });
    } else {
      doc = await FeeStructure.create(data);
    }
    // X12: the semester's students are told when their fee is set or the
    // amount or due date changes (not for wording-only edits).
    const total = (row) => (row?.heads || []).reduce((n, h) => n + (Number(h.amount) || 0), 0);
    const dueDay = (row) => (row?.dueDate ? new Date(row.dueDate).toISOString().slice(0, 10) : '');
    if (!previousTerms || total(previousTerms) !== total(doc) || dueDay(previousTerms) !== dueDay(doc)) {
      const students = await Student.find({ semesterId: doc.semesterId, collegeId: collegeQuery(req) }).select('rollno -_id').lean();
      await notifyStudents(students.map((s) => s.rollno), {
        title: previousTerms ? 'Fee updated' : 'Fee published',
        message: `Your semester fee is Rs ${total(doc).toLocaleString('en-IN')}, due by ${new Date(doc.dueDate).toLocaleDateString('en-IN')}.`,
        category: 'fee-verification', link: `/student/fees?semester=${encodeURIComponent(doc.semesterId)}`,
        recordId: String(doc._id), createdBy: req.user.identifier, collegeId: req.collegeId || req.user?.collegeId || 'MAIN'
      });
    }
    emitSync('fee.updated', {
      roles: ['student', 'admin', 'accounts'], departments: [doc.courseId || '']
    }, { resourceId: doc._id, version: Date.now() });
    res.status(req.params.id ? 200 : 201).json(doc);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'This semester already has a fee structure. Edit it instead.' });
    }
    sendError(res, error, 'Could not save fee structure');
  }
}

export async function removeStructure(req, res) {
  try {
    const doc = await FeeStructure.findByIdAndDelete(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Fee structure not found' });
    res.json({ message: 'Fee structure deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete fee structure');
  }
}

/* ---------------- Fee status (admin / hod) ---------------- */

// GET /api/fees/status?courseId=&semesterId=&status=
export async function feeStatusList(req, res) {
  try {
    const query = {};
    if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    else if (req.query.courseId) query.courseId = req.query.courseId;
    if (req.query.semesterId) query.semesterId = req.query.semesterId;
    const students = await Student.find(query).select('rollno name email phone courseId semesterId -_id').sort({ rollno: 1 }).lean();
    const status = await feeStatusFor(students);
    let rows = students.map((s) => ({ ...s, fee: status[s.rollno] }));
    if (req.query.status === 'due') rows = rows.filter((r) => r.fee.balance > 0);
    else if (req.query.status) rows = rows.filter((r) => r.fee.status === req.query.status);

    const summary = rows.reduce(
      (acc, r) => ({
        expected: acc.expected + r.fee.net + r.fee.fine,
        collected: acc.collected + r.fee.paid,
        outstanding: acc.outstanding + r.fee.balance,
        defaulters: acc.defaulters + (r.fee.balance > 0 && r.fee.configured ? 1 : 0)
      }),
      { expected: 0, collected: 0, outstanding: 0, defaulters: 0 }
    );
    res.json({ rows, summary });
  } catch (error) {
    sendError(res, error, 'Could not load fee status');
  }
}

/* ---------------- One student's account ---------------- */

async function buildAccount(rollno, collegeId, semesterId) {
  const student = await loadStudent(rollno, collegeId);
  if (!student) return null;
  const history = await studentSemesters(student);
  const [payments, adjustments, complaints, settings] = await Promise.all([
    FeePayment.find({ rollno }).sort({ createdAt: -1 }).lean(),
    FeeAdjustment.find({ rollno }).sort({ createdAt: -1 }).lean(),
    FeeComplaint.find({ rollno }).sort({ createdAt: -1 }).lean(),
    getSettings()
  ]);
  const semesters = [...history];
  [...payments, ...adjustments].map((p) => p.semesterId)
    .filter((id) => id && !semesters.some((s) => s.semesterId === id))
    .forEach((id) => semesters.push({ semesterId: id, name: id, current: false }));
  const selected = semesterId && semesters.some((s) => s.semesterId === semesterId) ? semesterId : student.semesterId;
  // A semester the student has left is shown as it was charged then (X8).
  const structure = structureForStudent(await FeeStructure.findOne({ semesterId: selected }).lean(), student);
  const ofSemester = (rows) => rows.filter((r) => r.semesterId === selected);
  const now = Date.now();

  // One list of everything that moved money for this semester.
  const transactions = [
    ...ofSemester(payments).map((p) => ({
      _id: p._id,
      entry: 'payment',
      kind: p.source === 'online' ? 'Online payment' : `Offline payment (${p.mode})`,
      state: paymentState(p, now),
      amount: p.amount,
      date: p.status === 'Success' ? p.paidAt : p.createdAt,
      attemptRef: p.attemptRef || '',
      reference: p.reference || '',
      receiptNo: p.status === 'Success' ? p.receiptNo : '',
      mode: p.mode,
      source: p.source || (p.razorpayOrderId ? 'online' : 'offline'),
      note: p.failureReason || p.note || '',
      verifiedBy: p.verifiedBy || '',
      // The Accounts decision is visible next to the transaction it concerns.
      complaint: (() => {
        const c = complaints.find((row) => String(row.paymentId) === String(p._id));
        return c ? { _id: c._id, reference: c.reference, status: c.status, response: c.response } : null;
      })()
    })),
    ...ofSemester(adjustments).map((a) => ({
      _id: a._id,
      entry: 'adjustment',
      kind: a.type,
      state: a.status === 'Cancelled' ? 'Cancelled' : a.type === 'Refund' ? 'Refund approved' : 'Approved',
      amount: a.amount,
      date: a.approvedAt || a.createdAt,
      reference: a.reference || '',
      note: a.reason
    }))
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  return {
    selectedSemesterId: selected,
    semesters,
    student: {
      rollno: student.rollno,
      name: student.name,
      email: student.email,
      courseId: student.courseId,
      courseName: student.courseName,
      semesterId: student.semesterId,
      semesterName: student.semesterName
    },
    structure,
    summary: computeFee(structure, ofSemester(payments), new Date(), ofSemester(adjustments)),
    transactions,
    // Older list kept for the admin account view.
    payments: payments.filter((p) => p.status === 'Success'),
    complaints,
    online: onlineEnabled(),
    paymentInfo: settings.feePaymentInfo || '',
    offlineModes: OFFLINE_MODES
  };
}

// GET /api/fees/student/:rollno (admin)
export async function studentFeeAccount(req, res) {
  try {
    const account = await buildAccount(req.params.rollno, req.collegeId, String(req.query.semesterId || ''));
    if (!account) return res.status(404).json({ message: 'Student not found' });
    res.json(account);
  } catch (error) {
    sendError(res, error, 'Could not load fee account');
  }
}

// GET /api/fees/me?semesterId=
export async function myFees(req, res) {
  try {
    const account = await buildAccount(req.user.identifier, req.collegeId, String(req.query.semesterId || ''));
    if (!account) return res.status(404).json({ message: 'Student not found' });
    res.json(account);
  } catch (error) {
    sendError(res, error, 'Could not load fees');
  }
}

/* ---------------- Accounts Office: offline payments, verification, adjustments ---------------- */

// POST /api/fees/payments (admin) — a payment received and verified at the counter / bank
export async function recordPayment(req, res) {
  try {
    const { rollno, mode, reference = '', paidAt, note = '', semesterId } = req.body;
    const amount = Number(req.body.amount);
    if (!rollno || !mode) {
      return res.status(400).json({ message: 'Roll number, amount and mode are required' });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: 'Amount must be more than 0' });
    }
    if (!OFFLINE_MODES.includes(mode)) return res.status(400).json({ message: 'Invalid payment mode' });
    const student = await Student.findOne(collegeStudentQuery(req, rollno)).lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const target = semesterId || student.semesterId;
    if (!target) return res.status(400).json({ message: 'Student has no semester set' });

    // Re-posting the same counter entry (double click / retry) must not create
    // a second Success row, receipt or balance change. A bank reference is
    // unique across students too, so it is checked without the roll number.
    const cleanRef = String(reference).trim();
    if (cleanRef) {
      const duplicate = await FeePayment.findOne({
        reference: cleanRef,
        status: { $in: ['Success', 'Pending'] },
        source: 'offline'
      }).lean();
      if (duplicate) {
        return res.status(409).json({ message: 'This payment reference is already recorded', payment: duplicate });
      }
    }

    const doc = await FeePayment.create({
      rollno,
      semesterId: target,
      reference: cleanRef,
      courseId: student.courseId,
      amount,
      mode,
      source: 'offline',
      attemptRef: newAttemptRef(),
      note,
      paidAt: paidAt ? new Date(paidAt) : new Date(),
      receiptNo: newReceiptNo(),
      status: 'Success',
      recordedBy: req.user.identifier,
      verifiedBy: req.user.identifier,
      verifiedAt: new Date()
    });
    await notify(rollno, 'Fee payment received', `Rs ${doc.amount} received by the Accounts Office. Receipt ${doc.receiptNo}.`, req.user.identifier, 'fee-verification', `/student/fees?receipt=${doc._id}`, String(doc._id), req.collegeId || req.user.collegeId);
    emitSync('payment.confirmed', { users: [rollno], roles: ['admin', 'accounts'] },
      { resourceId: doc._id, version: Date.now() });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not record payment');
  }
}

// DELETE /api/fees/payments/:id (admin) — undo a wrongly recorded counter payment
export async function removePayment(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Payment not found' });
    const existing = await FeePayment.findById(req.params.id).lean();
    if (!existing) return res.status(404).json({ message: 'Payment not found' });
    if (!await Student.exists(collegeStudentQuery(req, existing.rollno))) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    if (existing.source === 'online' || existing.razorpayOrderId) {
      return res.status(409).json({ message: 'Online payments cannot be deleted. Record a refund or adjustment instead.' });
    }
    await FeePayment.deleteOne({ _id: existing._id });
    res.json({ message: 'Payment removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove payment');
  }
}

// GET /api/fees/verification (admin) — payments waiting for the Accounts Office
export async function verificationQueue(req, res) {
  try {
    // collegeQuery also matches MAIN students saved with no collegeId (B9);
    // their claims were missing from the queue and could never be verified.
    const students = await Student.find({ collegeId: collegeQuery(req) }).select('rollno name -_id').lean();
    const rows = await FeePayment.find({
      status: 'Pending', rollno: { $in: students.map((s) => s.rollno) }
    }).sort({ createdAt: 1 }).lean();
    const names = Object.fromEntries(students.map((s) => [s.rollno, s.name]));
    res.json(rows.map((r) => ({ ...r, name: names[r.rollno] || r.rollno })));
  } catch (error) {
    sendError(res, error, 'Could not load verification queue');
  }
}

// PUT /api/fees/payments/:id/verify (admin) { decision: 'Approve' | 'Reject', note }
export async function verifyPayment(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Payment not found' });
    const { decision } = req.body;
    const note = String(req.body.note || '').trim();
    if (!['Approve', 'Reject'].includes(decision)) return res.status(400).json({ message: 'Invalid decision' });
    if (decision === 'Reject' && note.length < 3) return res.status(400).json({ message: 'Give a reason for rejecting' });
    const target = await FeePayment.findById(req.params.id).select('rollno -_id').lean();
    if (!target || !await Student.exists(collegeStudentQuery(req, target.rollno))) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    const update = decision === 'Approve'
      ? { status: 'Success', receiptNo: newReceiptNo(), verifiedBy: req.user.identifier, verifiedAt: new Date(), note, failureReason: '' }
      : { status: 'Failed', failureReason: note, verifiedBy: req.user.identifier, verifiedAt: new Date() };
    // Only a payment still pending can change; a second click changes nothing.
    const doc = await FeePayment.findOneAndUpdate(
      { _id: req.params.id, status: { $in: ['Pending', 'Initiated'] } },
      { $set: update },
      { new: true }
    ).lean();
    if (!doc) return res.status(409).json({ message: 'This payment is already decided' });
    await notify(doc.rollno, 'Fee payment update',
      decision === 'Approve'
        ? `Your payment of Rs ${doc.amount} (${doc.attemptRef || doc.reference}) is verified. Receipt ${doc.receiptNo}.`
        : `Your payment ${doc.attemptRef || doc.reference} could not be verified: ${note}`,
      req.user.identifier, 'general',
      decision === 'Approve' ? `/student/fees?receipt=${doc._id}` : '/student/fees', String(doc._id), req.collegeId || req.user.collegeId);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not verify payment');
  }
}

// POST /api/fees/adjustments (admin) { rollno, semesterId, type, amount, reason, reference }
export async function createAdjustment(req, res) {
  try {
    const { rollno, type, reference = '' } = req.body;
    const amount = Number(req.body.amount);
    const reason = String(req.body.reason || '').trim();
    if (!ADJUSTMENT_TYPES.includes(type)) return res.status(400).json({ message: 'Invalid adjustment type' });
    if (!(amount > 0)) return res.status(400).json({ message: 'Amount must be more than 0' });
    if (reason.length < 3) return res.status(400).json({ message: 'Give the reason / sanction details' });
    const student = await Student.findOne(collegeStudentQuery(req, rollno)).lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const semesterId = req.body.semesterId || student.semesterId;
    if (type === 'Refund') {
      const [paid, refunded] = await Promise.all([
        FeePayment.aggregate([{ $match: { rollno, semesterId, status: 'Success' } }, { $group: { _id: null, n: { $sum: '$amount' } } }]),
        FeeAdjustment.aggregate([{ $match: { rollno, semesterId, type: 'Refund', status: 'Approved' } }, { $group: { _id: null, n: { $sum: '$amount' } } }])
      ]);
      const refundable = (paid[0]?.n || 0) - (refunded[0]?.n || 0);
      if (amount > refundable) return res.status(400).json({ message: `Only Rs ${refundable} can be refunded for this semester` });
    }
    const doc = await FeeAdjustment.create({
      rollno, semesterId, type, amount, reason, reference, approvedBy: req.user.identifier
    });
    await notify(rollno, `Fee ${type.toLowerCase()} approved`, `Rs ${amount} ${type.toLowerCase()} for ${semesterId}: ${reason}`, req.user.identifier, 'general', `/student/fees?semester=${encodeURIComponent(semesterId)}`, String(doc._id), req.collegeId || req.user.collegeId);
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save adjustment');
  }
}

// PUT /api/fees/adjustments/:id/cancel (admin)
export async function cancelAdjustment(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Adjustment not found' });
    const current = await FeeAdjustment.findById(req.params.id).select('rollno -_id').lean();
    if (!current || !await Student.exists(collegeStudentQuery(req, current.rollno))) {
      return res.status(404).json({ message: 'Adjustment not found' });
    }
    const doc = await FeeAdjustment.findOneAndUpdate(
      { _id: req.params.id, status: 'Approved' }, { $set: { status: 'Cancelled' } }, { new: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Adjustment not found' });
    // X12: the student is told their balance changes.
    await notifyStudents([doc.rollno], {
      title: `${doc.type || 'Fee adjustment'} cancelled`,
      message: `The ${String(doc.type || 'fee adjustment').toLowerCase()} of Rs ${Number(doc.amount || 0).toLocaleString('en-IN')} on your fee account was cancelled. Your balance has been updated.`,
      category: 'fee-verification', link: `/student/fees?semester=${encodeURIComponent(doc.semesterId || '')}`,
      recordId: String(doc._id), createdBy: req.user.identifier, collegeId: req.collegeId || req.user?.collegeId || 'MAIN'
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not cancel adjustment');
  }
}

// POST /api/fees/remind (admin) — notify every student with a balance
export async function sendReminders(req, res) {
  try {
    const query = {};
    if (req.body.courseId) query.courseId = req.body.courseId;
    if (req.body.semesterId) query.semesterId = req.body.semesterId;
    // Includes MAIN students saved with no collegeId (B9).
    query.collegeId = collegeQuery(req);
    const students = await Student.find(query).select('rollno name courseId semesterId collegeId -_id').lean();
    const status = await feeStatusFor(students);
    const due = students.filter((s) => status[s.rollno].configured && status[s.rollno].balance > 0);
    if (due.length) {
      await Notification.insertMany(due.map((s) => {
        const fee = status[s.rollno];
        return {
          title: 'Fee payment reminder',
          message: `Rs ${fee.balance.toLocaleString('en-IN')} is pending for your semester fee`
            + ` (due ${new Date(fee.dueDate).toLocaleDateString('en-IN')}).`
            + (fee.fine ? ` Includes late fine Rs ${fee.fine}.` : ''),
          audience: 'student',
          recipient: s.rollno,
          link: '/student/fees',
          collegeId: s.collegeId || req.collegeId || req.user?.collegeId || 'MAIN',
          createdBy: req.user.identifier
        };
      }));
    }
    res.json({ message: `Reminder sent to ${due.length} student(s)`, count: due.length });
  } catch (error) {
    sendError(res, error, 'Could not send reminders');
  }
}

/* ---------------- Receipt ---------------- */

// GET /api/fees/receipt/:id — student (own) or admin; verified payments only
export async function receipt(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Receipt not found' });
    const payment = await FeePayment.findById(req.params.id).lean();
    if (!payment || payment.status !== 'Success') return res.status(404).json({ message: 'Receipt not found' });
    if (req.user.role === 'student' && payment.rollno !== req.user.identifier) {
      return res.status(404).json({ message: 'Receipt not found' });
    }
    const [student, structure, semester, settings] = await Promise.all([
      loadStudent(payment.rollno, req.collegeId),
      FeeStructure.findOne({ semesterId: payment.semesterId }).lean()
        .then((structure) => structureAsOf(structure, payment.paidAt || payment.createdAt)),
      Semester.findOne({ semesterId: payment.semesterId }).select('name -_id').lean(),
      getSettings()
    ]);
    if (!student) return res.status(404).json({ message: 'Receipt not found' });
    res.json({
      payment: {
        _id: payment._id,
        receiptNo: payment.receiptNo,
        rollno: payment.rollno,
        semesterId: payment.semesterId,
        semesterName: semester?.name || payment.semesterId,
        courseId: payment.courseId,
        amount: payment.amount,
        mode: payment.mode,
        reference: payment.reference,
        attemptRef: payment.attemptRef,
        paidAt: payment.paidAt,
        verifiedAt: payment.verifiedAt,
        note: payment.note
      },
      student: { name: student.name, rollno: student.rollno, courseName: student.courseName, enroll: student.enroll },
      structure,
      institutionName: settings.institutionName
    });
  } catch (error) {
    sendError(res, error, 'Could not load receipt');
  }
}

/* ---------------- Online payment ---------------- */

// Applies what the gateway says about a payment to one attempt. Idempotent:
// an attempt already marked Success is never changed and never gets a second receipt.
async function applyGatewayPayment(attemptId, payment) {
  const attempt = await FeePayment.findById(attemptId).lean();
  if (!attempt || attempt.status === 'Success') return attempt;
  const matches = payment.order_id === attempt.razorpayOrderId && Number(payment.amount) === attempt.amount * 100;

  if (payment.status === 'captured' && matches) {
    try {
      const done = await FeePayment.findOneAndUpdate(
        { _id: attempt._id, status: { $ne: 'Success' } },
        {
          $set: {
            status: 'Success',
            razorpayPaymentId: payment.id,
            reference: payment.id,
            receiptNo: newReceiptNo(),
            paidAt: payment.created_at ? new Date(payment.created_at * 1000) : new Date(),
            verifiedBy: 'gateway',
            verifiedAt: new Date(),
            failureReason: ''
          }
        },
        { new: true }
      ).lean();
      if (done) {
        const feeStudent = await Student.findOne({ rollno: done.rollno }).select('collegeId -_id').lean();
        await notify(done.rollno, 'Fee payment successful', `Rs ${done.amount} received. Receipt ${done.receiptNo}.`, 'online', 'general', `/student/fees?receipt=${done._id}`, String(done._id), feeStudent?.collegeId || 'MAIN');
        emitSync('payment.confirmed', { users: [done.rollno], roles: ['admin', 'accounts'] },
          { resourceId: done._id, version: Date.now() });
        return done;
      }
      return FeePayment.findById(attempt._id).lean();
    } catch (error) {
      if (error.code !== 11000) throw error;
      // The same gateway payment already confirmed another attempt.
      return FeePayment.findOneAndUpdate(
        { _id: attempt._id, status: { $ne: 'Success' } },
        { $set: { status: 'Pending', failureReason: 'Payment already linked to another attempt; Accounts Office will review' } },
        { new: true }
      ).lean();
    }
  }
  if (payment.status === 'failed') {
    // A payment already held for manual verification stays with the Accounts Office.
    const failed = await FeePayment.findOneAndUpdate(
      { _id: attempt._id, status: { $nin: ['Success', 'Pending'] } },
      { $set: { status: 'Failed', failureReason: payment.error_description || 'Payment failed at the gateway' } },
      { new: true }
    ).lean();
    return failed || FeePayment.findById(attempt._id).lean();
  }
  // Authorised but not captured, or amount/order mismatch: money may be debited.
  return FeePayment.findOneAndUpdate(
    { _id: attempt._id, status: { $ne: 'Success' } },
    {
      $set: {
        status: 'Pending',
        reference: payment.id || attempt.reference,
        failureReason: matches ? 'Waiting for confirmation from the payment gateway' : 'Amount or order did not match; Accounts Office will review'
      }
    },
    { new: true }
  ).lean();
}

const attemptView = (p) => p && ({
  _id: p._id,
  attemptRef: p.attemptRef,
  amount: p.amount,
  status: p.status,
  state: paymentState(p),
  reference: p.reference,
  receiptNo: p.status === 'Success' ? p.receiptNo : '',
  note: p.failureReason || ''
});

// POST /api/fees/online/order { amount } — starts a payment for the current semester
export async function createOnlineOrder(req, res) {
  try {
    if (!onlineEnabled()) {
      return res.status(503).json({ message: 'Online payment is not available. Use the payment methods shown on the page.' });
    }
    const account = await buildAccount(req.user.identifier, req.collegeId);
    if (!account) return res.status(404).json({ message: 'Student not found' });
    const { summary, student } = account;
    if (!summary.configured || summary.balance <= 0) return res.status(400).json({ message: 'No fee is due' });

    const waiting = await FeePayment.findOne({ rollno: student.rollno, semesterId: student.semesterId, status: 'Pending' }).lean();
    if (waiting) {
      return res.status(409).json({
        message: `Payment ${waiting.attemptRef || waiting.reference} is awaiting verification. Check its status before paying again.`,
        attempt: attemptView(waiting)
      });
    }
    const amount = Math.round(Number(req.body.amount) || summary.balance);
    if (amount < 1 || amount > summary.balance) {
      return res.status(400).json({ message: `Amount must be between 1 and ${summary.balance}` });
    }
    if (!summary.allowPartial) {
      const required = summary.currentInstallment?.remaining ?? summary.balance;
      if (amount !== required && amount !== summary.balance) {
        return res.status(400).json({ message: `Pay ${required}${summary.currentInstallment ? ' (current instalment)' : ''} or the full balance` });
      }
    }

    const attempt = await FeePayment.create({
      rollno: student.rollno,
      semesterId: student.semesterId,
      courseId: student.courseId,
      amount,
      mode: 'Online',
      source: 'online',
      status: 'Initiated',
      attemptRef: newAttemptRef(),
      recordedBy: 'online'
    });
    let order;
    try {
      order = await createOrder({
        amount: amount * 100,
        currency: 'INR',
        receipt: attempt.attemptRef,
        notes: { rollno: student.rollno, semesterId: student.semesterId, attemptRef: attempt.attemptRef }
      });
    } catch (error) {
      attempt.status = 'Failed';
      attempt.failureReason = 'Could not start payment with the gateway';
      await attempt.save();
      console.error('Razorpay order failed:', error.message);
      return res.status(502).json({ message: 'Could not start payment. Please try again later.' });
    }
    attempt.razorpayOrderId = order.id;
    await attempt.save();
    res.json({
      keyId: razorpayKeys().keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      attemptId: attempt._id,
      attemptRef: attempt.attemptRef,
      student
    });
  } catch (error) {
    sendError(res, error, 'Could not start online payment');
  }
}

// POST /api/fees/online/verify — checkout handler response. "Paid" only after the
// signature is valid AND the gateway reports the payment as captured.
export async function verifyOnlinePayment(req, res) {
  try {
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
    if (!orderId || !paymentId) return res.status(400).json({ message: 'Incomplete payment details' });
    const attempt = await FeePayment.findOne({ razorpayOrderId: orderId, rollno: req.user.identifier }).lean();
    if (!attempt) return res.status(404).json({ message: 'Payment attempt not found' });
    if (attempt.status === 'Success') return res.json(attemptView(attempt));

    if (!signature || !validCheckoutSignature(orderId, paymentId, signature)) {
      // Could not confirm here; money may still be debited, so keep it for verification.
      const held = await FeePayment.findOneAndUpdate(
        { _id: attempt._id, status: { $ne: 'Success' } },
        { $set: { status: 'Pending', reference: String(paymentId).slice(0, 64), failureReason: 'Confirmation could not be verified; checking with the gateway' } },
        { new: true }
      ).lean();
      return res.status(400).json({ message: `Payment could not be confirmed yet. Reference ${attempt.attemptRef}.`, attempt: attemptView(held) });
    }

    let result;
    try {
      result = await applyGatewayPayment(attempt._id, await fetchPayment(paymentId));
    } catch (error) {
      console.error('Razorpay payment lookup failed:', error.message);
      result = await FeePayment.findOneAndUpdate(
        { _id: attempt._id, status: { $ne: 'Success' } },
        { $set: { status: 'Pending', reference: paymentId, failureReason: 'Waiting for confirmation from the payment gateway' } },
        { new: true }
      ).lean() || await FeePayment.findById(attempt._id).lean();
    }
    res.json(attemptView(result));
  } catch (error) {
    sendError(res, error, 'Could not verify payment');
  }
}

// POST /api/fees/payments/:id/refresh — ask the gateway again (student: own attempt; admin: any)
export async function refreshPayment(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Payment not found' });
    const query = { _id: req.params.id };
    if (req.user.role === 'student') query.rollno = req.user.identifier;
    const attempt = await FeePayment.findOne(query).lean();
    if (!attempt) return res.status(404).json({ message: 'Payment not found' });
    if (attempt.status === 'Success' || !attempt.razorpayOrderId) return res.json(attemptView(attempt));
    if (!onlineEnabled()) return res.status(503).json({ message: 'Payment gateway is not configured' });

    const payments = await fetchOrderPayments(attempt.razorpayOrderId);
    const pick = payments.find((p) => p.status === 'captured')
      || payments.find((p) => p.status === 'authorized')
      || payments.find((p) => p.status === 'failed');
    if (!pick) return res.json(attemptView(attempt));
    res.json(attemptView(await applyGatewayPayment(attempt._id, pick)));
  } catch (error) {
    if (error.gateway) return res.status(502).json({ message: 'The payment gateway did not respond. Try again shortly.' });
    sendError(res, error, 'Could not check payment status');
  }
}

// POST /api/fees/razorpay/webhook — server-to-server confirmation from the gateway.
export async function razorpayWebhook(req, res) {
  try {
    if (!validWebhookSignature(req.rawBody, req.headers['x-razorpay-signature'])) {
      return res.status(400).json({ message: 'Invalid signature' });
    }
    const payment = req.body?.payload?.payment?.entity;
    if (payment?.order_id) {
      const attempt = await FeePayment.findOne({ razorpayOrderId: payment.order_id }).select('_id').lean();
      if (attempt) await applyGatewayPayment(attempt._id, payment);
    }
    res.json({ ok: true });
  } catch (error) {
    sendError(res, error, 'Webhook failed');
  }
}

/* ---------------- Student-reported offline payment ---------------- */

// POST /api/fees/offline-claims { amount, mode, reference, paidOn, note }
export async function reportOfflinePayment(req, res) {
  try {
    const { mode } = req.body;
    const amount = Math.round(Number(req.body.amount));
    const reference = String(req.body.reference || '').trim();
    if (!(amount > 0)) return res.status(400).json({ message: 'Enter the amount you paid' });
    if (!OFFLINE_MODES.includes(mode) || mode === 'Cash') {
      return res.status(400).json({ message: 'Choose how you paid (cash payments are recorded at the counter)' });
    }
    if (reference.length < 4) return res.status(400).json({ message: 'Enter the transaction / UTR / DD number' });
    const account = await buildAccount(req.user.identifier, req.collegeId);
    const student = account?.student;
    if (!student?.semesterId) return res.status(404).json({ message: 'Student not found' });
    // A claim is for fee that is actually due, and never more than the balance.
    const { summary } = account;
    if (!summary?.configured || !(summary.balance > 0)) return res.status(400).json({ message: 'No fee is due for your semester' });
    if (amount > summary.balance) {
      return res.status(400).json({ message: `The amount cannot be more than the balance due (Rs ${summary.balance})` });
    }
    // Claims still waiting for verification count against the balance too, so
    // several pending claims cannot add up to more than is owed (B16).
    const pendingClaims = await FeePayment.find({ rollno: student.rollno, semesterId: student.semesterId, source: 'offline', status: 'Pending' })
      .select('amount -_id').lean();
    const claimed = pendingClaims.reduce((n, p) => n + (Number(p.amount) || 0), 0);
    if (claimed + amount > summary.balance) {
      return res.status(400).json({
        message: `Rs ${claimed} is already claimed and waiting for verification; you can claim at most Rs ${Math.max(0, summary.balance - claimed)} more`,
        code: 'CLAIMS_EXCEED_BALANCE'
      });
    }
    if (req.body.note !== undefined && typeof req.body.note !== 'string') return res.status(400).json({ message: 'Note must be text' });
    if (String(req.body.note || '').trim().length > 500) return res.status(400).json({ message: 'Keep the note under 500 characters' });
    // A bank/UTR reference identifies one real payment. It cannot be claimed
    // again, either by the same student or by somebody else.
    const duplicate = await FeePayment.exists({ reference, status: { $in: ['Pending', 'Success'] } });
    if (duplicate) return res.status(409).json({ message: 'A payment with this reference is already recorded' });
    const paidAt = req.body.paidOn ? parseStrictDate(req.body.paidOn) : new Date();
    // A date-only value is a calendar day: it is in the future only when it is
    // after today in the college time zone (C8), not after UTC midnight.
    const dateOnly = typeof req.body.paidOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.paidOn.trim());
    const future = dateOnly ? req.body.paidOn.trim() > academicToday() : paidAt > new Date();
    if (!paidAt || future) return res.status(400).json({ message: 'Invalid payment date' });

    const doc = await FeePayment.create({
      rollno: student.rollno,
      semesterId: student.semesterId,
      courseId: student.courseId,
      amount,
      mode,
      source: 'offline',
      status: 'Pending',
      attemptRef: newAttemptRef(),
      reference,
      paidAt,
      note: String(req.body.note || '').trim(),
      recordedBy: student.rollno
    });
    res.status(201).json(attemptView(doc));
  } catch (error) {
    sendError(res, error, 'Could not report payment');
  }
}

/* ---------------- Fee complaints ---------------- */

// POST /api/fees/complaints { paymentId?, transactionRef?, type, description }
export async function createComplaint(req, res) {
  try {
    const { type } = req.body;
    const description = String(req.body.description || '').trim();
    if (!COMPLAINT_TYPES.includes(type)) return res.status(400).json({ message: 'Choose the complaint type' });
    if (description.length < 10) return res.status(400).json({ message: 'Describe the problem in a sentence or two' });

    let payment = null;
    if (req.body.paymentId) {
      if (!isId(req.body.paymentId)) return res.status(404).json({ message: 'Transaction not found' });
      payment = await FeePayment.findOne({ _id: req.body.paymentId, rollno: req.user.identifier }).lean();
      if (!payment) return res.status(404).json({ message: 'Transaction not found' });
      const open = await FeeComplaint.findOne({ paymentId: payment._id, status: { $in: ['Open', 'In review'] } }).lean();
      if (open) return res.status(409).json({ message: `Complaint ${open.reference} is already open for this transaction`, complaint: open });
    }
    const transactionRef = String(req.body.transactionRef || payment?.reference || payment?.attemptRef || '').trim();
    if (type === COMPLAINT_TYPES[0] && !payment && transactionRef.length < 4) {
      return res.status(400).json({ message: 'Select the transaction or enter its bank reference' });
    }
    if (!payment && transactionRef.length >= 4) {
      const open = await FeeComplaint.findOne({
        rollno: req.user.identifier, transactionRef, status: { $in: ['Open', 'In review'] }
      }).lean();
      if (open) return res.status(409).json({ message: `Complaint ${open.reference} is already open for this reference`, complaint: open });
    }
    const student = await Student.findOne({ rollno: req.user.identifier }).select('semesterId collegeId -_id').lean();
    const doc = await FeeComplaint.create({
      // Time plus a random part, so two complaints in one millisecond do not
      // collide on the unique reference (B14).
      reference: `FC-${Date.now().toString(36).toUpperCase()}${randomBytes(2).toString('hex').toUpperCase()}`,
      collegeId: student?.collegeId || req.collegeId || 'MAIN',
      rollno: req.user.identifier,
      semesterId: payment?.semesterId || student?.semesterId || '',
      paymentId: payment?._id || null,
      transactionRef,
      type,
      description
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not send complaint');
  }
}

// GET /api/fees/complaints — student: own; admin: all (?status=)
export async function listComplaints(req, res) {
  try {
    // Staff see only their own college's complaints (HA3).
    const query = req.user.role === 'student' ? { rollno: req.user.identifier } : await requestCollegeFilter(req, 'rollno');
    if (req.user.role !== 'student' && req.query.status) query.status = req.query.status;
    const rows = await FeeComplaint.find(query).sort({ createdAt: -1 }).limit(500).lean();
    if (req.user.role === 'student') return res.json(rows);
    const [students, payments] = await Promise.all([
      Student.find({ rollno: { $in: rows.map((r) => r.rollno) } }).select('rollno name -_id').lean(),
      FeePayment.find({ _id: { $in: rows.map((r) => r.paymentId).filter(Boolean) } }).lean()
    ]);
    const names = Object.fromEntries(students.map((s) => [s.rollno, s.name]));
    const pMap = Object.fromEntries(payments.map((p) => [String(p._id), p]));
    res.json(rows.map((r) => {
      const p = pMap[String(r.paymentId)];
      return {
        ...r,
        name: names[r.rollno] || r.rollno,
        payment: p && { _id: p._id, amount: p.amount, status: p.status, state: paymentState(p), attemptRef: p.attemptRef, reference: p.reference, mode: p.mode, razorpayOrderId: p.razorpayOrderId }
      };
    }));
  } catch (error) {
    sendError(res, error, 'Could not load complaints');
  }
}

// PUT /api/fees/complaints/:id (admin) { status, response }
export async function respondComplaint(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Complaint not found' });
    const { status } = req.body;
    const response = String(req.body.response || '').trim();
    if (!['In review', 'Resolved', 'Rejected'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    if (status !== 'In review' && response.length < 3) return res.status(400).json({ message: 'Write a reply for the student' });
    const inCollege = { _id: req.params.id, ...await requestCollegeFilter(req, 'rollno') };
    const doc = await FeeComplaint.findOneAndUpdate(
      { ...inCollege, status: { $in: ['Open', 'In review'] } },
      { $set: { status, response, handledBy: req.user.identifier, handledAt: new Date() } },
      { new: true }
    ).lean();
    if (!doc) {
      // Another college's complaint is "not found"; one of ours is closed.
      if (!await FeeComplaint.exists(inCollege)) return res.status(404).json({ message: 'Complaint not found' });
      return res.status(409).json({ message: 'This complaint is already closed' });
    }
    await notify(doc.rollno, `Fee complaint ${status.toLowerCase()}`, `${doc.reference}: ${response || 'Accounts Office is looking into it.'}`, req.user.identifier, 'request', `/student/requests?ref=${encodeURIComponent(doc.reference)}`, doc.reference, req.collegeId || req.user.collegeId);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update complaint');
  }
}

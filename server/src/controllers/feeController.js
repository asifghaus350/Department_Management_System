import crypto from 'crypto';
import FeeStructure from '../models/FeeStructure.js';
import FeePayment, { PAYMENT_MODES } from '../models/FeePayment.js';
import Student from '../models/Student.js';
import Semester from '../models/Semester.js';
import Notification from '../models/Notification.js';
import { computeFee, feeStatusFor, newReceiptNo } from '../utils/fees.js';
import { getSettings } from '../utils/settings.js';
import { loadStudent, studentSemesters } from './studentPortalController.js';
import { sendError } from '../utils/crud.js';

const razorpayKeys = () => ({
  keyId: process.env.RAZORPAY_KEY_ID || '',
  secret: process.env.RAZORPAY_KEY_SECRET || ''
});
const onlineEnabled = () => Boolean(razorpayKeys().keyId && razorpayKeys().secret);

function cleanStructure(body) {
  const heads = (Array.isArray(body.heads) ? body.heads : [])
    .map((h) => ({ name: String(h.name || '').trim(), amount: Number(h.amount) || 0 }))
    .filter((h) => h.name);
  return {
    courseId: body.courseId,
    semesterId: body.semesterId,
    session: body.session || '',
    heads,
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
    const semester = await Semester.findOne({ semesterId: data.semesterId }).lean();
    if (!semester) return res.status(404).json({ message: 'Semester not found' });
    data.courseId = semester.courseId || data.courseId;

    const doc = req.params.id
      ? await FeeStructure.findByIdAndUpdate(req.params.id, data, { new: true, runValidators: true }).lean()
      : await FeeStructure.create(data);
    if (!doc) return res.status(404).json({ message: 'Fee structure not found' });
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

/* ---------------- Student fee status (admin) ---------------- */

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
        expected: acc.expected + r.fee.total + r.fee.fine,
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

// GET /api/fees/student/:rollno  (admin) — one student's full fee account
export async function studentFeeAccount(req, res) {
  try {
    const account = await buildAccount(req.params.rollno);
    if (!account) return res.status(404).json({ message: 'Student not found' });
    res.json(account);
  } catch (error) {
    sendError(res, error, 'Could not load fee account');
  }
}

async function buildAccount(rollno, semesterId) {
  const student = await loadStudent(rollno);
  if (!student) return null;
  const history = await studentSemesters(student);
  const paidFor = await FeePayment.distinct('semesterId', { rollno, status: 'Success' });
  const semesters = [...history];
  paidFor.filter((id) => id && !semesters.some((s) => s.semesterId === id))
    .forEach((id) => semesters.push({ semesterId: id, name: id, current: false }));
  const selected = semesterId && semesters.some((s) => s.semesterId === semesterId) ? semesterId : student.semesterId;
  const [structure, payments] = await Promise.all([
    FeeStructure.findOne({ semesterId: selected }).lean(),
    FeePayment.find({ rollno, status: { $in: ['Success'] } }).sort({ paidAt: -1 }).lean()
  ]);
  const current = payments.filter((p) => p.semesterId === selected);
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
    summary: computeFee(structure, current),
    payments,
    online: onlineEnabled()
  };
}

// POST /api/fees/payments (admin) — record a counter / bank payment
export async function recordPayment(req, res) {
  try {
    const { rollno, amount, mode, reference = '', paidAt, note = '' } = req.body;
    if (!rollno || !amount || !mode) {
      return res.status(400).json({ message: 'Roll number, amount and mode are required' });
    }
    if (!PAYMENT_MODES.includes(mode)) return res.status(400).json({ message: 'Invalid payment mode' });
    const student = await Student.findOne({ rollno }).lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (!student.semesterId) return res.status(400).json({ message: 'Student has no semester set' });

    const doc = await FeePayment.create({
      rollno,
      semesterId: student.semesterId,
      courseId: student.courseId,
      amount: Number(amount),
      mode,
      reference,
      note,
      paidAt: paidAt ? new Date(paidAt) : new Date(),
      receiptNo: newReceiptNo(),
      status: 'Success',
      recordedBy: req.user.identifier
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not record payment');
  }
}

// DELETE /api/fees/payments/:id (admin) — undo a wrongly recorded payment
export async function removePayment(req, res) {
  try {
    const doc = await FeePayment.findByIdAndDelete(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Payment not found' });
    res.json({ message: 'Payment removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove payment');
  }
}

// POST /api/fees/remind (admin) — notify every student with a balance
export async function sendReminders(req, res) {
  try {
    const query = {};
    if (req.body.courseId) query.courseId = req.body.courseId;
    if (req.body.semesterId) query.semesterId = req.body.semesterId;
    const students = await Student.find(query).select('rollno name courseId semesterId -_id').lean();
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
          createdBy: req.user.identifier
        };
      }));
    }
    res.json({ message: `Reminder sent to ${due.length} student(s)`, count: due.length });
  } catch (error) {
    sendError(res, error, 'Could not send reminders');
  }
}

/* ---------------- Student side ---------------- */

// GET /api/fees/me
export async function myFees(req, res) {
  try {
    const account = await buildAccount(req.user.identifier, String(req.query.semesterId || ''));
    if (!account) return res.status(404).json({ message: 'Student not found' });
    res.json(account);
  } catch (error) {
    sendError(res, error, 'Could not load fees');
  }
}

// GET /api/fees/receipt/:id — student (own) or admin
export async function receipt(req, res) {
  try {
    const payment = await FeePayment.findById(req.params.id).lean();
    if (!payment || payment.status !== 'Success') return res.status(404).json({ message: 'Receipt not found' });
    if (req.user.role === 'student' && payment.rollno !== req.user.identifier) {
      return res.status(403).json({ message: 'Not your receipt' });
    }
    const [student, structure, settings] = await Promise.all([
      loadStudent(payment.rollno),
      FeeStructure.findOne({ semesterId: payment.semesterId }).lean(),
      getSettings()
    ]);
    res.json({ payment, student, structure, institutionName: settings.institutionName });
  } catch (error) {
    sendError(res, error, 'Could not load receipt');
  }
}

// POST /api/fees/online/order — create a Razorpay order for the balance (or a part of it)
export async function createOnlineOrder(req, res) {
  try {
    if (!onlineEnabled()) {
      return res.status(503).json({ message: 'Online payment is not enabled yet. Please pay at the accounts office.' });
    }
    const account = await buildAccount(req.user.identifier);
    if (!account) return res.status(404).json({ message: 'Student not found' });
    const { balance } = account.summary;
    const amount = Math.round(Number(req.body.amount) || balance);
    if (balance <= 0) return res.status(400).json({ message: 'No fee is due' });
    if (amount < 1 || amount > balance) {
      return res.status(400).json({ message: `Amount must be between 1 and ${balance}` });
    }

    const { keyId, secret } = razorpayKeys();
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString('base64')}`
      },
      body: JSON.stringify({
        amount: amount * 100,
        currency: 'INR',
        receipt: `${account.student.rollno}-${Date.now()}`.slice(0, 40),
        notes: { rollno: account.student.rollno, semesterId: account.student.semesterId }
      })
    });
    const order = await response.json();
    if (!response.ok) {
      console.error('Razorpay order failed', order);
      return res.status(502).json({ message: 'Could not start online payment. Try again later.' });
    }

    await FeePayment.create({
      rollno: account.student.rollno,
      semesterId: account.student.semesterId,
      courseId: account.student.courseId,
      amount,
      mode: 'Online',
      status: 'Pending',
      recordedBy: 'online',
      razorpayOrderId: order.id
    });
    res.json({
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      student: account.student
    });
  } catch (error) {
    sendError(res, error, 'Could not start online payment');
  }
}

// POST /api/fees/online/verify — confirm Razorpay checkout signature
export async function verifyOnlinePayment(req, res) {
  try {
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
    if (!orderId || !paymentId || !signature) return res.status(400).json({ message: 'Incomplete payment details' });
    const pending = await FeePayment.findOne({ razorpayOrderId: orderId, rollno: req.user.identifier });
    if (!pending) return res.status(404).json({ message: 'Payment order not found' });
    if (pending.status === 'Success') return res.json(pending);

    const expected = crypto
      .createHmac('sha256', razorpayKeys().secret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const valid = expected.length === signature.length &&
      crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
    if (!valid) {
      pending.status = 'Failed';
      await pending.save();
      return res.status(400).json({ message: 'Payment verification failed' });
    }

    pending.status = 'Success';
    pending.razorpayPaymentId = paymentId;
    pending.reference = paymentId;
    pending.receiptNo = newReceiptNo();
    pending.paidAt = new Date();
    await pending.save();
    res.json(pending);
  } catch (error) {
    sendError(res, error, 'Could not verify payment');
  }
}

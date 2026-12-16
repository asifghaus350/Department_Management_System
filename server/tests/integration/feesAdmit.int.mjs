// Integration tests: Fees -> payment settlement -> admit-card eligibility,
// issue/reissue/hold, correction reissue and direct PDF gating.
// Needs MongoDB; uses its own throw-away database.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ||= 'fees-admit-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: FeePayment } = await import('../../src/models/FeePayment.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: AdmitCard } = await import('../../src/models/AdmitCard.js');
const { default: Notification } = await import('../../src/models/Notification.js');

const dbName = `dms_fees_admit_${Date.now()}_${process.pid}`;
let server;
let base;
const tokens = {};
const state = {};

const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

async function call(method, path, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (form) body = form;
  else if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + path, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

async function raw(path, token) {
  const res = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buffer };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'feeadmit1' } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.token;
}

const feesOf = async (token) => (await call('GET', '/api/fees/me', { token })).data;
const examsOf = async (token, sessionId = 'EXM-S3') => (await call('GET', `/api/student/exams?sessionId=${sessionId}`, { token })).data;

before(async () => {
  await mongoose.connect((process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '') + `/${dbName}`);
  const password = await bcrypt.hash('feeadmit1', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create([
    { semesterId: 'S3', name: 'Semester 3', courseId: 'CSE' },
    { semesterId: 'S5', name: 'Semester 5', courseId: 'CSE' }
  ]);
  await Subject.create({ subjectId: 'DBMS', semesterId: 'S3', name: 'Database Management Systems', credits: 4 });
  await Student.create([
    { rollno: 'ST1', name: 'Student One', password, courseId: 'CSE', semesterId: 'S3', section: 'A', enroll: 'EN-1' },
    { rollno: 'ST2', name: 'Student Two', password, courseId: 'CSE', semesterId: 'S3', section: 'A', enroll: 'EN-2' },
    { rollno: 'ST3', name: 'Student Three', password, courseId: 'CSE', semesterId: 'S3', section: 'B', enroll: 'EN-3' },
    { rollno: 'ST4', name: 'Student Four', password, courseId: 'CSE', semesterId: 'S5', section: 'A', enroll: 'EN-4' }
  ]);
  await Admin.create({ username: 'admin', name: 'College Admin', password });

  // Semester 3: instalment plan, no fine, not overdue yet.
  await FeeStructure.create({
    courseId: 'CSE', semesterId: 'S3', session: '2026-27',
    heads: [
      { name: 'Tuition fee', category: 'Tuition', amount: 20000 },
      { name: 'Lab fee', category: 'Lab', amount: 5000 }
    ],
    installments: [
      { label: 'First instalment', amount: 10000, dueDate: day(10) },
      { label: 'Second instalment', amount: 15000, dueDate: day(40) }
    ],
    allowPartial: false,
    dueDate: day(40)
  });
  // Semester 5: overdue with a capped late fine (30 days x 10 = 300, cap 120).
  await FeeStructure.create({
    courseId: 'CSE', semesterId: 'S5', session: '2026-27',
    heads: [{ name: 'Tuition fee', category: 'Tuition', amount: 5000 }],
    allowPartial: true,
    dueDate: day(-30),
    lateFinePerDay: 10,
    maxLateFine: 120
  });
  await ExamSession.create({
    sessionId: 'EXM-S3', name: 'Odd Semester Examination 2026-27', academicYear: '2026-27',
    semesterId: 'S3', courseId: 'CSE', status: 'Published', active: true,
    registrationOpen: new Date(day(-5)), registrationDeadline: new Date(day(5)),
    schedulePublished: false, examFee: 0
  });
  await FeePayment.init();
  await AdmitCard.init();

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.s1 = await login('student', 'ST1');
  tokens.s2 = await login('student', 'ST2');
  tokens.s4 = await login('student', 'ST4');
  const settings = await call('PUT', '/api/admit/settings', {
    token: tokens.admin,
    json: {
      examRegistrationEnabled: true, admitRequireFees: true, admitRequireAttendance: false,
      feePaymentInfo: 'Counter: Block A, 10am-3pm'
    }
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.data));
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

/* ---------------- Fee structure and status ---------------- */

test('F01 fee structure rejects an instalment plan that does not add up and duplicates', async () => {
  const bad = await call('POST', '/api/fees/structures', {
    token: tokens.admin,
    json: {
      semesterId: 'S3', dueDate: day(30),
      heads: [{ name: 'Tuition', category: 'Tuition', amount: 25000 }],
      installments: [{ label: 'Only', amount: 20000, dueDate: day(30) }]
    }
  });
  assert.equal(bad.status, 400);
  assert.match(bad.data.message, /add up/i);
  const duplicate = await call('POST', '/api/fees/structures', {
    token: tokens.admin,
    json: { semesterId: 'S5', dueDate: day(30), heads: [{ name: 'Tuition', category: 'Tuition', amount: 100 }] }
  });
  assert.equal(duplicate.status, 409);
  const missing = await call('POST', '/api/fees/structures', {
    token: tokens.admin,
    json: { semesterId: 'S9', dueDate: day(30), heads: [{ name: 'Tuition', category: 'Tuition', amount: 100 }] }
  });
  assert.equal(missing.status, 404);
});

test('F02 fee status list aggregates expected, collected and overdue fine', async () => {
  const res = await call('GET', '/api/fees/status?semesterId=S3', { token: tokens.admin });
  assert.equal(res.status, 200);
  const row = res.data.rows.find((r) => r.rollno === 'ST1');
  assert.equal(row.fee.net, 25000);
  assert.equal(row.fee.balance, 25000);
  assert.equal(row.fee.status, 'Unpaid');
  assert.equal(res.data.summary.expected, 75000);
  assert.equal(res.data.summary.collected, 0);
  assert.equal(res.data.summary.outstanding, 75000);

  const overdue = await call('GET', '/api/fees/status?semesterId=S5', { token: tokens.admin });
  const st4 = overdue.data.rows.find((r) => r.rollno === 'ST4');
  assert.equal(st4.fee.daysLate >= 29, true, `days late ${st4.fee.daysLate}`);
  assert.equal(st4.fee.fine, 120, 'fine must be capped at maxLateFine');
  assert.equal(st4.fee.balance, 5120);
  assert.equal(st4.fee.status, 'Overdue');

  const due = await call('GET', '/api/fees/status?status=due', { token: tokens.admin });
  assert.ok(due.data.rows.every((r) => r.fee.balance > 0));
});

test('F03 a counter payment clears the balance and shows one paid transaction', async () => {
  const pay = await call('POST', '/api/fees/payments', {
    token: tokens.admin, json: { rollno: 'ST1', amount: 25000, mode: 'Cash', reference: 'CASH-1' }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  assert.equal(pay.data.status, 'Success');
  assert.ok(pay.data.receiptNo);
  state.payment = pay.data;
  const fees = await feesOf(tokens.s1);
  assert.equal(fees.summary.paid, 25000);
  assert.equal(fees.summary.balance, 0);
  assert.equal(fees.summary.status, 'Paid');
  const row = fees.transactions.find((t) => t.reference === 'CASH-1');
  assert.equal(row.state, 'Paid');
  assert.equal(row.receiptNo, pay.data.receiptNo);
});

test('F04 a repeated counter reference is refused instead of creating a second receipt', async () => {
  const before = await FeePayment.countDocuments({ rollno: 'ST1', status: 'Success' });
  const again = await call('POST', '/api/fees/payments', {
    token: tokens.admin, json: { rollno: 'ST1', amount: 25000, mode: 'Cash', reference: ' CASH-1 ' }
  });
  assert.equal(again.status, 409);
  assert.equal(await FeePayment.countDocuments({ rollno: 'ST1', status: 'Success' }), before);
});

test('F05 reminders reach only students who actually owe money, with the fine included', async () => {
  const s5 = await call('POST', '/api/fees/remind', { token: tokens.admin, json: { semesterId: 'S5' } });
  assert.equal(s5.status, 200, JSON.stringify(s5.data));
  assert.equal(s5.data.count, 1);
  const note = await Notification.findOne({ recipient: 'ST4', title: 'Fee payment reminder' }).lean();
  assert.ok(note);
  assert.match(note.message, /5,120/);
  assert.match(note.message, /late fine Rs 120/);

  const s3 = await call('POST', '/api/fees/remind', { token: tokens.admin, json: { semesterId: 'S3' } });
  assert.equal(s3.status, 200);
  assert.equal(s3.data.count, 2, 'ST1 has already paid, so only ST2 and ST3 are reminded');
  assert.equal(await Notification.countDocuments({ recipient: 'ST1', title: 'Fee payment reminder' }), 0);
  const unknown = await call('POST', '/api/fees/remind', { token: tokens.admin, json: { courseId: 'NOPE' } });
  assert.equal(unknown.data.count, 0);
});

test('F06 an offline claim is validated against the real reference and future date', async () => {
  const cash = await call('POST', '/api/fees/offline-claims', {
    token: tokens.s4, json: { amount: 5000, mode: 'Cash', reference: 'CASH-99' }
  });
  assert.equal(cash.status, 400);
  const short = await call('POST', '/api/fees/offline-claims', {
    token: tokens.s4, json: { amount: 5000, mode: 'UPI', reference: '12' }
  });
  assert.equal(short.status, 400);
  const future = await call('POST', '/api/fees/offline-claims', {
    token: tokens.s4, json: { amount: 5000, mode: 'UPI', reference: 'UTR-FUTURE', paidOn: day(3) }
  });
  assert.equal(future.status, 400);
  const used = await call('POST', '/api/fees/offline-claims', {
    token: tokens.s2, json: { amount: 5000, mode: 'UPI', reference: 'CASH-1', paidOn: day(-1) }
  });
  assert.equal(used.status, 409, 'a bank reference already recorded for another student cannot be claimed again');
});

test('F07 deleting a wrongly recorded counter payment restores the balance', async () => {
  const before = (await feesOf(tokens.s2)).summary.balance;
  const paid = await call('POST', '/api/fees/payments', {
    token: tokens.admin, json: { rollno: 'ST2', amount: 1000, mode: 'Cash' }
  });
  assert.equal(paid.status, 201, JSON.stringify(paid.data));
  assert.equal((await feesOf(tokens.s2)).summary.balance, before - 1000);
  const removed = await call('DELETE', `/api/fees/payments/${paid.data._id}`, { token: tokens.admin });
  assert.equal(removed.status, 200);
  assert.equal((await feesOf(tokens.s2)).summary.balance, before);
  assert.equal((await call('DELETE', `/api/fees/payments/${paid.data._id}`, { token: tokens.admin })).status, 404);
});

test('F08 a counter payment needs a positive amount and a reference nobody else used', async () => {
  for (const amount of [0, -500, 'abc', null]) {
    const bad = await call('POST', '/api/fees/payments', {
      token: tokens.admin, json: { rollno: 'ST2', amount, mode: 'Cash' }
    });
    assert.equal(bad.status, 400, `amount ${String(amount)} must be refused`);
  }
  const before = await FeePayment.countDocuments({ rollno: 'ST2', status: 'Success' });
  const cross = await call('POST', '/api/fees/payments', {
    token: tokens.admin, json: { rollno: 'ST2', amount: 1000, mode: 'Cash', reference: 'CASH-1' }
  });
  assert.equal(cross.status, 409, 'a reference recorded for another student cannot be reused');
  assert.equal(await FeePayment.countDocuments({ rollno: 'ST2', status: 'Success' }), before);
});

/* ---------------- Admit card eligibility and issuance ---------------- */

test('A01 admit card cannot be issued before the date sheet is published', async () => {
  const register = await call('POST', '/api/student/exams/register', {
    token: tokens.s1, json: { sessionId: 'EXM-S3', subjectIds: ['DBMS'] }
  });
  assert.equal(register.status, 201, JSON.stringify(register.data));
  state.registration = register.data;
  const approve = await call('PUT', `/api/exam-cell/registrations/${register.data._id}/review`, {
    token: tokens.admin, json: { status: 'Approved', remark: 'Verified' }
  });
  assert.equal(approve.status, 200, JSON.stringify(approve.data));

  const early = await call('POST', '/api/exam-cell/admit/issue', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  });
  assert.equal(early.status, 400);
  assert.match(early.data.message, /date sheet/i);
  assert.equal(await AdmitCard.countDocuments(), 0);
});

test('A02 published schedule with pending dues issues a held card, not a downloadable one', async () => {
  const paper = await call('POST', '/api/exam-cell/schedule', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', subjectId: 'DBMS', date: day(12), time: '09:00 - 12:00', venue: 'Hall A' }
  });
  assert.equal(paper.status, 201, JSON.stringify(paper.data));
  const session = await ExamSession.findOne({ sessionId: 'EXM-S3' }).lean();
  const publish = await call('PUT', `/api/exam-cell/sessions/${session._id}`, {
    token: tokens.admin,
    json: {
      sessionId: session.sessionId, name: session.name, academicYear: session.academicYear,
      semesterId: session.semesterId, courseId: session.courseId, centre: 'Main Campus',
      registrationOpen: session.registrationOpen, registrationDeadline: session.registrationDeadline,
      schedulePublished: true, status: 'Published', active: true
    }
  });
  assert.equal(publish.status, 200, JSON.stringify(publish.data));

  // Simulate dues: the fee was cleared earlier, so record a full refund of the
  // amount that was paid. ST1 now owes the semester fee again.
  const refund = await call('POST', '/api/fees/adjustments', {
    token: tokens.admin, json: { rollno: 'ST1', type: 'Refund', amount: 25000, reason: 'Fee refunded for verification test' }
  });
  assert.equal(refund.status, 201, JSON.stringify(refund.data));
  state.refund = refund.data;
  const fees = await feesOf(tokens.s1);
  assert.equal(fees.summary.balance, 25000);

  const issue = await call('POST', '/api/exam-cell/admit/issue', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  });
  assert.equal(issue.status, 201, JSON.stringify(issue.data));
  assert.equal(issue.data.status, 'On hold');
  assert.equal(issue.data.papers.length, 0);
  assert.match(issue.data.holdReason, /Fee of Rs 25,000 is pending/i);
  state.heldCard = issue.data;

  const exams = await examsOf(tokens.s1);
  assert.equal(exams.admit.status, 'On hold');
  assert.ok(exams.admit.reasons.some((r) => /fee/i.test(r)));
  assert.ok(exams.admit.nextActions.some((a) => a.to === '/student/fees'));
  const pdf = await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1);
  assert.equal(pdf.status, 409);
});

test('A03 an authorised override releases the card with the approved papers', async () => {
  const override = await call('POST', '/api/admit/override', {
    token: tokens.admin, json: { rollno: 'ST1', reason: 'Chairman approved fee waiver' }
  });
  assert.equal(override.status, 201, JSON.stringify(override.data));

  const issue = await call('POST', '/api/exam-cell/admit/issue', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  });
  assert.equal(issue.status, 201, JSON.stringify(issue.data));
  assert.equal(issue.data.status, 'Available');
  assert.equal(issue.data.version, 2);
  assert.equal(issue.data.papers.length, 1);
  assert.equal(issue.data.papers[0].subjectId, 'DBMS');
  assert.equal(issue.data.snapshot.enrollmentNo, 'EN-1');
  state.availableCard = issue.data;

  const exams = await examsOf(tokens.s1);
  assert.equal(exams.admit.status, 'Available');
  assert.equal(exams.admit.overridden, true);
  assert.equal(exams.admit.papers.length, 1);

  const pdf = await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-type') || '', /application\/pdf/);
  assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF');
  assert.match(pdf.headers.get('content-disposition') || '', /v2\.pdf/);
});

test('A04 removing the override immediately blocks the student page and the direct PDF', async () => {
  const removed = await call('DELETE', '/api/admit/override/ST1', { token: tokens.admin });
  assert.equal(removed.status, 200);
  const exams = await examsOf(tokens.s1);
  assert.equal(exams.admit.status, 'On hold');
  assert.equal(exams.admit.papers.length, 0);
  const pdf = await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1);
  assert.equal(pdf.status, 409, 'an available version must not bypass current eligibility');
});

test('A05 reissue recomputes eligibility instead of silently reviving a blocked card', async () => {
  const reissue = await call('POST', '/api/exam-cell/admit/reissue', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  });
  assert.equal(reissue.status, 201, JSON.stringify(reissue.data));
  assert.equal(reissue.data.status, 'On hold');
  assert.equal(reissue.data.papers.length, 0);
  assert.match(reissue.data.holdReason, /Fee/i);

  const exams = await examsOf(tokens.s1);
  assert.equal(exams.admit.status, 'On hold');
  assert.equal((await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1)).status, 409);
});

test('A06 clearing the dues makes reissue produce a downloadable latest version', async () => {
  const pay = await call('POST', '/api/fees/payments', {
    token: tokens.admin, json: { rollno: 'ST1', amount: 25000, mode: 'UPI', reference: 'UPI-2' }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  assert.equal((await feesOf(tokens.s1)).summary.balance, 0);

  const reissue = await call('POST', '/api/exam-cell/admit/reissue', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  });
  assert.equal(reissue.status, 201, JSON.stringify(reissue.data));
  assert.equal(reissue.data.status, 'Reissued');
  assert.equal(reissue.data.papers.length, 1);
  const version = reissue.data.version;

  const pdf = await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-disposition') || '', new RegExp(`v${version}\\.pdf`));
  const exams = await examsOf(tokens.s1);
  assert.equal(exams.admit.status, 'Reissued');
  assert.equal(exams.admit.version, version);
});

test('A07 a hold needs a reason, blocks the PDF, and another student cannot fetch the card', async () => {
  const blank = await call('POST', '/api/exam-cell/admit/hold', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1', holdReason: '   ' }
  });
  assert.equal(blank.status, 400);
  const held = await call('POST', '/api/exam-cell/admit/hold', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1', holdReason: 'Malpractice enquiry' }
  });
  assert.equal(held.status, 200, JSON.stringify(held.data));
  assert.equal(held.data.status, 'On hold');
  assert.equal((await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1)).status, 409);

  // Differs from ST1: a second student can only ever receive their own card.
  const other = await raw('/api/admit/pdf?sessionId=EXM-S3&rollno=ST1', tokens.s2);
  assert.equal(other.status, 404);
});

/* ---------------- Correction reissue ---------------- */

test('A08 an approved correction reissues the latest version with the corrected value', async () => {
  const issue = await call('POST', '/api/exam-cell/admit/issue', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  });
  assert.equal(issue.status, 201, JSON.stringify(issue.data));
  assert.equal(issue.data.status, 'Available');

  const form = new FormData();
  form.set('sessionId', 'EXM-S3');
  form.set('field', 'Name');
  form.set('currentValue', 'Student One');
  form.set('requestedValue', 'Student One Kumar');
  form.set('reason', 'Spelling correction as per enrolment record');
  const raised = await call('POST', '/api/student/exams/admit-correction', { token: tokens.s1, form });
  assert.equal(raised.status, 201, JSON.stringify(raised.data));

  const list = await call('GET', '/api/exam-cell/corrections?sessionId=EXM-S3', { token: tokens.admin });
  const row = list.data.find((r) => r._id === raised.data._id);
  assert.ok(row);
  const approved = await call('PUT', `/api/exam-cell/corrections/${row._id}/review`, {
    token: tokens.admin, json: { status: 'Approved', remark: 'Enrolment record updated' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));

  const latest = await AdmitCard.findOne({ rollno: 'ST1', sessionId: 'EXM-S3' }).sort({ version: -1 }).lean();
  assert.equal(latest.status, 'Reissued');
  assert.equal(latest.snapshot.name, 'Student One Kumar');
  assert.equal(latest.snapshot.enrollmentNo, 'EN-1');
  const exams = await examsOf(tokens.s1);
  assert.equal(exams.admit.snapshot.name, 'Student One Kumar');
  const pdf = await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-disposition') || '', new RegExp(`v${latest.version}\\.pdf`));
});

test('A09 release date hides an already-issued card from the student and the direct PDF', async () => {
  await ExamSession.updateOne({ sessionId: 'EXM-S3' }, { $set: { admitReleaseDate: new Date(Date.now() + 864e5) } });
  const before = await examsOf(tokens.s1);
  assert.equal(before.admit.status, 'Not issued yet');
  assert.match(before.admit.reasons[0], /released/i);
  assert.equal((await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1)).status, 404);

  await ExamSession.updateOne({ sessionId: 'EXM-S3' }, { $set: { admitReleaseDate: new Date(Date.now() - 864e5) } });
  const after = await examsOf(tokens.s1);
  assert.equal(after.admit.status, 'Reissued');
  assert.equal((await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1)).status, 200);
});

test('A10 a correction can be decided only once and only creates one new version', async () => {
  const form = new FormData();
  form.set('sessionId', 'EXM-S3');
  form.set('field', 'Name');
  form.set('currentValue', 'Student One Kumar');
  form.set('requestedValue', 'Student One Kumar Singh');
  form.set('reason', 'Full name as per the enrolment register');
  const raised = await call('POST', '/api/student/exams/admit-correction', { token: tokens.s1, form });
  assert.equal(raised.status, 201, JSON.stringify(raised.data));

  const first = await call('PUT', `/api/exam-cell/corrections/${raised.data._id}/review`, {
    token: tokens.admin, json: { status: 'Approved', remark: 'Register checked' }
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const latest = await AdmitCard.findOne({ rollno: 'ST1', sessionId: 'EXM-S3' }).sort({ version: -1 }).lean();
  const again = await call('PUT', `/api/exam-cell/corrections/${raised.data._id}/review`, {
    token: tokens.admin, json: { status: 'Rejected', remark: 'Second thoughts' }
  });
  assert.equal(again.status, 409);
  assert.equal(await AdmitCard.countDocuments({ rollno: 'ST1', sessionId: 'EXM-S3' }), latest.version);
  const stored = await AdmitCard.findOne({ rollno: 'ST1', sessionId: 'EXM-S3' }).sort({ version: -1 }).lean();
  assert.equal(stored.status, 'Reissued');
  assert.equal(stored.snapshot.name, 'Student One Kumar Singh');
});

test('A11 approving a correction while dues are pending holds the new version', async () => {
  const refund = await call('POST', '/api/fees/adjustments', {
    token: tokens.admin, json: { rollno: 'ST1', type: 'Refund', amount: 25000, reason: 'Refund before correction test' }
  });
  assert.equal(refund.status, 201, JSON.stringify(refund.data));
  assert.equal((await feesOf(tokens.s1)).summary.balance, 25000);

  const form = new FormData();
  form.set('sessionId', 'EXM-S3');
  form.set('field', 'Enrolment number');
  form.set('currentValue', 'EN-1');
  form.set('requestedValue', 'EN-1X');
  form.set('reason', 'Enrolment number printed incorrectly');
  const raised = await call('POST', '/api/student/exams/admit-correction', { token: tokens.s1, form });
  assert.equal(raised.status, 201, JSON.stringify(raised.data));
  const approved = await call('PUT', `/api/exam-cell/corrections/${raised.data._id}/review`, {
    token: tokens.admin, json: { status: 'Approved', remark: 'Register checked' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));

  const latest = await AdmitCard.findOne({ rollno: 'ST1', sessionId: 'EXM-S3' }).sort({ version: -1 }).lean();
  assert.equal(latest.status, 'On hold');
  assert.equal(latest.papers.length, 0);
  assert.match(latest.holdReason, /Fee/i);
  assert.equal(latest.snapshot.enrollmentNo, 'EN-1X', 'the reviewed correction stays on the record');
  assert.equal((await examsOf(tokens.s1)).admit.status, 'On hold');
  assert.equal((await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1)).status, 409);

  const pay = await call('POST', '/api/fees/payments', {
    token: tokens.admin, json: { rollno: 'ST1', amount: 25000, mode: 'Cash', reference: 'CASH-3' }
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  const issue = await call('POST', '/api/exam-cell/admit/issue', {
    token: tokens.admin, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  });
  assert.equal(issue.status, 201, JSON.stringify(issue.data));
  assert.equal(issue.data.status, 'Available');
  assert.equal(issue.data.papers.length, 1);
  assert.equal((await raw('/api/admit/pdf?sessionId=EXM-S3', tokens.s1)).status, 200);
});

/* ---------------- Complaints ---------------- */

test('C01 fee complaint keeps its reference, routes, resolves and is visible to the student', async () => {
  const paid = await FeePayment.findOne({ rollno: 'ST1', reference: 'UPI-2', status: 'Success' }).lean();
  assert.ok(paid);
  const created = await call('POST', '/api/fees/complaints', {
    token: tokens.s1,
    json: { paymentId: String(paid._id), type: 'Payment deducted but not reflected', description: 'The UPI payment is not visible in my account' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.match(created.data.reference, /^FC-/);
  const duplicate = await call('POST', '/api/fees/complaints', {
    token: tokens.s1,
    json: { paymentId: String(paid._id), type: 'Payment deducted but not reflected', description: 'Same payment again' }
  });
  assert.equal(duplicate.status, 409);

  const queue = await call('GET', '/api/accounts/complaints', { token: tokens.admin });
  assert.equal(queue.status, 403, 'accounts actions need the designated role even for an admin login');

  const routed = await call('PUT', `/api/fees/complaints/${created.data._id}`, {
    token: tokens.admin, json: { status: 'In review', response: 'Checking with the bank' }
  });
  assert.equal(routed.status, 200, JSON.stringify(routed.data));
  const resolved = await call('PUT', `/api/fees/complaints/${created.data._id}`, {
    token: tokens.admin, json: { status: 'Resolved', response: 'Payment verified and posted' }
  });
  assert.equal(resolved.status, 200);
  const fees = await feesOf(tokens.s1);
  const row = fees.complaints.find((c) => c._id === created.data._id);
  assert.equal(row.status, 'Resolved');
  assert.equal(row.response, 'Payment verified and posted');
});

test('C02 student sees no other student fee account or receipt', async () => {
  assert.equal((await call('GET', '/api/fees/student/ST2', { token: tokens.s2 })).status, 403);
  assert.equal((await call('GET', `/api/fees/receipt/${state.payment._id}`, { token: tokens.s2 })).status, 404);
  assert.equal((await call('GET', `/api/fees/receipt/${state.payment._id}`, { token: tokens.s1 })).status, 200);
});

test('C03 students cannot use Accounts or Exam Cell actions; bad ids and receipts are 404', async () => {
  assert.equal((await call('GET', '/api/fees/verification', { token: tokens.s1 })).status, 403);
  assert.equal((await call('POST', '/api/fees/payments', {
    token: tokens.s1, json: { rollno: 'ST1', amount: 100, mode: 'Cash' }
  })).status, 403);
  assert.equal((await call('POST', '/api/exam-cell/admit/issue', {
    token: tokens.s1, json: { sessionId: 'EXM-S3', rollno: 'ST1' }
  })).status, 403);
  assert.equal((await call('POST', '/api/fees/adjustments', {
    token: tokens.admin, json: { rollno: 'ST1', type: 'Gift', amount: 100, reason: 'not a type' }
  })).status, 400);
  assert.equal((await call('POST', '/api/fees/adjustments', {
    token: tokens.admin, json: { rollno: 'ST1', type: 'Concession', amount: 0, reason: 'zero amount' }
  })).status, 400);
  assert.equal((await call('POST', '/api/fees/adjustments', {
    token: tokens.admin, json: { rollno: 'ST1', type: 'Concession', amount: 100, reason: 'no' }
  })).status, 400);
  assert.equal((await call('GET', '/api/fees/receipt/not-an-id', { token: tokens.s1 })).status, 404);
  assert.equal((await call('GET', '/api/fees/receipt/000000000000000000000000', { token: tokens.s1 })).status, 404);
});

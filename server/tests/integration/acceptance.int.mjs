// End-to-end acceptance suite for the 12-point delivery.
// Creates dummy students in different sections / lab groups and drives every
// flow from the API through to the stored record (and the generated PDFs).
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:acceptance
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'acceptance-test-secret';
const KEYS = {
  RAZORPAY_KEY_ID: 'rzp_test_acceptance',
  RAZORPAY_KEY_SECRET: 'acceptance_secret',
  RAZORPAY_WEBHOOK_SECRET: 'acceptance_hook_secret'
};
Object.assign(process.env, KEYS);

const { default: app } = await import('../../src/app.js');
const { uploadDir } = await import('../../src/config/upload.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: ExamCell } = await import('../../src/models/ExamCell.js');
const { default: Setting } = await import('../../src/models/Setting.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: AttendanceCorrection } = await import('../../src/models/AttendanceCorrection.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');
const { default: FeePayment } = await import('../../src/models/FeePayment.js');
const { default: FeeComplaint } = await import('../../src/models/FeeComplaint.js');
const { default: AdmitCard } = await import('../../src/models/AdmitCard.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: Exam } = await import('../../src/models/Exam.js');
const { default: ExamRegistration } = await import('../../src/models/ExamRegistration.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');
const { default: Marks } = await import('../../src/models/Marks.js');
const { default: ProfileChangeRequest } = await import('../../src/models/ProfileChangeRequest.js');
const { default: CertificateRequest } = await import('../../src/models/CertificateRequest.js');
const { default: RevaluationRequest } = await import('../../src/models/RevaluationRequest.js');
const { default: RequestThread } = await import('../../src/models/RequestThread.js');
const { default: Notification } = await import('../../src/models/Notification.js');


const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_acceptance_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};
const createdFiles = [];
const T = { a: 'ST-A1', a2: 'ST-A2', b: 'ST-B1', b2: 'ST-B2' };
const SID = 'EXM-S3';
const S3 = 'CSE-S3';
const S4 = 'CSE-S4';

/* ---------- fake payment gateway (no real credentials required) ---------- */
const gateway = { orders: {}, payments: {}, seq: 0 };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.razorpay.com/v1')) return realFetch(url, options);
  const p = u.slice('https://api.razorpay.com/v1'.length);
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (options.method === 'POST' && p === '/orders') {
    const body = JSON.parse(options.body);
    gateway.seq += 1;
    const order = { id: `order_acc_${gateway.seq}`, amount: body.amount, currency: body.currency, receipt: body.receipt };
    gateway.orders[order.id] = order;
    return reply(200, order);
  }
  const m = p.match(/^\/payments\/(.+)$/);
  if (m) {
    const payment = gateway.payments[decodeURIComponent(m[1])];
    return payment ? reply(200, payment) : reply(400, { error: { description: 'not found' } });
  }
  const orders = p.match(/^\/orders\/(.+)\/payments$/);
  if (orders) {
    const id = decodeURIComponent(orders[1]);
    return reply(200, { items: Object.values(gateway.payments).filter((x) => x.order_id === id) });
  }
  return reply(404, { error: { description: 'not mocked' } });
};
const capturePayment = (id, orderId, rupees, status = 'captured') => {
  gateway.payments[id] = { id, order_id: orderId, amount: rupees * 100, status, created_at: Math.floor(Date.now() / 1000) };
  return gateway.payments[id];
};
const checkoutSignature = (orderId, paymentId) =>
  crypto.createHmac('sha256', KEYS.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
async function webhook(payment) {
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } } });
  const signature = crypto.createHmac('sha256', KEYS.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');
  const response = await realFetch(`${base}/api/fees/razorpay/webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signature }, body
  });
  return response.status;
}

/* ---------- HTTP helpers ---------- */
async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  else if (form) body = form;
  const response = await realFetch(base + url, { method, headers, body });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, text, headers: response.headers };
}
async function download(url, token) {
  const response = await realFetch(base + url, { headers: { Authorization: `Bearer ${token}` } });
  return { status: response.status, type: response.headers.get('content-type'), text: await response.text() };
}
async function login(usertype, username) {
  const r = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(r.status, 200, `login ${username}: ${JSON.stringify(r.data)}`);
  return r.data.token;
}
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};
const pdfBlob = (name) => new Blob(['%PDF-1.4 acceptance'], { type: 'application/pdf' });

/* ---------- fixtures ---------- */
before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await FeePayment.init();
  const password = await bcrypt.hash('pass1234', 4);

  await Course.create({ courseId: 'CSE', name: 'Computer Science', courseType: 'B.Tech', schoolId: 'ENG' });
  await Semester.create([
    { semesterId: S3, name: 'Semester 3', courseId: 'CSE', session: '2026-27' },
    { semesterId: S4, name: 'Semester 4', courseId: 'CSE', session: '2026-27' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: S3, type: 'Theory', credits: 4 },
    { subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: S3, type: 'Lab', credits: 2 },
    { subjectId: 'OS', name: 'Operating Systems', semesterId: S3, type: 'Theory', credits: 4 },
    { subjectId: 'SE', name: 'Software Engineering', semesterId: S4, type: 'Theory', credits: 4 }
  ]);
  const sectionA = Array.from({ length: 10 }, (_, i) => ({
    rollno: `ST-A${i + 1}`,
    name: i === 0 ? 'Arjun A' : `Student A${i + 1}`,
    password, courseId: 'CSE', semesterId: S3, section: 'A',
    labGroup: i === 1 ? 'A2' : 'A1', enrol: `ENA${i + 1}`, enrolledOn: new Date(Date.now() - 60 * 864e5)
  }));
  await Student.create([
    ...sectionA,
    { rollno: T.b, name: 'Bina B', password, courseId: 'CSE', semesterId: S3, section: 'B', labGroup: 'B2', enrol: 'ENB1' },
    { rollno: T.b2, name: 'Bobby B', password, courseId: 'CSE', semesterId: S3, section: 'B', labGroup: 'B1', enrol: 'ENB2' }
  ]);
  await Admin.create({ username: 'admin', name: 'Admin', password });
  await Hod.create({ hodId: 'HD-CSE', name: 'Dr. Rao', password, departmentId: 'CSE', schoolId: 'ENG' });
  await Faculty.create([
    { facultyId: 'FT-KHAN', name: 'Prof. Khan', password, departmentId: 'CSE', schoolId: 'ENG' },
    { facultyId: 'FT-LAB', name: 'Lab Faculty', password, departmentId: 'CSE', schoolId: 'ENG' }
  ]);
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password });
  await Setting.create({
    key: 'global', institutionName: 'Acceptance University', examTitle: 'End Semester Examination',
    examRegistrationEnabled: true, admitRequireFees: false, admitRequireAttendance: false,
    minAttendance: 75, attendanceLockDays: 3, odCountsAsPresent: true, leaveExcludedFromAttendance: false
  });
  await ResultScheme.create({
    semesterId: S3, passPercent: 40, published: false,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
  });
  await FeeStructure.create({
    courseId: 'CSE', semesterId: S3, session: '2026-27',
    heads: [{ name: 'Tuition', category: 'Tuition', amount: 10000 }],
    allowPartial: true, dueDate: new Date(Date.now() + 30 * 864e5), lateFinePerDay: 0
  });
  await ExamSession.create({
    sessionId: SID, name: 'Odd Semester 2026', academicYear: '2026-27', semesterId: S3, courseId: 'CSE',
    registrationOpen: new Date(Date.now() - 864e5), registrationDeadline: new Date(Date.now() + 864e5),
    schedulePublished: true, admitReleaseDate: new Date(Date.now() - 864e5), centre: 'Hall A',
    instructions: 'Carry a valid ID.', status: 'Published', active: true
  });
  await Exam.create([
    { sessionId: SID, subjectId: 'DBMS', subjectName: 'Database Systems', paperCode: 'DBMS-P', date: new Date(Date.now() + 2 * 864e5), time: '10:00 - 13:00', venue: 'Hall A', room: 'R1' },
    { sessionId: SID, subjectId: 'OS', subjectName: 'Operating Systems', paperCode: 'OS-P', date: new Date(Date.now() + 3 * 864e5), time: '10:00 - 13:00', venue: 'Hall B', room: 'R2' }
  ]);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.hod = await login('hod', 'HD-CSE');
  tokens.faculty = await login('faculty', 'FT-KHAN');
  tokens.lab = await login('faculty', 'FT-LAB');
  tokens.ec = await login('examCell', 'EC1');
  tokens.a = await login('student', T.a);
  tokens.a2 = await login('student', T.a2);
  tokens.b = await login('student', T.b);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
  for (const name of createdFiles) fs.rmSync(path.join(uploadDir, name), { force: true });
  globalThis.fetch = realFetch;
});

/* ===================================================================== */
describe('1. HOD allocation + published timetable (section A / lab A2)', () => {
  test('HOD assigns Prof. Khan to CSE S3 Section A DBMS and publishes Monday 10–11 Room 204', async () => {
    const allocation = await call('POST', '/api/hod/allocations', {
      token: tokens.hod,
      json: { facultyId: 'FT-KHAN', subjectId: 'DBMS', semesterId: S3, section: 'A', status: 'Approved', startDate: day(-30) }
    });
    assert.equal(allocation.status, 201, JSON.stringify(allocation.data));
    assert.equal(allocation.data.status, 'Approved');

    const slot = await call('POST', '/api/timetable', {
      token: tokens.admin,
      json: { semesterId: S3, courseId: 'CSE', subjectId: 'DBMS', day: 'MONDAY', time: '10:00 AM - 11:00 AM', roomno: '204', section: 'A', status: 'Pending' }
    });
    assert.equal(slot.status, 201, JSON.stringify(slot.data));
    ids.dbmsSlot = slot.data._id;
    assert.equal(slot.data.publishedAt, undefined);

    const published = await call('POST', `/api/hod/timetable/${ids.dbmsSlot}/publish`, { token: tokens.hod });
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.ok(published.data.publishedAt);

    // Section A lab A2 practical and a Section B class (must not leak).
    const lab = await call('POST', '/api/timetable', {
      token: tokens.admin,
      json: { semesterId: S3, courseId: 'CSE', subjectId: 'DBMS-LAB', day: 'TUESDAY', time: '02:00 PM - 03:00 PM', roomno: 'LAB-1', section: 'A', labGroup: 'A2' }
    });
    assert.equal(lab.status, 201);
    ids.labSlot = lab.data._id;
    // Admin-entered slots are drafts until the HOD publishes them.
    const labPublished = await call('POST', `/api/hod/timetable/${ids.labSlot}/publish`, { token: tokens.hod });
    assert.equal(labPublished.status, 200, JSON.stringify(labPublished.data));
    await call('POST', '/api/timetable', {
      token: tokens.admin,
      json: { semesterId: S3, courseId: 'CSE', subjectId: 'OS', day: 'WEDNESDAY', time: '10:00 AM - 11:00 AM', roomno: '305', section: 'B' }
    });
  });

  test('Section A student sees Prof. Khan, Monday 10–11 and Room 204', async () => {
    const r = await call('GET', `/api/student/subjects?semesterId=${S3}`, { token: tokens.a });
    assert.equal(r.status, 200);
    const dbms = r.data.subjects.find((s) => s.subjectId === 'DBMS');
    assert.ok(dbms, 'DBMS is listed');
    assert.deepEqual(dbms.faculty.map((f) => f.name), ['Prof. Khan']);
    const session = dbms.sessions.find((s) => s.day === 'MONDAY');
    assert.ok(session, 'Monday class is listed');
    assert.match(session.time, /10:00 AM\s*-\s*11:00 AM/);
    assert.equal(session.room, '204');
    // A1 belongs to lab A1, so the A2 lab must not appear for them.
    assert.equal(r.data.subjects.find((s) => s.subjectId === 'DBMS-LAB').sessions.length, 0);
  });

  test('A2 lab student sees only their own A2 practical; section B class is hidden', async () => {
    const r = await call('GET', '/api/student/timetable', { token: tokens.a2 });
    assert.equal(r.status, 200);
    const lab = (r.data.sessions || []).filter((s) => s.subjectId === 'DBMS-LAB');
    assert.ok(lab.length > 0, 'A2 lab session is visible');
    assert.ok(lab.every((s) => s.labGroup === 'A2'));
    assert.equal((r.data.sessions || []).filter((s) => s.subjectId === 'OS').length, 0, 'section B class not leaked');
    const a1 = await call('GET', '/api/student/timetable', { token: tokens.a });
    assert.equal((a1.data.sessions || []).filter((s) => s.subjectId === 'DBMS-LAB').length, 0);

    const raw = await call('GET', `/api/timetable?semesterId=${S3}`, { token: tokens.a });
    assert.equal(raw.status, 200);
    assert.equal(raw.data.filter((s) => s.section === 'B').length, 0, 'raw list is also scoped');
  });
});

/* ===================================================================== */
describe('2. Attendance 8/10 = 80% → 9/10 = 90% after correction approval', () => {
  test('ten DBMS sessions are saved; pending correction keeps the figure at 80%', async () => {
    const roster = await call('GET', '/api/attendance/students?subjectId=DBMS&section=A', { token: tokens.faculty });
    assert.equal(roster.status, 200);
    assert.equal(roster.data.students.length, 10);
    const everyone = roster.data.students.map((s) => s.rollno);
    for (let i = 9; i >= 0; i -= 1) {
      // ST-A1 is absent in exactly two sessions → 8/10 = 80%.
      const present = i > 1 ? everyone : everyone.filter((rollno) => rollno !== T.a);
      const saved = await call('POST', '/api/attendance', {
        token: tokens.faculty,
        json: { subjectId: 'DBMS', attendanceDate: day(-i), presentRollnos: present, section: 'A' }
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.equal(saved.data.total, 10);
    }
    assert.equal(await Attendance.countDocuments({ subjectId: 'DBMS', rollno: T.a }), 10, 'rows were really created');

    const before = await call('GET', '/api/student/attendance', { token: tokens.a });
    assert.equal(before.status, 200);
    const dbms = before.data.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(dbms.total, 10);
    assert.equal(dbms.present, 8);
    assert.equal(dbms.percentage, 80);

    const absent = before.data.records.find((r) => r.subjectId === 'DBMS' && r.status === 'Absent');
    assert.ok(absent, 'an absent session exists');
    ids.absentRecord = absent._id;
    const raised = await call('POST', `/api/student/attendance/${ids.absentRecord}/correction`, {
      token: tokens.a, json: { reason: 'I was present but the register was marked wrongly' }
    });
    assert.equal(raised.status, 201, JSON.stringify(raised.data));
    ids.correction = raised.data._id;

    const pending = await call('GET', '/api/student/attendance', { token: tokens.a });
    assert.equal(pending.data.subjects.find((s) => s.subjectId === 'DBMS').percentage, 80, 'unchanged while pending');
    assert.equal(pending.data.corrections[0].status, 'Pending');
  });

  test('faculty verification + HOD approval turns the absent session present (9/10 = 90%)', async () => {
    const verified = await call('PUT', `/api/faculty/corrections/${ids.correction}/verify`, {
      token: tokens.faculty, json: { decision: 'Verified', remark: 'Checked with the class register' }
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));
    if (verified.data.status === 'Pending' && verified.data.stage === 'HOD') {
      const approved = await call('PUT', `/api/hod/corrections/${ids.correction}/review`, {
        token: tokens.hod, json: { decision: 'Approved', remark: 'Approved after faculty verification' }
      });
      assert.equal(approved.status, 200, JSON.stringify(approved.data));
    }
    const record = await Attendance.findById(ids.absentRecord).lean();
    assert.equal(record.status, 'Present');

    const after = await call('GET', '/api/student/attendance', { token: tokens.a });
    const dbms = after.data.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(dbms.present, 9);
    assert.equal(dbms.total, 10);
    assert.equal(dbms.percentage, 90);
  });
});

/* ===================================================================== */
describe('3. Fees: Rs 10,000 − Rs 4,000 = Rs 6,000, idempotent confirmation', () => {
  test('verified offline payment leaves Rs 6,000 and one receipt', async () => {
    const claim = await call('POST', '/api/fees/offline-claims', {
      token: tokens.a2, json: { amount: 4000, mode: 'UPI', reference: 'UTR-ACC-4000-A2', paidOn: day(0) }
    });
    assert.equal(claim.status, 201, JSON.stringify(claim.data));
    const waiting = await call('GET', '/api/fees/me', { token: tokens.a2 });
    assert.equal(waiting.data.summary.balance, 10000, 'pending payment does not reduce the balance');
    assert.equal(waiting.data.summary.paid, 0);

    const verify = await call('PUT', `/api/fees/payments/${claim.data._id}/verify`, {
      token: tokens.admin, json: { decision: 'Approve', note: 'Verified in bank statement' }
    });
    assert.equal(verify.status, 200, JSON.stringify(verify.data));
    assert.equal(verify.data.status, 'Success');
    assert.match(verify.data.receiptNo, /^RC-/);
    ids.receiptA2 = verify.data._id;
    ids.receiptNoA2 = verify.data.receiptNo;

    const account = await call('GET', '/api/fees/me', { token: tokens.a2 });
    assert.equal(account.data.summary.total, 10000);
    assert.equal(account.data.summary.paid, 4000);
    assert.equal(account.data.summary.balance, 6000);
    assert.equal(account.data.transactions.filter((t) => t.entry === 'payment' && t.state === 'Paid').length, 1);
    assert.equal(await FeePayment.countDocuments({ rollno: T.a2, status: 'Success' }), 1);

    const again = await call('PUT', `/api/fees/payments/${claim.data._id}/verify`, {
      token: tokens.admin, json: { decision: 'Approve' }
    });
    assert.equal(again.status, 409, 'second verification is refused');
    assert.equal((await call('GET', '/api/fees/me', { token: tokens.a2 })).data.summary.balance, 6000);
  });

  test('repeated gateway confirmation and webhook never create a second receipt', async () => {
    const order = await call('POST', '/api/fees/online/order', { token: tokens.b, json: { amount: 4000 } });
    assert.equal(order.status, 200, JSON.stringify(order.data));
    const paymentId = `pay_acc_${order.data.attemptId}`;
    capturePayment(paymentId, order.data.orderId, 4000);
    const signature = checkoutSignature(order.data.orderId, paymentId);
    const confirm = await call('POST', '/api/fees/online/verify', {
      token: tokens.b,
      json: { razorpay_order_id: order.data.orderId, razorpay_payment_id: paymentId, razorpay_signature: signature }
    });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
    assert.equal(confirm.data.state, 'Paid');
    ids.gatewayAttempt = order.data.attemptId;
    const gatewayPayment = gateway.payments[paymentId];

    for (let i = 0; i < 3; i += 1) {
      assert.equal(await webhook(gatewayPayment), 200);
      const repeat = await call('POST', '/api/fees/online/verify', {
        token: tokens.b,
        json: { razorpay_order_id: order.data.orderId, razorpay_payment_id: paymentId, razorpay_signature: signature }
      });
      assert.equal(repeat.status, 200);
      assert.equal(repeat.data.receiptNo, confirm.data.receiptNo);
      const refresh = await call('POST', `/api/fees/payments/${ids.gatewayAttempt}/refresh`, { token: tokens.b });
      assert.equal(refresh.data.receiptNo, confirm.data.receiptNo);
    }
    const account = await call('GET', '/api/fees/me', { token: tokens.b });
    assert.equal(account.data.summary.balance, 6000);
    assert.equal(account.data.transactions.filter((t) => t.entry === 'payment' && t.state === 'Paid').length, 1);
    assert.equal(await FeePayment.countDocuments({ rollno: T.b, status: 'Success' }), 1);
  });
});

/* ===================================================================== */
describe('4. Fee complaint → Accounts decision → history', () => {
  test('complaint is submitted, decided and visible with the right status', async () => {
    const complaint = await call('POST', '/api/fees/complaints', {
      token: tokens.a2,
      json: { paymentId: ids.receiptA2, type: 'Payment deducted but not reflected', description: 'Money was debited but the receipt took time to appear.' }
    });
    assert.equal(complaint.status, 201, JSON.stringify(complaint.data));
    assert.equal(complaint.data.status, 'Open');
    ids.complaint = complaint.data._id;
    ids.complaintRef = complaint.data.reference;

    const decided = await call('PUT', `/api/fees/complaints/${ids.complaint}`, {
      token: tokens.admin, json: { status: 'Resolved', response: 'Payment verified against the UTR; receipt is correct.' }
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.data));
    assert.equal(decided.data.status, 'Resolved');

    const mine = await call('GET', '/api/fees/complaints', { token: tokens.a2 });
    assert.equal(mine.data.length, 1);
    assert.equal(mine.data[0].status, 'Resolved');
    assert.match(mine.data[0].response, /verified against the UTR/);
    const account = await call('GET', '/api/fees/me', { token: tokens.a2 });
    assert.equal(account.data.complaints[0].status, 'Resolved');
    assert.equal(account.data.summary.balance, 6000, 'balance stays correct after the decision');
    const requests = await call('GET', '/api/student/requests', { token: tokens.a2 });
    const row = requests.data.find((r) => r.kind === 'fee');
    assert.ok(row);
    assert.equal(row.status, 'resolved');
    assert.equal((await call('GET', '/api/fees/complaints', { token: tokens.a })).data.length, 0, 'another student sees nothing');
  });
});

/* ===================================================================== */
describe('5. Admit card: exact hold reason → issue/reissue → latest-version PDF', () => {
  test('registration is approved before any card can be issued', async () => {
    const registered = await call('POST', '/api/student/exams/register', {
      token: tokens.a, json: { sessionId: SID, subjectIds: ['DBMS', 'OS'] }
    });
    assert.equal(registered.status, 201, JSON.stringify(registered.data));
    const list = await call('GET', `/api/exam-cell/registrations?sessionId=${SID}`, { token: tokens.ec });
    assert.equal(list.data.length, 1);
    ids.registration = list.data[0]._id;
    const review = await call('PUT', `/api/exam-cell/registrations/${ids.registration}/review`, {
      token: tokens.ec, json: { status: 'Approved', remark: 'Verified' }
    });
    assert.equal(review.data.status, 'Approved');
  });

  test('hold reason is shown verbatim, then reissue gives the latest version with both papers', async () => {
    const issued = await call('POST', '/api/exam-cell/admit/issue', {
      token: tokens.ec, json: { sessionId: SID, rollno: T.a }
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.data));
    assert.equal(issued.data.version, 1);
    assert.equal(issued.data.papers.length, 2);

    const held = await call('POST', '/api/exam-cell/admit/hold', {
      token: tokens.ec, json: { sessionId: SID, rollno: T.a, holdReason: 'Photo not verified by the invigilation desk' }
    });
    assert.equal(held.data.status, 'On hold');
    const student = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.a });
    assert.equal(student.data.admit.status, 'On hold');
    assert.equal(student.data.admit.reasons[0], 'Photo not verified by the invigilation desk');
    assert.ok(student.data.admit.nextActions.length > 0);
    assert.equal((await download(`/api/admit/pdf?sessionId=${SID}`, tokens.a)).status, 409, 'held card has no PDF');

    const reissued = await call('POST', '/api/exam-cell/admit/reissue', {
      token: tokens.ec, json: { sessionId: SID, rollno: T.a }
    });
    assert.equal(reissued.status, 201, JSON.stringify(reissued.data));
    assert.equal(reissued.data.version, 2);
    assert.equal(reissued.data.status, 'Reissued');
    assert.deepEqual(reissued.data.papers.map((p) => p.subjectId).sort(), ['DBMS', 'OS']);
    assert.equal((await AdmitCard.findOne({ rollno: T.a, sessionId: SID, version: 1 }).lean()).status, 'Superseded');

    const latest = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.a });
    assert.equal(latest.data.admit.version, 2);
    assert.equal(latest.data.admit.status, 'Reissued');
    assert.equal(latest.data.admit.papers.length, 2);
  });

  test('PDF download returns real PDF bytes for the latest card only', async () => {
    const pdf = await download(`/api/admit/pdf?sessionId=${SID}`, tokens.a);
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /application\/pdf/);
    assert.match(pdf.text.slice(0, 8), /^%PDF-/);
    assert.match(pdf.text, /Arjun A/);
    assert.match(pdf.text, /DBMS/);
    assert.match(pdf.text, /OS/);
    assert.match(pdf.text, /Version: 2 .*revised/);
    const other = await download(`/api/admit/pdf?sessionId=${SID}&rollno=${T.b}`, tokens.a);
    assert.equal(other.status, 200, 'the rollno query is ignored for students');
    assert.equal(other.text.includes('Bina B'), false, 'no other student data is returned');
    const staff = await download(`/api/admit/pdf?sessionId=${SID}&rollno=${T.a}`, tokens.ec);
    assert.equal(staff.status, 200);
    assert.match(staff.text, /Arjun A/);
  });
});

/* ===================================================================== */
describe('6. Internal 24/30 → external 52/70 → 76/100 on screen and PDF', () => {
  test('before external marks, the final result is Pending', async () => {
    const roster = await call('GET', '/api/marks/DBMS', { token: tokens.faculty });
    assert.equal(roster.status, 200, JSON.stringify(roster.data));
    const entries = roster.data.students.map((s) => ({ rollno: s.rollno, scores: { internal: 24 }, absent: false }));
    const saved = await call('PUT', '/api/marks/DBMS', { token: tokens.faculty, json: { entries, submit: false } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));

    const finalize = await call('POST', `/api/exam-cell/results/finalize/${S3}`, { token: tokens.ec, json: { reason: 'Awaiting external marks' } });
    assert.equal(finalize.status, 200, JSON.stringify(finalize.data));
    assert.ok(finalize.data.publication.pending);

    const pending = await call('GET', '/api/results/me', { token: tokens.a });
    assert.equal(pending.status, 200);
    const result = pending.data.results.find((r) => r.semesterId === S3);
    assert.ok(result, 'pending publication is visible to the owner');
    assert.equal(result.finalStatus, 'Pending');
    const row = result.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(row.pending, true);
    assert.equal(row.internal, 24);
    assert.equal((await download(`/api/results/me/${S3}/pdf`, tokens.a)).text.includes('PENDING'), true);
  });

  test('after external 52/70, configured scheme shows 76/100 in screen and PDF', async () => {
    const external = await call('POST', '/api/exam-cell/results/external-marks', {
      token: tokens.ec, json: { sessionId: SID, rollno: T.a, subjectId: 'DBMS', externalMarks: 52 }
    });
    assert.equal(external.status, 200, JSON.stringify(external.data));
    assert.equal(external.data.marks.internal, 24);
    assert.equal(external.data.marks.total, 76);
    // Publish this student's other papers too, so the semester is complete for them.
    for (const [subjectId, marks] of [['OS', 40], ['DBMS-LAB', 25]]) {
      // A complete semester requires actual internal assessments, not missing-as-zero.
      await Marks.create({
        rollno: T.a, subjectId, semesterId: S3, session: SID, examType: 'Final',
        internal: { internal: 20 }
      });
      const extra = await call('POST', '/api/exam-cell/results/external-marks', {
        token: tokens.ec, json: { sessionId: SID, rollno: T.a, subjectId, externalMarks: marks }
      });
      assert.equal(extra.status, 200, JSON.stringify(extra.data));
    }

    const finalize = await call('POST', `/api/exam-cell/results/finalize/${S3}`, { token: tokens.ec, json: { reason: 'External marks received' } });
    assert.equal(finalize.status, 200);
    const publishedRow = finalize.data.rows.find((r) => r.rollno === T.a && r.subjectId === 'DBMS');
    assert.equal(publishedRow.status, 'Published');
    assert.equal(publishedRow.totalMarks, 76);

    const stored = await ResultPublication.findOne({ semesterId: S3 }).lean();
    const row = stored.rows.find((r) => r.rollno === T.a && r.subjectId === 'DBMS');
    assert.equal(row.internalTotal, 24);
    assert.equal(row.externalMarks, 52);
    assert.equal(row.totalMarks, 76);
    assert.equal(row.maxMarks, 100);
    assert.equal(row.percentage, 76);

    const screen = await call('GET', '/api/results/me', { token: tokens.a });
    const result = screen.data.results.find((r) => r.semesterId === S3);
    assert.equal(result.finalStatus, 'Published');
    const marked = result.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(marked.total, 76);
    assert.equal(marked.max, 100);
    assert.equal(marked.percentage, 76);
    assert.equal(marked.grade, 'A');
    assert.equal(marked.pass, true);
    assert.deepEqual(marked.parts.map((p) => p.score), [24, 52]);

    const pdf = await download(`/api/results/me/${S3}/pdf`, tokens.a);
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /application\/pdf/);
    assert.match(pdf.text.slice(0, 8), /^%PDF-/);
    assert.match(pdf.text, /76\/100/);
    assert.match(pdf.text, /Final result: Published/);
  });
});

/* ===================================================================== */
describe('7. Official name correction → future documents → authorised reissue', () => {
  test('name stays official until approval, then downstream documents follow', async () => {
    const form = new FormData();
    form.append('field', 'name');
    form.append('value', 'Arjun Kumar A');
    form.append('reason', 'Spelling as per the university admission record');
    form.append('documents', pdfBlob('name-proof.pdf'), 'name-proof.pdf');
    const created = await call('POST', '/api/profile-requests', { token: tokens.a, form });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    ids.nameRequest = created.data._id;
    assert.equal(created.data.currentValue, 'Arjun A');
    assert.equal((await Student.findOne({ rollno: T.a }).lean()).name, 'Arjun A', 'unchanged while pending');
    created.data.documents.forEach((d) => createdFiles.push(path.basename(d.file)));

    const profile = await call('GET', '/api/profile', { token: tokens.a });
    assert.equal(profile.data.name, 'Arjun A');

    const approved = await call('PUT', `/api/profile-requests/${ids.nameRequest}/review`, {
      token: tokens.hod, json: { status: 'approved', reviewNote: 'Verified with the admission record' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal((await Student.findOne({ rollno: T.a }).lean()).name, 'Arjun Kumar A');

    const oldCard = await AdmitCard.findOne({ rollno: T.a, sessionId: SID, version: 2 }).lean();
    assert.equal(oldCard.snapshot.name, 'Arjun A', 'old issued document keeps its snapshot');

    const reissued = await call('POST', '/api/exam-cell/admit/reissue', {
      token: tokens.ec, json: { sessionId: SID, rollno: T.a }
    });
    assert.equal(reissued.status, 201);
    assert.equal(reissued.data.version, 3);
    assert.equal(reissued.data.snapshot.name, 'Arjun Kumar A');
    const revisedPdf = await download(`/api/admit/pdf?sessionId=${SID}`, tokens.a);
    assert.match(revisedPdf.text, /Version: 3 .*revised/);
    assert.match(revisedPdf.text, /Arjun Kumar A/);

    const certificate = await call('POST', '/api/certificates', {
      token: tokens.a, json: { type: 'Bonafide', purpose: 'Bank loan' }
    });
    assert.equal(certificate.status, 201, JSON.stringify(certificate.data));
    const list = await call('GET', '/api/certificates', { token: tokens.hod });
    const cert = list.data.find((r) => r.rollno === T.a);
    const reviewed = await call('PUT', `/api/certificates/${cert._id}/review`, {
      token: tokens.hod, json: { status: 'Approved', remark: 'Issued' }
    });
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
    const print = await call('GET', `/api/certificates/${cert._id}/print`, { token: tokens.a });
    assert.equal(print.status, 200);
    assert.match(print.text, /Arjun Kumar A/);
  });
});

/* ===================================================================== */
describe('8. Direct URL/API access to another student is denied', () => {
  test('profile, marks, receipt, admit card, requests and attachments are owner-scoped', async () => {
    const bUser = await Student.findOne({ rollno: T.b }).lean();
    const bReceipt = await FeePayment.findOne({ rollno: T.b, status: 'Success' }).lean();
    assert.ok(bReceipt);

    assert.equal((await call('GET', '/api/profile', { token: tokens.a })).data.name, 'Arjun Kumar A');
    assert.equal((await call('GET', `/api/students/${bUser._id}`, { token: tokens.a })).status, 403);
    assert.equal((await call('GET', `/api/marks?rollno=${T.b}`, { token: tokens.a })).data.filter((r) => r.rollno === T.b).length, 0);
    assert.equal((await call('GET', '/api/results/me', { token: tokens.a })).data.results.some((r) => r.subjects.some((s) => s.name === 'Bina B')), false);
    assert.equal((await call('GET', `/api/fees/receipt/${bReceipt._id}`, { token: tokens.a })).status, 404);
    assert.equal((await call('GET', `/api/fees/student/${T.b}`, { token: tokens.a })).status, 403);
    const exam = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.a });
    assert.equal(exam.data.admit.card.rollno, T.a);
    assert.equal((await call('GET', `/api/admit/pdf?sessionId=${SID}&rollno=${T.b}`, { token: tokens.a })).text.includes('Bina B'), false);
    assert.equal((await call('GET', '/api/profile-requests', { token: tokens.a })).data.every((r) => r.identifier === T.a || r.rollno === T.a), true);
    // A's token cannot open B's complaint reference through a guessed thread URL.
    const bComplaint = await FeeComplaint.findOne({ rollno: T.b }).lean().catch(() => null);
    const foreignRef = bComplaint?.reference || ids.complaintRef;
    assert.equal((await call('GET', `/api/requests/fee/${foreignRef}/thread`, { token: tokens.a })).status, 404);
    assert.equal((await call('POST', '/api/requests/fee/FC-NOT-MINE/reply', { token: tokens.a, json: { message: 'guess' } })).status, 404);

    // Revaluation requests: no cross-student read or write.
    assert.equal((await call('GET', '/api/student/results/revaluation-requests', { token: tokens.a })).data.every((r) => r.rollno === T.a), true);
    const revaluation = await call('POST', '/api/student/results/revaluation-request', {
      token: tokens.a, json: { rollno: T.b, subjectId: 'DBMS', sessionId: S3, reason: 'Recheck the total' }
    });
    assert.equal(revaluation.status, 201, JSON.stringify(revaluation.data));
    assert.equal(revaluation.data.request.rollno, T.a, 'target rollno from the body is ignored');
    assert.equal(await RevaluationRequest.countDocuments({ rollno: T.b }), 0);

    // Evidence uploaded by B is not reachable with A's token.
    const evidenceForm = new FormData();
    evidenceForm.append('field', 'name');
    evidenceForm.append('value', 'Bina B Kumar');
    evidenceForm.append('reason', 'University record spelling');
    evidenceForm.append('documents', pdfBlob('b-proof.pdf'), 'b-proof.pdf');
    const bRequest = await call('POST', '/api/profile-requests', { token: tokens.b, form: evidenceForm });
    assert.equal(bRequest.status, 201, JSON.stringify(bRequest.data));
    const bUrl = bRequest.data.documents[0].file;
    createdFiles.push(path.basename(bUrl));
    assert.equal((await realFetch(base + bUrl, { headers: { Authorization: `Bearer ${tokens.b}` } })).status, 200);
    assert.equal((await realFetch(base + bUrl, { headers: { Authorization: `Bearer ${tokens.a}` } })).status, 404);
    assert.equal((await realFetch(base + bUrl)).status, 401);
  });
});

/* ===================================================================== */
describe('9. Semester promotion: new timetable, old receipts and results stay accessible', () => {
  test('promotion is validated and keeps historical records', async () => {
    const bad = await call('POST', '/api/students/promote', {
      token: tokens.admin, json: { fromSemesterId: S3, toSemesterId: 'NO-SUCH-SEM', section: 'A' }
    });
    assert.equal(bad.status, 404);

    const s4Slot = await call('POST', '/api/timetable', {
      token: tokens.admin,
      json: { semesterId: S4, courseId: 'CSE', subjectId: 'SE', day: 'MONDAY', time: '11:00 AM - 12:00 PM', roomno: '401', section: 'A' }
    });
    assert.equal(s4Slot.status, 201, JSON.stringify(s4Slot.data));
    assert.equal(s4Slot.data.status, 'Pending', 'admin slot starts as a draft');
    const s4Published = await call('POST', `/api/hod/timetable/${s4Slot.data._id}/publish`, { token: tokens.hod });
    assert.equal(s4Published.status, 200, JSON.stringify(s4Published.data));
    const promoted = await call('POST', '/api/students/promote', {
      token: tokens.admin, json: { fromSemesterId: S3, toSemesterId: S4, section: 'A', session: '2026-27' }
    });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.data));
    assert.equal(promoted.data.promoted, 10);
    const student = await Student.findOne({ rollno: T.a }).lean();
    assert.equal(student.semesterId, S4);
    assert.ok(student.semesterHistory.some((h) => h.semesterId === S3 && h.labGroup === 'A1'));

    const next = await call('GET', '/api/student/timetable', { token: tokens.a });
    assert.equal(next.status, 200);
    assert.ok((next.data.sessions || []).some((s) => s.subjectId === 'SE' && s.room === '401'), 'new timetable is shown');
    assert.equal((next.data.sessions || []).filter((s) => s.subjectId === 'DBMS').length, 0);

    const oldSubjects = await call('GET', `/api/student/subjects?semesterId=${S3}`, { token: tokens.a });
    assert.equal(oldSubjects.status, 200);
    assert.equal(oldSubjects.data.semester.current, false);
    assert.ok(oldSubjects.data.subjects.some((s) => s.subjectId === 'DBMS'));

    const oldFees = await call('GET', `/api/fees/me?semesterId=${S3}`, { token: tokens.a2 });
    assert.equal(oldFees.data.summary.balance, 6000);
    assert.equal(oldFees.data.payments.length, 1);
    const oldReceipt = await call('GET', `/api/fees/receipt/${oldFees.data.payments[0]._id}`, { token: tokens.a2 });
    assert.equal(oldReceipt.status, 200);
    assert.equal(oldReceipt.data.payment.receiptNo, ids.receiptNoA2);

    const oldResult = await call('GET', '/api/results/me', { token: tokens.a });
    const sem = oldResult.data.results.find((r) => r.semesterId === S3);
    assert.ok(sem);
    assert.equal(sem.subjects.find((s) => s.subjectId === 'DBMS').total, 76);
    const pdf = await download(`/api/results/me/${S3}/pdf`, tokens.a);
    assert.equal(pdf.status, 200);
    assert.match(pdf.text, /76\/100/);
  });
});


// Fees / Exams authority: College Admin grants access and permitted settings;
// Accounts and Exam Cell service actions require the designated role in the
// API; audit records the acting role. Technical document complaints carry a
// reference number and verification status.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');
const { default: FeePayment } = await import('../../src/models/FeePayment.js');
const { default: FeeComplaint } = await import('../../src/models/FeeComplaint.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: DocumentComplaint } = await import('../../src/models/DocumentComplaint.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_service_auth_${Date.now()}`;
let server;
let base;
const tokens = {};
const SEM = 'CSE-S3';

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Admin.create([
    { username: 'admin', name: 'College Admin', password, collegeId: 'MAIN' },
    { username: 'staff', name: 'Accounts & Exam Staff', password, collegeId: 'MAIN' }
  ]);
  await Faculty.create({ facultyId: 'FT1', name: 'Faculty One', password, departmentId: 'CSE' });
  await FacultySubject.create({ facultyId: 'FT1', subjectId: 'DBMS', semesterId: SEM, courseId: 'CSE' });
  await Student.create({ rollno: 'ST1', name: 'Student One', password, courseId: 'CSE', semesterId: SEM, section: 'A' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE' });
  await Subject.create({ subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory', credits: 4 });
  await ResultScheme.create({ semesterId: SEM, passPercent: 40, components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }] });
  await FeeStructure.create({ courseId: 'CSE', semesterId: SEM, heads: [{ name: 'Tuition', amount: 10000 }], dueDate: new Date(Date.now() + 30 * 864e5) });
  await FeeComplaint.create({ reference: 'FC-1', rollno: 'ST1', semesterId: SEM, type: 'Payment deducted but not reflected', description: 'Money debited twice but one receipt', status: 'Open' });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.staff = await login('admin', 'staff');
  tokens.faculty = await login('faculty', 'FT1');
  tokens.student = await login('student', 'ST1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Fees, exams & documents authority', () => {
  test('College Admin grants Accounts access with a whitelist of settings', async () => {
    const granted = await call('POST', '/api/admin/authority/fees', {
      token: tokens.admin,
      json: { identifier: 'staff', name: 'Accounts & Exam Staff', appointmentRef: 'APPT-ACC-7', permittedSettings: ['feePaymentInfo', 'lateFinePerDay'], grantedBy: 'Chairman' }
    });
    assert.equal(granted.status, 200, JSON.stringify(granted.data));
    assert.deepEqual(granted.data.permittedSettings, ['feePaymentInfo', 'lateFinePerDay']);
    const login = await call('POST', '/api/auth/login', { json: { usertype: 'admin', username: 'staff', password: 'pass1234' } });
    assert.deepEqual(login.data.user.roles.map((r) => r.role).sort(), ['accounts', 'admin']);
    tokens.staff = login.data.token;
    const audit = await AuditLog.findOne({ action: 'grant-accounts-access' }).lean();
    assert.equal(audit.decisionBy, 'Chairman');
  });

  test('API refuses College Admin for Accounts actions; designated staff passes', async () => {
    assert.equal((await call('GET', '/api/accounts/settings', { token: tokens.admin })).status, 403);
    assert.equal((await call('GET', '/api/accounts/complaints', { token: tokens.admin })).status, 403);
    const reads = await Promise.all(Array.from({ length: 4 }, () =>
      call('GET', '/api/accounts/settings', { token: tokens.staff })));
    for (const settings of reads) {
      assert.equal(settings.status, 200);
      assert.equal(settings.data.key, 'global');
      assert.equal(settings.data._id, reads[0].data._id);
    }

    const allowed = await call('PUT', '/api/accounts/settings', {
      token: tokens.staff, json: { feePaymentInfo: 'Pay at the Accounts counter, 10:00–16:00', note: 'Accounts update' }
    });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
    assert.equal(allowed.data.feePaymentInfo, 'Pay at the Accounts counter, 10:00–16:00');
    const denied = await call('PUT', '/api/accounts/settings', {
      token: tokens.staff, json: { maxLateFine: 500 }
    });
    assert.equal(denied.status, 403);
    assert.match(denied.data.message, /Not permitted/i);
    // Permitted by the College Admin but not a real institution setting: the
    // request must be refused instead of reporting a no-op as success.
    const unsupported = await call('PUT', '/api/accounts/settings', {
      token: tokens.staff, json: { lateFinePerDay: 50 }
    });
    assert.equal(unsupported.status, 400, JSON.stringify(unsupported.data));
    assert.match(unsupported.data.message, /Not an editable setting/i);
    const fresh = await call('GET', '/api/accounts/settings', { token: tokens.staff });
    assert.equal(fresh.data.feePaymentInfo, allowed.data.feePaymentInfo);
    assert.ok(!('lateFinePerDay' in fresh.data) || fresh.data.lateFinePerDay === 0);
    const audit = await AuditLog.findOne({ action: 'accounts-fee-settings' }).lean();
    assert.equal(audit.actingRole, 'accounts');
  });

  test('Accounts posts manual payment, verifies, grants concession/refund and routes complaints', async () => {
    const manual = await call('POST', '/api/accounts/payments', {
      token: tokens.staff, json: { rollno: 'ST1', amount: 4000, mode: 'UPI', reference: 'ACC-UPI-1' }
    });
    assert.equal(manual.status, 201, JSON.stringify(manual.data));
    assert.equal(manual.data.status, 'Success');

    const claim = await call('POST', '/api/fees/offline-claims', {
      token: tokens.student, json: { amount: 2000, mode: 'Bank transfer', reference: 'UTR-77' }
    });
    const verified = await call('PUT', `/api/accounts/payments/${claim.data._id}/verify`, {
      token: tokens.staff, json: { decision: 'Approve', note: 'Verified by Accounts' }
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));

    const concession = await call('POST', '/api/accounts/adjustments', {
      token: tokens.staff, json: { rollno: 'ST1', type: 'Concession', amount: 1000, reason: 'Approved scholarship' }
    });
    assert.equal(concession.status, 201, JSON.stringify(concession.data));
    const refund = await call('POST', '/api/accounts/adjustments', {
      token: tokens.staff, json: { rollno: 'ST1', type: 'Refund', amount: 500, reason: 'Excess payment' }
    });
    assert.equal(refund.status, 201, JSON.stringify(refund.data));

    const routed = await call('PUT', '/api/accounts/complaints/' + (await FeeComplaint.findOne({ reference: 'FC-1' }).lean())._id + '/route', {
      token: tokens.staff, json: { queue: 'Technical', verificationStatus: 'In verification' }
    });
    assert.equal(routed.status, 200, JSON.stringify(routed.data));
    assert.equal(routed.data.referenceNo, 'FC-1');
    assert.equal(routed.data.verification, 'In verification');
    const queue = await call('GET', '/api/accounts/complaints?queue=Technical', { token: tokens.staff });
    assert.equal(queue.data.length, 1);
    assert.equal((await AuditLog.countDocuments({ action: 'route-fee-complaint' })), 1);
  });

  test('re-routing keeps the verification state, and a closed complaint cannot be reopened', async () => {
    const complaint = await FeeComplaint.findOne({ reference: 'FC-1' }).lean();
    const rerouted = await call('PUT', `/api/accounts/complaints/${complaint._id}/route`, {
      token: tokens.staff, json: { queue: 'Accounts' }
    });
    assert.equal(rerouted.status, 200, JSON.stringify(rerouted.data));
    assert.equal(rerouted.data.verification, 'In verification', 'a route without a new verification state keeps the old one');
    assert.equal(rerouted.data.status, 'In review');

    const closed = await call('PUT', `/api/fees/complaints/${complaint._id}`, {
      token: tokens.admin, json: { status: 'Resolved', response: 'Verification completed' }
    });
    assert.equal(closed.status, 200, JSON.stringify(closed.data));
    const before = await AuditLog.countDocuments({ action: 'route-fee-complaint' });
    const again = await call('PUT', `/api/accounts/complaints/${complaint._id}/route`, {
      token: tokens.staff, json: { queue: 'Technical', status: 'In review' }
    });
    assert.equal(again.status, 409, 'a resolved complaint must not be silently reopened');
    assert.equal((await AuditLog.countDocuments({ action: 'route-fee-complaint' })), before);
    const stored = await FeeComplaint.findById(complaint._id).lean();
    assert.equal(stored.status, 'Resolved');
    assert.equal(stored.queue, 'Accounts');
  });

  test('approved exam session and designated Exam Cell actions; internal marks stay with faculty', async () => {
    const session = await call('POST', '/api/admin/authority/exam-sessions', {
      token: tokens.admin,
      json: { sessionId: 'EXM-1', name: 'Odd Semester', academicYear: '2026-27', semesterId: SEM, courseId: 'CSE', approvedBy: 'Dean' }
    });
    assert.equal(session.status, 200, JSON.stringify(session.data));
    assert.equal(session.data.approvedBy, 'Dean');
    assert.equal(session.data.enteredBy, 'admin');
    assert.equal((await ExamSession.findOne({ sessionId: 'EXM-1' }).lean()).status, 'Published');

    const access = await call('POST', '/api/admin/authority/exam-cell-access', {
      token: tokens.admin, json: { identifier: 'staff', name: 'Accounts & Exam Staff', appointmentRef: 'APPT-EC-9' }
    });
    assert.equal(access.status, 201, JSON.stringify(access.data));
    const login = await call('POST', '/api/auth/login', { json: { usertype: 'admin', username: 'staff', password: 'pass1234' } });
    tokens.staff = login.data.token;
    assert.ok(login.data.user.roles.some((r) => r.role === 'examCell'));

    const deniedFinal = await call('POST', '/api/exam-authority/results/finalize/' + SEM, { token: tokens.admin, json: {} });
    assert.equal(deniedFinal.status, 403);
    const allowedFinal = await call('POST', '/api/exam-authority/results/finalize/' + SEM, { token: tokens.staff, json: {} });
    assert.equal(allowedFinal.status, 200, JSON.stringify(allowedFinal.data));
    const finalAudit = await AuditLog.findOne({ action: 'finalize-results' }).lean();
    assert.equal(finalAudit.actingRole, 'examCell');

    const deniedInternal = await call('PUT', '/api/faculty-authority/marks/DBMS', {
      token: tokens.admin, json: { entries: [{ rollno: 'ST1', scores: { internal: 24 } }] }
    });
    assert.equal(deniedInternal.status, 403);
    const internal = await call('PUT', '/api/faculty-authority/marks/DBMS', {
      token: tokens.faculty, json: { entries: [{ rollno: 'ST1', scores: { internal: 24 } }] }
    });
    assert.equal(internal.status, 200, JSON.stringify(internal.data));
  });

  test('document download complaint has reference + verification and is resolved by Exam Cell', async () => {
    const raised = await call('POST', '/api/student/document-complaints', {
      token: tokens.student, json: { kind: 'admitCard', sessionId: 'EXM-1', semesterId: SEM, description: 'Admit card PDF shows a blank page' }
    });
    assert.equal(raised.status, 201, JSON.stringify(raised.data));
    assert.match(raised.data.reference, /^DOC-/);
    assert.equal(raised.data.verification, 'Not checked');
    const list = await call('GET', '/api/document-complaints', { token: tokens.student });
    assert.equal(list.data.length, 1);
    assert.equal((await call('PUT', `/api/document-complaints/${raised.data._id}/decide`, { token: tokens.admin, json: { status: 'Resolved' } })).status, 403);
    const resolved = await call('PUT', `/api/document-complaints/${raised.data._id}/decide`, {
      token: tokens.staff, json: { status: 'Resolved', response: 'PDF regenerated', verificationStatus: 'Verified' }
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
    assert.equal(resolved.data.verification, 'Verified');
    const audit = await AuditLog.findOne({ action: 'decide-document-complaint' }).lean();
    assert.equal(audit.actingRole, 'examCell');
  });
});

// Student enrolment: CSV preview counts + row reasons, duplicate-safe retry,
// roll verification, placement, authority-backed transfer/promotion with
// effective dates and preserved historical records.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Batch } = await import('../../src/models/Batch.js');
const { default: ProgrammeApproval } = await import('../../src/models/ProgrammeApproval.js');
const { default: ImportBatch } = await import('../../src/models/ImportBatch.js');
const { default: PromotionDecision } = await import('../../src/models/PromotionDecision.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');
const { default: FeePayment } = await import('../../src/models/FeePayment.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: ProfileChangeRequest } = await import('../../src/models/ProfileChangeRequest.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_enrolment_${Date.now()}`;
let server;
let base;
let adminToken;
const OLD = 'CSE-S3';
const NEW = 'CSE-S4';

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

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Admin.create({ username: 'admin', name: 'College Admin', password, collegeId: 'COL-ENR' });
  // The programme belongs to the admin's college (a course without collegeId is MAIN).
  await Course.create({ courseId: 'CSE', name: 'Computer Science', collegeId: 'COL-ENR' });
  await Semester.create([
    { semesterId: OLD, name: 'Semester 3', courseId: 'CSE' },
    { semesterId: NEW, name: 'Semester 4', courseId: 'CSE' }
  ]);
  const approval = await ProgrammeApproval.create({
    collegeId: 'COL-ENR', departmentId: 'CSE', code: 'BTECH-CSE', name: 'B.Tech CSE',
    syllabusVersion: '2026', effectiveTerm: '2026-27', status: 'Approved'
  });
  await Batch.create({ batchId: 'CSE-2025-29', collegeId: 'COL-ENR', departmentId: 'CSE', programmeApprovalId: String(approval._id) });
  // The students belong to the admin's college COL-ENR (their batch is a
  // COL-ENR batch). Without it they defaulted to MAIN, and the COL-ENR admin
  // could only decide their profile correction because reviews were not
  // limited to a college (second audit, HA3).
  await Student.create([
    { rollno: 'EXIST-1', name: 'Already Here', password, courseId: 'CSE', semesterId: OLD, section: 'A', labGroup: 'A1', batchId: 'CSE-2025-29', programmeApprovalId: String(approval._id), collegeId: 'COL-ENR' },
    { rollno: 'PROMO-1', name: 'Promote Me', password, courseId: 'CSE', semesterId: OLD, section: 'A', labGroup: 'A2', batchId: 'CSE-2025-29', collegeId: 'COL-ENR' }
  ]);
  await Attendance.create({ facultyId: 'FT1', rollno: 'PROMO-1', semesterId: OLD, subjectId: 'DBMS', attendanceDate: new Date('2026-09-01'), status: 'Present' });
  await ResultPublication.create({ semesterId: OLD, scope: 'final', rows: [{ rollno: 'PROMO-1', subjectId: 'DBMS', subjectName: 'DBMS', marks: 78, max: 100, percentage: 78, grade: 'A', passed: true }] });
  await FeePayment.create({ rollno: 'PROMO-1', semesterId: OLD, courseId: 'CSE', amount: 4000, mode: 'UPI', status: 'Success', receiptNo: 'RC-OLD-1' });
  const promoUser = await Student.findOne({ rollno: 'PROMO-1' }).lean();
  await ProfileChangeRequest.create({
    reference: 'PCR-ENR-1', userId: promoUser._id, role: 'student', identifier: 'PROMO-1',
    name: 'Promote Me', field: 'name', currentValue: 'Promote Me',
    requestedValue: 'Promote Me Kumar', reason: 'Name as per school certificate',
    documents: [{ name: 'certificate.pdf', file: '/uploads/certificate.pdf', size: 10, mimeType: 'application/pdf' }],
    status: 'pending'
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await call('POST', '/api/auth/login', { json: { usertype: 'admin', username: 'admin', password: 'pass1234' } });
  assert.equal(login.status, 200);
  adminToken = login.data.token;
  const approvalDoc = await ProgrammeApproval.findOne({ code: 'BTECH-CSE' }).lean();
  globalThis.approvalId = String(approvalDoc._id);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

const makeRows = () => [
  { row: 1, rollno: 'NEW-1', name: 'New One', courseId: 'CSE', semesterId: OLD, section: 'A', labGroup: 'A2', batchId: 'CSE-2025-29', programmeApprovalId: String(globalThis.approvalId) },
  { row: 2, rollno: 'EXIST-1', name: 'Already Here', courseId: 'CSE', semesterId: OLD },
  { row: 3, rollno: 'BAD-1', name: 'Bad Course', courseId: 'UNKNOWN', semesterId: OLD },
  { row: 4, rollno: 'NEW-1', name: 'Duplicate In File', courseId: 'CSE', semesterId: OLD },
  { row: 5, rollno: '', name: 'No Roll', courseId: 'CSE', semesterId: OLD }
];

describe('Student enrolment & record management', () => {
  test('bulk promotion preserves repeated-semester and section-transfer history on retry', async () => {
    const password = await bcrypt.hash('pass1234', 4);
    await Student.create({
      rollno: 'HISTORY-ONLY', name: 'History fixture', password,
      courseId: 'CSE', semesterId: OLD, section: 'HISTORY',
      admissionBatch: '2025-29',
      semesterHistory: [
        { semesterId: OLD, section: 'A', academicYear: '2024-25', until: new Date('2025-01-01'), decisionRef: 'REPEAT-OLD' },
        { semesterId: OLD, section: 'B', academicYear: '2025-26', until: new Date('2026-01-01'), decisionRef: 'TRANSFER-OLD' }
      ]
    });
    const body = { fromSemesterId: OLD, toSemesterId: NEW, section: 'HISTORY' };
    const promoted = await call('POST', '/api/students/promote', { token: adminToken, json: body });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.data));
    assert.equal(promoted.data.promoted, 1);
    const row = await Student.findOne({ rollno: 'HISTORY-ONLY' }).lean();
    assert.equal(row.semesterHistory.length, 3);
    assert.deepEqual(row.semesterHistory.slice(0, 2).map((h) => h.decisionRef), ['REPEAT-OLD', 'TRANSFER-OLD']);
    assert.equal(row.admissionBatch, '2025-29');
    const retry = await call('POST', '/api/students/promote', { token: adminToken, json: body });
    assert.equal(retry.data.promoted, 0);
    assert.equal((await Student.findOne({ rollno: 'HISTORY-ONLY' }).lean()).semesterHistory.length, 3);
  });
  test('preview shows valid/duplicate/invalid counts with row numbers and reasons', async () => {
    const res = await call('POST', '/api/admin/enrolments/preview', { token: adminToken, json: { rows: makeRows() } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.counts.total, 5);
    assert.equal(res.data.counts.valid, 1);
    assert.equal(res.data.counts.duplicate, 2);
    assert.equal(res.data.counts.invalid, 2);
    const byRow = Object.fromEntries(res.data.rows.map((r) => [r.row, r]));
    assert.match(byRow[2].reason, /already imported/i);
    assert.match(byRow[3].reason, /unknown programme/i);
    assert.match(byRow[4].reason, /duplicate/i);
    assert.match(byRow[5].reason, /missing roll number/i);
    assert.equal(await Student.countDocuments({ rollno: 'NEW-1' }), 0, 'preview did not write');
    const denied = await call('POST', '/api/admin/enrolments/preview', { json: { rows: makeRows() } });
    assert.equal(denied.status, 401);
  });

  test('import records only valid rows with reasons; corrected retry is duplicate-safe', async () => {
    const imported = await call('POST', '/api/admin/enrolments/import', {
      token: adminToken, json: { rows: makeRows(), fileName: 'admission.xlsx', defaultPassword: 'student123' }
    });
    assert.equal(imported.status, 201, JSON.stringify(imported.data));
    assert.equal(imported.data.created, 1);
    assert.equal(imported.data.rejected, 4);
    assert.deepEqual(imported.data.rejectedDetails.map((r) => r.row), [2, 3, 4, 5]);
    assert.ok(imported.data.rejectedDetails.every((r) => r.reason));
    const batch = await ImportBatch.findOne({ fileName: 'admission.xlsx' }).lean();
    assert.equal(batch.rejectedRows.length, 4);
    assert.equal(batch.rejectedRows[0].row, 2);
    assert.equal(batch.acceptedRows, 1);

    const retry = await call('POST', '/api/admin/enrolments/import', {
      token: adminToken, json: { rows: makeRows(), fileName: 'admission-retry.xlsx' }
    });
    assert.equal(retry.data.created, 0);
    assert.equal(await Student.countDocuments({ rollno: 'NEW-1' }), 1);
  });

  test('roll verification and section / lab-group placement are recorded', async () => {
    const good = await call('GET', '/api/admin/enrolments/verify/NEW-1', { token: adminToken });
    assert.equal(good.data.valid, true);
    assert.equal(good.data.student.section, 'A');
    const bad = await call('GET', '/api/admin/enrolments/verify/BAD-1', { token: adminToken });
    assert.equal(bad.data.valid, false);
    assert.match(bad.data.reasons.join(' '), /No enrolment record/i);

    const placed = await call('PUT', '/api/admin/enrolments/NEW-1/placement', {
      token: adminToken, json: { section: 'B', labGroup: 'B2', authority: 'College Admin', note: 'Seat reallocation' }
    });
    assert.equal(placed.status, 200);
    assert.equal(placed.data.labGroup, 'B2');
    assert.equal(Object.hasOwn(placed.data, 'password'), false);
    assert.equal((await AuditLog.countDocuments({ action: 'enrolment-placement' })), 1);
  });

  test('same-semester promotion is rejected without creating a decision or changing history', async () => {
    const before = await Student.findOne({ rollno: 'PROMO-1' }).lean();
    const decisions = await PromotionDecision.countDocuments();
    const response = await call('POST', '/api/admin/enrolments/promotion-decision', {
      token: adminToken,
      json: { fromSemesterId: OLD, toSemesterId: OLD, effectiveDate: '2026-07-01', authorityRef: 'SAME-SEMESTER' }
    });
    assert.equal(response.status, 400);
    assert.equal(await PromotionDecision.countDocuments(), decisions);
    assert.deepEqual((await Student.findOne({ rollno: 'PROMO-1' }).lean()).semesterHistory, before.semesterHistory);
    const legacy = await PromotionDecision.create({
      // The admin's own college (the model default is MAIN).
      reference: 'LEGACY-SAME-SEMESTER', collegeId: 'COL-ENR', fromSemesterId: OLD, toSemesterId: OLD,
      effectiveDate: new Date('2026-07-01'), authorityRef: 'LEGACY-AUTH',
      decision: 'Approved', status: 'Pending'
    });
    const applied = await call('POST', '/api/admin/enrolments/promotion-apply', {
      token: adminToken, json: { decisionId: String(legacy._id) }
    });
    assert.equal(applied.status, 409);
    assert.equal((await PromotionDecision.findById(legacy._id).lean()).status, 'Pending');
    assert.deepEqual((await Student.findOne({ rollno: 'PROMO-1' }).lean()).semesterHistory, before.semesterHistory);
  });

  test('designated promotion decision is applied by admin from the effective date', async () => {
    const decision = await call('POST', '/api/admin/enrolments/promotion-decision', {
      token: adminToken,
      json: {
        fromSemesterId: OLD, toSemesterId: NEW, section: 'A',
        effectiveDate: '2026-07-01', authorityRef: 'ACAD-BOARD-2026-14',
        decidedBy: 'Dean of Academics', note: 'Annual promotion'
      }
    });
    assert.equal(decision.status, 201, JSON.stringify(decision.data));
    assert.equal(decision.data.status, 'Pending');
    const badDecision = await call('POST', '/api/admin/enrolments/promotion-decision', {
      token: adminToken, json: { fromSemesterId: OLD, toSemesterId: NEW, effectiveDate: '2026-07-01', decision: 'Approved' }
    });
    assert.equal(badDecision.status, 400, 'authority reference required');

    const applied = await call('POST', '/api/admin/enrolments/promotion-apply', {
      token: adminToken, json: { decisionId: decision.data._id }
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.data));
    assert.equal(applied.data.appliedCount, 2);
    const student = await Student.findOne({ rollno: 'PROMO-1' }).lean();
    assert.equal(student.semesterId, NEW);
    const history = student.semesterHistory.find((h) => h.semesterId === OLD);
    assert.equal(history.decisionRef, decision.data.reference);
    assert.equal((await PromotionDecision.findById(decision.data._id).lean()).authorityRef, 'ACAD-BOARD-2026-14');
    assert.equal(history.decidedBy, 'Dean of Academics');
    assert.equal(new Date(history.effectiveDate).toISOString().slice(0, 10), '2026-07-01');

    const repeat = await call('POST', '/api/admin/enrolments/promotion-apply', {
      token: adminToken, json: { decisionId: decision.data._id }
    });
    assert.match(repeat.data.message, /Already applied/i);
    assert.equal((await PromotionDecision.findById(decision.data._id).lean()).appliedCount, 2);
    assert.equal((await AuditLog.countDocuments({ action: 'apply-promotion' })), 1);
  });

  test('approved transfer has an effective date and keeps the account active', async () => {
    const res = await call('POST', '/api/admin/enrolments/NEW-1/transfer', {
      token: adminToken,
      json: { semesterId: 'CSE-S4', section: 'A', labGroup: 'A1', effectiveDate: '2026-08-15', authorityRef: 'TRF-2026-08', decidedBy: 'HOD CSE' }
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(Object.hasOwn(res.data.student, 'password'), false);
    const student = await Student.findOne({ rollno: 'NEW-1' }).lean();
    assert.equal(student.semesterId, 'CSE-S4');
    assert.equal(student.accountStatus, 'Active');
    assert.ok(student.semesterHistory.some((h) => h.decisionRef === 'TRF-2026-08'));
    assert.equal((await AuditLog.countDocuments({ action: 'enrolment-transfer' })), 1);
  });

  test('old attendance, results and receipts remain accessible after promotion', async () => {
    const res = await call('GET', '/api/admin/enrolments/history/PROMO-1', { token: adminToken });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.ok(res.data.accessibleSemesters.includes(OLD));
    assert.equal(res.data.historicalRecords.attendance, 1);
    assert.equal(res.data.historicalRecords.results, 1);
    assert.equal(res.data.historicalRecords.receipts, 1);
    const oldResult = await call('GET', '/api/results/me', { token: (await call('POST', '/api/auth/login', { json: { usertype: 'student', username: 'PROMO-1', password: 'pass1234' } })).data.token });
    assert.ok(oldResult.data.results.some((r) => r.semesterId === OLD));
  });

  test('official profile correction shows values/reason/document, is verified, decided and visible to the student', async () => {
    const listed = await call('GET', '/api/admin/enrolments/profile-corrections', { token: adminToken });
    assert.equal(listed.status, 200);
    const row = listed.data.find((r) => r.reference === 'PCR-ENR-1');
    assert.equal(row.currentValue, 'Promote Me');
    assert.equal(row.proposedValue, 'Promote Me Kumar');
    assert.equal(row.reason, 'Name as per school certificate');
    assert.equal(row.documents.length, 1);
    assert.equal((await Student.findOne({ rollno: 'PROMO-1' }).lean()).name, 'Promote Me', 'unchanged before decision');

    const verified = await call('POST', '/api/admin/enrolments/profile-corrections/' + row._id + '/verify', {
      token: adminToken, json: { note: 'Matched with certificate', authority: 'College Admin' }
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));
    assert.equal(verified.data.verified, true);

    const decided = await call('PUT', '/api/profile-requests/' + row._id + '/review', {
      token: adminToken, json: { status: 'approved', authority: 'College Admin', reviewNote: 'Verified with certificate' }
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.data));
    assert.equal(decided.data.status, 'approved');
    assert.equal((await Student.findOne({ rollno: 'PROMO-1' }).lean()).name, 'Promote Me Kumar');
    const audit = await AuditLog.findOne({ action: 'profile-correction-approved', entityId: 'PCR-ENR-1' }).lean();
    assert.equal(audit.decisionBy, 'College Admin');
    assert.equal(audit.enteredBy, 'admin');

    const studentLogin = await call('POST', '/api/auth/login', { json: { usertype: 'student', username: 'PROMO-1', password: 'pass1234' } });
    const mine = await call('GET', '/api/student/requests', { token: studentLogin.data.token });
    const mineRow = mine.data.find((r) => r.reference === 'PCR-ENR-1');
    assert.ok(mineRow);
    assert.equal(mineRow.status, 'approved');
  });
});

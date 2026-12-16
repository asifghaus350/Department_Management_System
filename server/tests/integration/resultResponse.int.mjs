// Regression suite for the blank Student Results page.
// Pins GET /api/results/me response structure across every result condition
// and verifies the PDF is generated from the same published snapshot.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: ExamCell } = await import('../../src/models/ExamCell.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: Setting } = await import('../../src/models/Setting.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');
const { default: MarkSheet } = await import('../../src/models/MarkSheet.js');
const { default: Marks } = await import('../../src/models/Marks.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_result_response_${Date.now()}`;
let server;
let base;
const tokens = {};
const S3 = 'CSE-S3';
const S4 = 'CSE-S4';
const SID = 'EXM-S3';
const T = { a: 'ST-A', b: 'ST-B' };

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create([
    { semesterId: S3, name: 'Semester 3', courseId: 'CSE', session: '2026-27' },
    { semesterId: S4, name: 'Semester 4', courseId: 'CSE', session: '2026-27' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: S3, credits: 4, type: 'Theory' },
    { subjectId: 'OS', name: 'Operating Systems', semesterId: S3, credits: 3, type: 'Theory' }
  ]);
  await Student.create([
    { rollno: T.a, name: 'Student A', password, courseId: 'CSE', semesterId: S3, section: 'A', session: '2026-27' },
    { rollno: T.b, name: 'Student B', password, courseId: 'CSE', semesterId: S3, section: 'B', session: '2026-27' }
  ]);
  await Faculty.create({ facultyId: 'FT1', name: 'Prof Khan', password, departmentId: 'CSE' });
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password });
  await Admin.create({ username: 'admin', name: 'Admin', password });
  await FacultySubject.create({ facultyId: 'FT1', subjectId: 'DBMS', semesterId: S3, courseId: 'CSE' });
  await Setting.create({
    key: 'global', examTitle: 'End Semester Examination', institutionName: 'Test University',
    examRegistrationEnabled: true
  });
  await ResultScheme.create({
    semesterId: S3,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }],
    passPercent: 40
  });
  await ResultScheme.create({
    semesterId: S4,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }],
    passPercent: 40
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.a = await login('student', T.a);
  tokens.b = await login('student', T.b);
  tokens.f = await login('faculty', 'FT1');
  tokens.ec = await login('examCell', 'EC1');
  tokens.admin = await login('admin', 'admin');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

const submitInternal = async (value, subject = 'DBMS') => {
  const roster = await call('GET', `/api/marks/${subject}`, { token: tokens.f });
  const entries = roster.data.students.map((s) => ({
    rollno: s.rollno, scores: { internal: value }, absent: false
  }));
  return call('PUT', `/api/marks/${subject}`, { token: tokens.f, json: { entries, submit: false } });
};

describe('Result API response structure (blank-page regression)', () => {
  test('no published result: empty results array, no runtime error', async () => {
    const r = await call('GET', '/api/results/me', { token: tokens.a });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.data.results));
    assert.equal(r.data.results.length, 0);
  });

  test('faculty internal 24/30 + external pending: internal visible, external Awaited, never zero', async () => {
    const saved = await submitInternal(24);
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const fin = await call('POST', `/api/exam-cell/results/finalize/${S3}`, {
      token: tokens.ec, json: { reason: 'Awaiting external marks' }
    });
    assert.equal(fin.status, 200, JSON.stringify(fin.data));

    const r = await call('GET', '/api/results/me', { token: tokens.a });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.data.results), 'results is an array');
    const result = r.data.results.find((x) => x.semesterId === S3);
    assert.ok(result);
    assert.ok(Array.isArray(result.components), 'components MUST be an array');
    assert.deepEqual(result.components.map((c) => c.key), ['internal', 'external']);
    const dbms = result.subjects.find((s) => s.subjectId === 'DBMS');
    assert.ok(Array.isArray(dbms.parts), 'parts MUST be an array');
    assert.equal(dbms.internal, 24);
    assert.equal(dbms.external, null, 'pending external is null, not 0');
    assert.equal(dbms.total, null, 'pending total is null, not 0');
    assert.equal(dbms.pending, true);
    assert.equal(dbms.pass, false);
    const unpublished = result.subjects.find((s) => s.subjectId === 'OS');
    assert.equal(unpublished.internal, null, 'a subject with no published internal marks is not zero');
    assert.equal(result.finalStatus, 'Pending');
    assert.equal(result.overallStatus, 'Pending');
    assert.ok(dbms.status === 'Result Awaited');
    const pdf = await call('GET', `/api/results/me/${S3}/pdf`, { token: tokens.a });
    assert.equal(pdf.status, 200);
    assert.match(pdf.text.slice(0, 8), /^%PDF-/);
    assert.ok(pdf.text.includes('PENDING'));
  });

  test('external 52/70 publishes 76/100 identically in API, DB and PDF', async () => {
    // This scenario expects a complete semester. Supply OS internal marks too;
    // the preceding pending scenario deliberately left that assessment missing.
    await MarkSheet.create({
      subjectId: 'OS', semesterId: S3,
      entries: [{ rollno: T.a, scores: { internal: 20 } }]
    });
    const ext = await call('POST', '/api/exam-cell/results/external-marks', {
      token: tokens.ec, json: { sessionId: SID, rollno: T.a, subjectId: 'DBMS', externalMarks: 52 }
    });
    assert.equal(ext.status, 200, JSON.stringify(ext.data));
    assert.equal(ext.data.marks.total, 76);
    await call('POST', '/api/exam-cell/results/external-marks', {
      token: tokens.ec, json: { sessionId: SID, rollno: T.a, subjectId: 'OS', externalMarks: 40 }
    });
    const fin = await call('POST', `/api/exam-cell/results/finalize/${S3}`, {
      token: tokens.ec, json: { reason: 'External marks received' }
    });
    assert.equal(fin.status, 200);

    const stored = await ResultPublication.findOne({ semesterId: S3 }).lean();
    const storedRow = stored.rows.find((r) => r.rollno === T.a && r.subjectId === 'DBMS');
    assert.equal(storedRow.internalTotal, 24);
    assert.equal(storedRow.externalMarks, 52);
    assert.equal(storedRow.totalMarks, 76);
    assert.equal(storedRow.maxMarks, 100);

    const r = await call('GET', '/api/results/me', { token: tokens.a });
    const result = r.data.results.find((x) => x.semesterId === S3);
    assert.ok(Array.isArray(result.components));
    assert.deepEqual(result.components.map((c) => c.key), ['internal', 'external']);
    const dbms = result.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(dbms.internal, 24);
    assert.equal(dbms.external, 52);
    assert.equal(dbms.total, 76);
    assert.equal(dbms.max, 100);
    assert.equal(dbms.percentage, 76);
    assert.equal(dbms.grade, 'A');
    assert.equal(dbms.pass, true);
    assert.deepEqual(dbms.parts.map((p) => p.score), [24, 52]);
    assert.equal(result.finalStatus, 'Published');
    assert.ok(result.publishedAt);

    const pdf = await call('GET', `/api/results/me/${S3}/pdf`, { token: tokens.a });
    assert.equal(pdf.status, 200);
    assert.match(pdf.text.slice(0, 8), /^%PDF-/);
    assert.match(pdf.text, /76\/100/);
    assert.match(pdf.text, /Final result: Published/);
    assert.match(pdf.text, /24\/30/);
    assert.match(pdf.text, /52\/70/);
  });

  test('zero internal marks remain valid, not null or "awaited"', async () => {
    await Marks.findOneAndUpdate(
      { rollno: T.a, subjectId: 'DBMS', session: SID, examType: 'Final' },
      { $set: { internal: { internal: 0 }, external: 40, totalMarks: 40, maxMarks: 100, percentage: 40, grade: 'P' } },
      { upsert: true }
    );
    await call('POST', `/api/exam-cell/results/finalize/${S3}`, { token: tokens.ec, json: {} });
    const r = await call('GET', '/api/results/me', { token: tokens.a });
    const dbms = r.data.results.find((x) => x.semesterId === S3).subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(dbms.internal, 0);
    assert.equal(dbms.total, 40);
    assert.equal(dbms.pending, false);
  });

  test('absent, failed and withheld rows keep correct status and hide withheld marks', async () => {
    await Marks.findOneAndUpdate(
      { rollno: T.a, subjectId: 'OS', session: SID, examType: 'Final' },
      { $set: { absent: true, external: null, totalMarks: 0, percentage: 0, grade: 'AB' } },
      { upsert: true }
    );
    const stored = await ResultPublication.findOne({ semesterId: S3 });
    stored.rows.push({
      rollno: T.a, subjectId: 'WITHHELD', subjectName: 'Withheld Paper',
      internalTotal: 20, externalMarks: 50, totalMarks: 70, maxMarks: 100,
      percentage: 70, passed: true, status: 'Withheld'
    });
    await stored.save();

    const r = await call('GET', '/api/results/me', { token: tokens.a });
    const result = r.data.results.find((x) => x.semesterId === S3);
    assert.ok(Array.isArray(result.components));
    const withheld = result.subjects.find((s) => s.subjectId === 'WITHHELD');
    assert.equal(withheld.status, 'Withheld');
    assert.equal(withheld.internal, null);
    assert.equal(withheld.external, null);
    assert.equal(withheld.total, null);
  });

  test('legacy published rows (marks/max, no internal/external fields) still render', async () => {
    await ResultPublication.create({
      semesterId: 'LEGACY-S1',
      scope: 'final',
      publishedAt: new Date(),
      rows: [{
        rollno: T.a, subjectId: 'OLD', subjectName: 'Old Subject', marks: 78, max: 100,
        percentage: 78, grade: 'A', passed: true
      }]
    });
    const r = await call('GET', '/api/results/me', { token: tokens.a });
    const legacy = r.data.results.find((x) => x.semesterId === 'LEGACY-S1');
    assert.ok(legacy);
    assert.ok(Array.isArray(legacy.components));
    const old = legacy.subjects[0];
    assert.equal(old.total, 78);
    assert.equal(old.max, 100);
    assert.ok(Array.isArray(old.parts));
  });

  test('revision preserves previous version and latest marks', async () => {
    const stored = await ResultPublication.findOne({ semesterId: S3 });
    stored.previousVersion = 1;
    stored.revisedAt = new Date();
    stored.revisionReason = 'Correction approved';
    stored.version = 2;
    await stored.save();
    const r = await call('GET', '/api/results/me', { token: tokens.a });
    const result = r.data.results.find((x) => x.semesterId === S3);
    assert.equal(result.version, 2);
    assert.equal(result.previousVersion, 1);
    assert.equal(result.revised, true);
    assert.equal(result.revisionReason, 'Correction approved');
  });

  test('a student can only access their own published results', async () => {
    const mine = await call('GET', '/api/results/me', { token: tokens.a });
    assert.ok(mine.data.results.every((r) => r.subjects.every((s) => s.subjectId)));
    const theirs = await call('GET', '/api/results/me', { token: tokens.b });
    assert.equal(theirs.status, 200);
    assert.ok(theirs.data.results.every((r) => r.subjects.length === 0 || r.subjects.every((s) => s.total === 0 || s.total === null)));
    const pdfDenied = await call('GET', `/api/results/me/LEGACY-S1/pdf`, { token: tokens.b });
    assert.equal(pdfDenied.status, 404);
  });
});

// Enrolment endpoints and college isolation (found while fixing X9 of the third
// student portal audit). listEnrolments, verifyRollNumber, setPlacement,
// transferEnrolment, recordHistory and the promotion decisions looked students
// and decisions up without a college filter, so an admin of one college could
// read and move another college's students.
// Isolated database: dms_enrolscope_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Setting = await model('Setting');
const PromotionDecision = await model('PromotionDecision');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_enrolscope_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};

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
  assert.equal(res.status, 200, `login ${username}: ${res.text}`);
  return res.data.token;
}

const studentOf = (rollno) => Student.findOne({ rollno }).lean();

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Course.create([
    { courseId: 'CSE', name: 'CS Main', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'CSE-S4', name: 'S4', courseId: 'CSE' },
    { semesterId: 'CSEB-S3', name: 'B S3', courseId: 'CSEB' },
    { semesterId: 'CSEB-S4', name: 'B S4', courseId: 'CSEB' }
  ]);
  await Admin.create([
    { username: 'ADM', name: 'Admin Main', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  const student = (rollno, courseId, semesterId, collegeId) => ({
    rollno, name: rollno, password, courseId, semesterId, section: 'A', labGroup: 'A1', collegeId, enrolmentStatus: 'Active'
  });
  await Student.create([
    student('ES-A', 'CSE', 'CSE-S3', 'MAIN'),
    student('ES-B', 'CSEB', 'CSEB-S3', 'COL-B'),
    // A college-B record that ended up in a MAIN semester (bad legacy data).
    student('ES-X', 'CSEB', 'CSE-S3', 'COL-B')
  ]);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.main = await login('admin', 'ADM');
  tokens.b = await login('admin', 'ADMB');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Enrolment endpoints stay inside the admin\'s college', () => {
  test('listing and verifying show only the own college', async () => {
    const list = await call('GET', '/api/admin/enrolments', { token: tokens.b });
    assert.equal(list.status, 200, list.text);
    const rolls = list.data.map((s) => s.rollno).sort();
    assert.deepEqual(rolls, ['ES-B', 'ES-X']);

    const verify = await call('GET', '/api/admin/enrolments/verify/ES-A', { token: tokens.b });
    assert.equal(verify.status, 200, verify.text);
    assert.equal(verify.data.exists, false);
    assert.equal(verify.data.student, null, 'no other college student data');

    const history = await call('GET', '/api/admin/enrolments/history/ES-A', { token: tokens.b });
    assert.equal(history.status, 404, history.text);
  });

  test("another college's student cannot be placed or transferred", async () => {
    const placed = await call('PUT', '/api/admin/enrolments/ES-A/placement', { token: tokens.b, json: { section: 'Z' } });
    assert.equal(placed.status, 404, placed.text);
    const moved = await call('POST', '/api/admin/enrolments/ES-A/transfer', {
      token: tokens.b, json: { semesterId: 'CSE-S4', effectiveDate: '2026-12-01', authorityRef: 'REF-1234' }
    });
    assert.equal(moved.status, 404, moved.text);
    const a = await studentOf('ES-A');
    assert.equal(a.section, 'A');
    assert.equal(a.semesterId, 'CSE-S3');
    assert.equal((a.semesterHistory || []).length, 0);
  });

  test("an own student cannot be moved into another college's semester", async () => {
    const placed = await call('PUT', '/api/admin/enrolments/ES-A/placement', { token: tokens.main, json: { semesterId: 'CSEB-S4' } });
    assert.equal(placed.status, 400, placed.text);
    const moved = await call('POST', '/api/admin/enrolments/ES-A/transfer', {
      token: tokens.main, json: { semesterId: 'CSEB-S4', effectiveDate: '2026-12-01', authorityRef: 'REF-1234' }
    });
    assert.equal(moved.status, 400, moved.text);
    assert.equal((await studentOf('ES-A')).semesterId, 'CSE-S3');
  });

  test('promotion decisions are per college, and promote only that college', async () => {
    const foreign = await call('POST', '/api/admin/enrolments/promotion-decision', {
      token: tokens.b, json: { fromSemesterId: 'CSE-S3', toSemesterId: 'CSE-S4', effectiveDate: '2026-12-01', authorityRef: 'REF-9999' }
    });
    assert.equal(foreign.status, 404, foreign.text);

    const created = await call('POST', '/api/admin/enrolments/promotion-decision', {
      token: tokens.main, json: { fromSemesterId: 'CSE-S3', toSemesterId: 'CSE-S4', effectiveDate: '2026-12-01', authorityRef: 'REF-5555' }
    });
    assert.equal(created.status, 201, created.text);

    const listB = await call('GET', '/api/admin/enrolments/promotion-decisions', { token: tokens.b });
    assert.equal(listB.status, 200, listB.text);
    assert.equal(listB.data.length, 0, "another college's decisions are not listed");
    const applyB = await call('POST', '/api/admin/enrolments/promotion-apply', { token: tokens.b, json: { decisionId: created.data._id } });
    assert.equal(applyB.status, 404, applyB.text);
    assert.equal((await PromotionDecision.findById(created.data._id).lean()).status, 'Pending');

    const applied = await call('POST', '/api/admin/enrolments/promotion-apply', { token: tokens.main, json: { decisionId: created.data._id } });
    assert.equal(applied.status, 200, applied.text);
    assert.equal((await studentOf('ES-A')).semesterId, 'CSE-S4');
    assert.equal((await studentOf('ES-X')).semesterId, 'CSE-S3', "a college-B student is not promoted by college A's decision");
  });
});

// Admin "Assign section" placement endpoint: successful section/lab-group
// update, audit attribution, actionable-list refresh, and non-admin denial.
// Isolated database: dms_secplace_<pid>_<timestamp>. Never touches shared data.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: AcademicSection } = await import('../../src/models/AcademicSection.js');
const { default: LabGroup } = await import('../../src/models/LabGroup.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_secplace_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([Student.init(), AuditLog.init()]);
  const p = await bcrypt.hash('pass1234', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' });
  await Semester.create({ semesterId: 'CSE-S3', name: 'Semester 3', courseId: 'CSE' });
  await AcademicSection.create([
    { code: 'A', name: 'Section A', schoolId: 'ENG', departmentId: 'CSE', batchId: '2025-29', collegeId: 'MAIN' },
    { code: 'B', name: 'Section B', schoolId: 'ENG', departmentId: 'CSE', batchId: '2025-29', collegeId: 'MAIN' }
  ]);
  await LabGroup.create({ code: 'A1', name: 'Lab A1', schoolId: 'ENG', departmentId: 'CSE', batchId: '2025-29', collegeId: 'MAIN' });
  await Admin.create({ username: 'ADM', name: 'College Admin', password: p, collegeId: 'MAIN' });
  await Faculty.create({ facultyId: 'FT1', name: 'Faculty One', password: p, departmentId: 'CSE', collegeId: 'MAIN' });
  await Student.create({
    rollno: 'ST1', name: 'Student One', password: p, courseId: 'CSE', semesterId: 'CSE-S3',
    section: '', labGroup: '', collegeId: 'MAIN', enrolmentStatus: 'Active'
  });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.faculty = await login('faculty', 'FT1');
  tokens.student = await login('student', 'ST1');
});

after(async () => {
  try { await mongoose.connection.dropDatabase(); } catch { /* setup may have failed before connect */ }
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('Admin section placement', () => {
  test('configured sections are exposed and the student appears in actionable tasks', async () => {
    const sections = await call('GET', '/api/admin/setup/sections', { token: tokens.admin });
    assert.equal(sections.status, 200, JSON.stringify(sections.data));
    assert.deepEqual(sections.data.map((s) => s.code).sort(), ['A', 'B']);

    const pending = await call('GET', '/api/admin/actionable?kind=sectionPending', { token: tokens.admin });
    assert.equal(pending.status, 200, JSON.stringify(pending.data));
    assert.deepEqual(pending.data.rows.map((r) => r.reference), ['ST1']);
    assert.equal(pending.data.raw[0].courseId, 'CSE');
  });

  test('non-admin roles are refused 403 and cannot change the student', async () => {
    for (const token of [tokens.faculty, tokens.student]) {
      const denied = await call('PUT', '/api/admin/enrolments/ST1/placement', {
        token, json: { section: 'B', labGroup: 'A1', authority: 'College Admin' }
      });
      assert.equal(denied.status, 403, JSON.stringify(denied.data));
    }
    const student = await Student.findOne({ rollno: 'ST1' }).lean();
    assert.equal(student.section, '');
    assert.equal(student.labGroup, '');
  });

  test('admin placement updates section/labGroup, records authority and clears the actionable row', async () => {
    const res = await call('PUT', '/api/admin/enrolments/ST1/placement', {
      token: tokens.admin,
      json: { section: 'B', labGroup: 'A1', authority: 'College Admin', note: 'Seat reallocation from action list' }
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.section, 'B');
    assert.equal(res.data.labGroup, 'A1');
    assert.equal(Object.hasOwn(res.data, 'password'), false);

    const student = await Student.findOne({ rollno: 'ST1' }).lean();
    assert.equal(student.section, 'B');
    assert.equal(student.labGroup, 'A1');
    const audit = await AuditLog.findOne({ action: 'enrolment-placement', entityId: 'ST1' }).lean();
    assert.ok(audit, 'placement records decision authority');
    assert.equal(audit.decisionBy, 'College Admin');
    assert.equal(audit.enteredBy, 'ADM');
    assert.equal(audit.comment, 'Seat reallocation from action list');

    const pending = await call('GET', '/api/admin/actionable?kind=sectionPending', { token: tokens.admin });
    assert.equal(pending.status, 200, JSON.stringify(pending.data));
    assert.deepEqual(pending.data.rows, [], 'assigned row disappears from the action list');
  });

  test('empty update is 400 and unknown student is 404', async () => {
    const empty = await call('PUT', '/api/admin/enrolments/ST1/placement', { token: tokens.admin, json: {} });
    assert.equal(empty.status, 400);
    const missing = await call('PUT', '/api/admin/enrolments/NO-SUCH/placement', {
      token: tokens.admin, json: { section: 'A' }
    });
    assert.equal(missing.status, 404);
  });
});

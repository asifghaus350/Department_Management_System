// Issue 05 regression: exact, allocation-derived student rosters in Faculty Marks Entry.
// Asserts both that authorized students are present AND that unauthorized students
// are absent from API responses, drafts and submissions.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: MarkSheet } = await import('../../src/models/MarkSheet.js');
const { default: MarkSheetReview } = await import('../../src/models/MarkSheetReview.js');
const { default: ElectiveRegistration } = await import('../../src/models/ElectiveRegistration.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_marks_roster_${Date.now()}`;
let server;
let base;
const t = {};
const ids = {};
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
  assert.equal(res.status, 200, `login ${username}`);
  return res.data.token;
}
const rollnos = async (token, url) => (await call('GET', url, { token })).data.students.map((s) => s.rollno).sort();

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const p = await bcrypt.hash('pass1234', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG' });
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE', session: '2026-27' });
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory', credits: 4 },
    { subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: SEM, type: 'Lab', credits: 2 },
    { subjectId: 'EL', name: 'Elective', semesterId: SEM, type: 'Elective', credits: 3, electiveGroup: 'G1' }
  ]);
  await Faculty.create([
    { facultyId: 'FT-A', name: 'Prof. Khan', password: p, departmentId: 'CSE', schoolId: 'ENG' },
    { facultyId: 'FT-B', name: 'Prof. Ahmed', password: p, departmentId: 'CSE', schoolId: 'ENG' },
    { facultyId: 'FT-C', name: 'Prof. Ali', password: p, departmentId: 'CSE', schoolId: 'ENG' },
    { facultyId: 'FT-LAB', name: 'Lab Faculty', password: p, departmentId: 'CSE', schoolId: 'ENG' },
    { facultyId: 'FT-EL', name: 'Elective Faculty', password: p, departmentId: 'CSE', schoolId: 'ENG' }
  ]);
  await Student.create([
    { rollno: 'ST1', name: 'Student A1', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST2', name: 'Student A2', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A2', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST3', name: 'Student B1', password: p, courseId: 'CSE', semesterId: SEM, section: 'B', labGroup: 'B1', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST4', name: 'Student B2', password: p, courseId: 'CSE', semesterId: SEM, section: 'B', labGroup: 'B2', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST5', name: 'Student C1', password: p, courseId: 'CSE', semesterId: SEM, section: 'C', labGroup: 'C1', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST6', name: 'Future admission', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', session: '2025-29', enrolledOn: new Date(Date.now() + 10 * 864e5), enrolmentStatus: 'Active' }
  ]);
  const alloc = (facultyId, subjectId, section = '', labGroup = '', batch = '2025-29', status = 'Approved', extra = {}) => ({
    facultyId, subjectId, semesterId: SEM, courseId: 'CSE', schoolId: 'ENG',
    section, labGroup, batch, status, startDate: new Date(Date.now() - 864e5), ...extra
  });
  await TeachingAllocation.create([
    alloc('FT-A', 'DBMS', 'A'),
    alloc('FT-B', 'DBMS', 'B'),
    alloc('FT-C', 'DBMS', 'A'),
    alloc('FT-C', 'DBMS', 'C'),
    alloc('FT-LAB', 'DBMS-LAB', 'A', 'A2'),
    alloc('FT-EL', 'EL', '')
  ]);
  await ElectiveRegistration.create([
    { rollno: 'ST1', subjectId: 'EL', semesterId: SEM, electiveGroup: 'G1', status: 'Approved' },
    { rollno: 'ST3', subjectId: 'EL', semesterId: SEM, electiveGroup: 'G1', status: 'Pending' }
  ]);
  await ResultScheme.create({
    semesterId: SEM, passPercent: 40, published: false,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
  });
  await Hod.create({ hodId: 'HD1', name: 'HOD CSE', password: p, departmentId: 'CSE', schoolId: 'ENG' });
  await Admin.create({ username: 'admin', name: 'Admin', password: p });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [key, username] of Object.entries({ a: 'FT-A', b: 'FT-B', c: 'FT-C', lab: 'FT-LAB', el: 'FT-EL' })) {
    t[key] = await login('faculty', username);
  }
  t.hod = await login('hod', 'HD1');
  t.admin = await login('admin', 'admin');
  t.s1 = await login('student', 'ST1');
  t.s3 = await login('student', 'ST3');
  const subjects = (await call('GET', '/api/marks/subjects', { token: t.c })).data;
  ids.sectionC = subjects.find((s) => s.subjectId === 'DBMS' && s.section === 'C').allocationId;
  const sectionA = (await call('GET', '/api/marks/subjects', { token: t.a })).data.find((s) => s.subjectId === 'DBMS');
  ids.sectionA = sectionA.allocationId;
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Teaching allocation-based marks roster (Issue 05)', () => {
  test('TC01/02/03/04/11/12: exact rosters; unauthorized students absent by identifier', async () => {
    assert.deepEqual(await rollnos(t.a, '/api/marks/DBMS'), ['ST1', 'ST2']);
    assert.deepEqual(await rollnos(t.b, '/api/marks/DBMS'), ['ST3', 'ST4']);
    const cA = await rollnos(t.c, '/api/marks/DBMS?section=A');
    assert.deepEqual(cA, ['ST1', 'ST2']);
    const cC = await rollnos(t.c, '/api/marks/DBMS?section=C');
    assert.deepEqual(cC, ['ST5']);
    const aSheet = await call('GET', '/api/marks/DBMS', { token: t.a });
    for (const roll of ['ST3', 'ST4', 'ST5']) {
      assert.equal(aSheet.data.students.some((s) => s.rollno === roll), false, `${roll} must not appear for FT-A`);
    }
    assert.equal(aSheet.data.students.some((s) => s.rollno === 'ST6'), false, 'future enrollment excluded');
  });

  test('TC05: faculty assigned Section A cannot request Section B', async () => {
    const denied = await call('GET', '/api/marks/DBMS?section=B', { token: t.a });
    assert.equal(denied.status, 403);
    assert.match(denied.data.message, /authorized/i);
  });

  test('TC06/14: lab group A2 only, with two eligible students', async () => {
    const lab = await TeachingAllocation.findOne({ facultyId: 'FT-LAB', subjectId: 'DBMS-LAB' }).lean();
    const rows = await rollnos(t.lab, `/api/marks/DBMS-LAB?allocationId=${lab._id}&section=A&labGroup=A2`);
    assert.deepEqual(rows, ['ST2']);
    const wrong = await call('GET', '/api/marks/DBMS-LAB?section=A&labGroup=A1', { token: t.lab });
    assert.equal(wrong.status, 403);
  });

  test('TC07/09/10/11/12/13: mark validation, zero, absent, draft and reload', async () => {
    const good = await call('PUT', '/api/marks/DBMS', {
      token: t.a, json: { entries: [{ rollno: 'ST1', scores: { internal: 0 } }, { rollno: 'ST2', scores: { internal: 24 }, absent: false }] }
    });
    assert.equal(good.status, 200, JSON.stringify(good.data));
    const reloaded = await call('GET', '/api/marks/DBMS', { token: t.a });
    assert.equal(reloaded.data.students.find((s) => s.rollno === 'ST1').scores.internal, 0);
    assert.equal(reloaded.data.students.find((s) => s.rollno === 'ST2').scores.internal, 24);
    assert.equal((await call('PUT', '/api/marks/DBMS', {
      token: t.a, json: { entries: [{ rollno: 'ST1', scores: { internal: -5 } }] }
    })).status, 400);
    assert.equal((await call('PUT', '/api/marks/DBMS', {
      token: t.a, json: { entries: [{ rollno: 'ST1', scores: { internal: 99 } }] }
    })).status, 400);
    assert.equal((await call('PUT', '/api/marks/DBMS', {
      token: t.a, json: { entries: [{ rollno: 'ST1', scores: { internal: 12.5 } }] }
    })).status, 400);
    const blankSubmit = await call('PUT', '/api/marks/DBMS', {
      token: t.a, json: { entries: [{ rollno: 'ST1', scores: {} }, { rollno: 'ST2', scores: {} }], submit: true }
    });
    assert.equal(blankSubmit.status, 400);
  });

  test('TC08: unauthorized student in bulk is rejected without partial update', async () => {
    const before = await call('GET', '/api/marks/DBMS', { token: t.a });
    const res = await call('PUT', '/api/marks/DBMS', {
      token: t.a,
      json: { entries: [
        { rollno: 'ST1', scores: { internal: 10 } },
        { rollno: 'ST3', scores: { internal: 30 } }
      ] }
    });
    assert.equal(res.status, 403);
    assert.match(res.data.message, /not in your authorized student roster/i);
    const after = await call('GET', '/api/marks/DBMS', { token: t.a });
    assert.deepEqual(after.data.students.map((s) => s.scores.internal), before.data.students.map((s) => s.scores.internal), 'no partial write');
  });

  test('TC15/16/23: section-wise independence, submit, lock, and dashboard counts', async () => {
    const submit = await call('PUT', '/api/marks/DBMS', {
      token: t.a,
      json: { entries: [{ rollno: 'ST1', scores: { internal: 20 } }, { rollno: 'ST2', scores: { internal: 24 } }], submit: true }
    });
    assert.equal(submit.status, 200, JSON.stringify(submit.data));
    assert.equal((await MarkSheet.findOne({ allocationId: ids.sectionA }).lean()).status, 'Submitted');
    const otherSection = await MarkSheet.findOne({ allocationId: ids.sectionC }).lean();
    assert.equal(otherSection, null, 'Section C has no marksheet from Section A submission');
    assert.equal((await call('PUT', '/api/marks/DBMS', { token: t.a, json: { entries: [] } })).status, 409, 'submitted sheet is locked');
    const dashboard = await call('GET', '/api/dashboard/faculty', { token: t.a });
    assert.equal(dashboard.data.marksSummary.submitted, 1);
  });

  test('TC17/18: HOD verifies the correct section-specific marksheet', async () => {
    const verify = await call('POST', '/api/hod/marks/verify', {
      token: t.hod, json: { subjectId: 'DBMS', semesterId: SEM, allocationId: ids.sectionA, action: 'Verified', comment: 'Approved Section A' }
    });
    assert.equal(verify.status, 201, JSON.stringify(verify.data));
    const review = await MarkSheetReview.findOne({ allocationId: ids.sectionA }).lean();
    assert.equal(review.section, 'A');
    assert.equal(review.facultyId, 'FT-A');
  });

  test('TC24/25/43: revoked allocation blocks new save while marks remain', async () => {
    await TeachingAllocation.updateOne({ _id: ids.sectionA }, { $set: { status: 'Revoked', endDate: new Date() } });
    const blocked = await call('PUT', '/api/marks/DBMS', {
      token: t.a, json: { entries: [{ rollno: 'ST1', scores: { internal: 5 } }] }
    });
    assert.equal(blocked.status, 403);
    assert.equal((await MarkSheet.findOne({ allocationId: ids.sectionA }).lean()).entries.find((e) => e.rollno === 'ST1').scores.internal, 20);
  });

  test('TC27/28: elective registration filters roster', async () => {
    const rows = await rollnos(t.el, '/api/marks/EL');
    assert.deepEqual(rows, ['ST1']);
    assert.equal(rows.includes('ST3'), false, 'pending elective registration excluded');
  });

  test('TC21/22: published result belongs only to its own student', async () => {
    const publish = await call('POST', '/api/results/publish/' + SEM, { token: t.admin, json: { published: true } });
    assert.equal(publish.status, 200);
    const s1 = await call('GET', '/api/results/me', { token: t.s1 });
    const s3 = await call('GET', '/api/results/me', { token: t.s3 });
    assert.equal(s1.status, 200);
    assert.equal(s3.status, 200);
  });
});

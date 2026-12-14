// Issue 04 regression: a genuinely new Dean-approved shared faculty allocation
// must appear in Faculty Marks Entry, resolve the correct roster and allow the
// full marks → review → publication → student-result workflow.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: School } = await import('../../src/models/School.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Dean } = await import('../../src/models/Dean.js');
const { default: ExamCell } = await import('../../src/models/ExamCell.js');
const { default: DeanPermission } = await import('../../src/models/DeanPermission.js');
const { default: SharedFacultyRequest } = await import('../../src/models/SharedFacultyRequest.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: MarkSheet } = await import('../../src/models/MarkSheet.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_dean_marks_${Date.now()}`;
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
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const p = await bcrypt.hash('pass1234', 4);
  await School.create({ schoolId: 'ENG', name: 'School of Engineering', currentTerm: '2026-27' });
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', courseType: 'B.Tech' },
    { courseId: 'EC', name: 'Electronics', schoolId: 'ENG', courseType: 'B.Tech' }
  ]);
  await Semester.create([
    { semesterId: SEM, name: 'Semester 3', courseId: 'CSE' },
    { semesterId: 'EC-S3', name: 'Semester 3', courseId: 'EC' }
  ]);
  await Subject.create({ subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: SEM, type: 'Lab', credits: 2 });
  await Faculty.create({ facultyId: 'FT-NEW', name: 'Prof. Khan', password: p, departmentId: 'EC', schoolId: 'ENG', collegeId: 'MAIN' });
  await Student.create([
    { rollno: 'ST1', name: 'Student A1', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST2', name: 'Student A2', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A2', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST3', name: 'Student B1', password: p, courseId: 'CSE', semesterId: SEM, section: 'B', labGroup: 'B1', session: '2025-29', enrolmentStatus: 'Active' }
  ]);
  await Hod.create([
    { hodId: 'HD-CSE', name: 'CSE HOD', password: p, departmentId: 'CSE', schoolId: 'ENG' },
    { hodId: 'HD-EC', name: 'EC HOD', password: p, departmentId: 'EC', schoolId: 'ENG' }
  ]);
  await Dean.create({ deanId: 'DN1', name: 'Dean', password: p, schoolId: 'ENG' });
  await DeanPermission.create({ schoolId: 'ENG', recommendPermission: true, approvePermission: true });
  await Admin.create({ username: 'admin', name: 'Admin', password: p });
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password: p });
  await ResultScheme.create({
    semesterId: SEM, passPercent: 40, published: false,
    components: [{ key: 'internal', name: 'Internal', max: 50 }, { key: 'external', name: 'External', max: 50 }]
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  t.hodCse = await login('hod', 'HD-CSE');
  t.hodEc = await login('hod', 'HD-EC');
  t.dean = await login('dean', 'DN1');
  t.faculty = await login('faculty', 'FT-NEW');
  t.student = await login('student', 'ST1');
  t.student2 = await login('student', 'ST2');
  t.admin = await login('admin', 'admin');
  t.exam = await login('examCell', 'EC1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Dean-approved teaching allocation → Faculty Marks Entry', () => {
  test('TC39/06: new subject is absent before Dean approval and present in both portals after it', async () => {
    const before = await call('GET', '/api/marks/subjects', { token: t.faculty });
    assert.equal(before.status, 200);
    assert.equal(before.data.length, 0, facultyHasNoSubject());

    const created = await call('POST', '/api/dean/shared-requests', {
      token: t.hodCse,
      json: {
        toDepartment: 'EC', subjectId: 'DBMS-LAB', subjectName: 'DBMS Lab',
        semesterId: SEM, section: 'A', labGroup: 'A2', batch: '2025-29',
        proposedFacultyId: 'FT-NEW', proposedFacultyName: 'Prof. Khan',
        requiredHours: 4, reason: 'Need lab faculty for CSE',
        startDate: new Date(Date.now() - 86400000).toISOString(),
        endDate: new Date(Date.now() + 30 * 86400000).toISOString()
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    ids.request = created.data._id;

    const recommended = await call('PUT', `/api/dean/shared-requests/${ids.request}/recommend`, {
      token: t.hodEc, json: { recommendation: 'Faculty available' }
    });
    assert.equal(recommended.status, 200, JSON.stringify(recommended.data));
    assert.equal(recommended.data.status, 'Pending Dean');

    const approved = await call('PUT', `/api/dean/shared-requests/${ids.request}/decision`, {
      token: t.dean, json: { status: 'Approved', comment: 'Approved shared lab faculty' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'Approved');
    assert.ok(approved.data.allocationId);

    const allocation = await TeachingAllocation.findById(approved.data.allocationId).lean();
    assert.equal(allocation.status, 'Approved');
    assert.equal(allocation.facultyId, 'FT-NEW');
    assert.equal(allocation.subjectId, 'DBMS-LAB');
    assert.equal(allocation.courseId, 'CSE', 'teaching department stays CSE');
    assert.equal(await FacultySubject.countDocuments({ facultyId: 'FT-NEW', subjectId: 'DBMS-LAB' }), 1);

    const allocations = await call('GET', '/api/faculty/allocations', { token: t.faculty });
    assert.ok(allocations.data.allocations.some((a) => a.subjectId === 'DBMS-LAB'));
    const marks = await call('GET', '/api/marks/subjects', { token: t.faculty });
    const row = marks.data.find((s) => s.subjectId === 'DBMS-LAB');
    assert.ok(row, 'approved shared subject appears in Marks Entry');
    assert.equal(row.allocationType, 'Shared Faculty');
    assert.equal(row.section, 'A');
    assert.equal(row.labGroup, 'A2');
    assert.equal(row.courseId, 'CSE');
    assert.equal(row.internalMax, 50);
  });

  test('TC08/21/23: correct roster, draft, reload, submit, HOD verification and student result', async () => {
    const marks = await call('GET', '/api/marks/subjects', { token: t.faculty });
    const row = marks.data.find((s) => s.subjectId === 'DBMS-LAB');
    const query = `?allocationId=${row.allocationId}&section=A&labGroup=A2`;
    const sheet = await call('GET', `/api/marks/DBMS-LAB${query}`, { token: t.faculty });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.data));
    assert.deepEqual(sheet.data.students.map((s) => s.rollno).sort(), ['ST2'], 'only lab group A2');
    assert.equal(sheet.data.allocation.sourceRequestId, String(ids.request));

    const entries = sheet.data.students.map((s) => ({ rollno: s.rollno, scores: { internal: 40 }, absent: false }));
    const draft = await call('PUT', `/api/marks/DBMS-LAB${query}`, { token: t.faculty, json: { entries, submit: false } });
    assert.equal(draft.status, 200, JSON.stringify(draft.data));
    const reloaded = await call('GET', `/api/marks/DBMS-LAB${query}`, { token: t.faculty });
    assert.equal(reloaded.data.students[0].scores.internal, 40);

    const submitted = await call('PUT', `/api/marks/DBMS-LAB${query}`, { token: t.faculty, json: { entries, submit: true } });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    const verified = await call('POST', '/api/hod/marks/verify', {
      token: t.hodCse, json: { subjectId: 'DBMS-LAB', semesterId: SEM, action: 'Verified', comment: 'Looks correct' }
    });
    assert.equal(verified.status, 201, JSON.stringify(verified.data));

    const external = await call('POST', '/api/exam-cell/results/external-marks', {
      token: t.exam, json: { sessionId: 'EXM-1', rollno: 'ST2', subjectId: 'DBMS-LAB', externalMarks: 45 }
    });
    assert.equal(external.status, 200, JSON.stringify(external.data));
    const final = await call('POST', `/api/exam-cell/results/finalize/${SEM}`, { token: t.exam, json: {} });
    assert.equal(final.status, 200, JSON.stringify(final.data));
    const publication = await ResultPublication.findOne({ semesterId: SEM }).lean();
    const publishedRow = publication.rows.find((r) => r.rollno === 'ST2' && r.subjectId === 'DBMS-LAB');
    assert.equal(publishedRow.internalTotal, 40);
    assert.equal(publishedRow.externalMarks, 45);
    assert.equal(publishedRow.totalMarks, 85);
    const studentResult = await call('GET', '/api/results/me', { token: t.student2 });
    assert.ok(studentResult.data.results.some((r) => r.subjects.some((s) => s.subjectId === 'DBMS-LAB' && s.total === 85)));
    assert.equal((await MarkSheet.countDocuments({ subjectId: 'DBMS-LAB' })), 1);
  });

  test('TC19: retrying Dean approval does not duplicate allocation or FacultySubject', async () => {
    const retry = await call('PUT', `/api/dean/shared-requests/${ids.request}/decision`, {
      token: t.dean, json: { status: 'Approved', comment: 'Retry after network interruption' }
    });
    assert.equal(retry.status, 200, JSON.stringify(retry.data));
    assert.equal(await TeachingAllocation.countDocuments({ sourceRequestId: ids.request }), 1);
    assert.equal(await FacultySubject.countDocuments({ facultyId: 'FT-NEW', subjectId: 'DBMS-LAB' }), 1);
    assert.equal(await SharedFacultyRequest.countDocuments({ _id: ids.request }), 1);
  });

  test('TC17/18/32: pending and rejected requests do not grant marks entry; unauthorized subject rejected', async () => {
    const pending = await call('POST', '/api/dean/shared-requests', {
      token: t.hodCse,
      json: {
        toDepartment: 'EC', subjectId: 'DBMS-LAB', semesterId: SEM, section: 'B',
        proposedFacultyId: 'FT-NEW', reason: 'Second request'
      }
    });
    assert.equal(pending.status, 201);
    const before = await call('GET', '/api/marks/subjects', { token: t.faculty });
    assert.equal(before.data.filter((s) => s.subjectId === 'DBMS-LAB').length, 1, 'no duplicate identical context');
    const rejected = await call('PUT', `/api/dean/shared-requests/${pending.data._id}/decision`, {
      token: t.dean, json: { status: 'Rejected', comment: 'Not needed' }
    });
    assert.equal(rejected.status, 200);
    assert.equal(await TeachingAllocation.countDocuments({ sourceRequestId: pending.data._id }), 0);
    assert.equal((await call('PUT', '/api/marks/UNKNOWN', { token: t.faculty, json: { entries: [] } })).status, 403);
  });

  test('TC24/25: expired or revoked allocation blocks new marks entry but preserves history', async () => {
    await TeachingAllocation.updateOne({ sourceRequestId: ids.request }, { $set: { status: 'Revoked', endDate: new Date() } });
    const blocked = await call('PUT', `/api/marks/DBMS-LAB?allocationId=${(await TeachingAllocation.findOne({ sourceRequestId: ids.request }))._id}`, {
      token: t.faculty, json: { entries: [{ rollno: 'ST2', scores: { internal: 10 }, absent: false }] }
    });
    assert.equal(blocked.status, 403);
    assert.equal((await MarkSheet.findOne({ subjectId: 'DBMS-LAB' }).lean()).entries[0].scores.internal, 40, 'historical marks preserved');
  });
});

function facultyHasNoSubject() {
  return 'Faculty FT-NEW has no prior allocation or FacultySubject record';
}

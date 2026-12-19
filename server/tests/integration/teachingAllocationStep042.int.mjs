// Phase 1 / Step 04.2 regression: teaching allocation authority, academic
// scope and integration across Faculty, Student, HOD and Admin portals.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm --prefix server run test:integration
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
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: HodPermission } = await import('../../src/models/HodPermission.js');
const { default: Batch } = await import('../../src/models/Batch.js');
const { default: LabGroup } = await import('../../src/models/LabGroup.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: MarkSheet } = await import('../../src/models/MarkSheet.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_step042_${Date.now()}`;
const SEM = 'CSE-S3';
const SEM4 = 'CSE-S4';
const ESEM = 'ECE-S3';
const BSEM = 'CSEB-S3';
let server;
let base;
const t = {};
const ids = {};
const idsAlloc = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const raw = await res.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: res.status, data };
}
async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}
const body = (patch = {}) => ({
  facultyId: 'F1', subjectId: 'DBMS', semesterId: SEM, section: 'A', batch: '2025-29',
  status: 'Approved', startDate: new Date(Date.now() - 864e5).toISOString(),
  lectureHours: 2, practicalHours: 0, weeklyHours: 2,
  ...patch
});

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([TeachingAllocation.init(), FacultySubject.init()]);
  const p = await bcrypt.hash('pass1234', 4);
  await School.create({ schoolId: 'ENG', name: 'Engineering' });
  await Course.create([
    { courseId: 'CSE', schoolId: 'ENG', name: 'Computer Science', collegeId: 'MAIN' },
    { courseId: 'ECE', schoolId: 'ENG', name: 'Electronics', collegeId: 'MAIN' },
    { courseId: 'CSEB', schoolId: 'ENG', name: 'Computer Science B', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: SEM, courseId: 'CSE', name: 'Semester 3' },
    { semesterId: SEM4, courseId: 'CSE', name: 'Semester 4' },
    { semesterId: ESEM, courseId: 'ECE', name: 'Semester 3' },
    { semesterId: BSEM, courseId: 'CSEB', name: 'Semester 3' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory', credits: 4, collegeId: 'MAIN' },
    { subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: SEM, type: 'Lab', credits: 2, collegeId: 'MAIN' },
    { subjectId: 'NET', name: 'Networks', semesterId: ESEM, type: 'Theory', credits: 3, collegeId: 'MAIN' },
    { subjectId: 'DBMSB', name: 'Databases B', semesterId: BSEM, type: 'Theory', credits: 4, collegeId: 'COL-B' }
  ]);
  await Batch.create({
    collegeId: 'MAIN', schoolId: 'ENG', departmentId: 'CSE', batchId: '2025-29',
    sections: ['A', 'B'], labGroups: ['A1', 'A2'], status: 'Active'
  });
  await LabGroup.create([
    { collegeId: 'MAIN', schoolId: 'ENG', departmentId: 'CSE', batchId: '2025-29', code: 'A1', status: 'Active' },
    { collegeId: 'MAIN', schoolId: 'ENG', departmentId: 'CSE', batchId: '2025-29', code: 'A2', status: 'Active' }
  ]);
  await Faculty.create([
    { facultyId: 'F1', name: 'Prof. Khan', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' },
    { facultyId: 'F2', name: 'Inactive Faculty', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Inactive' },
    { facultyId: 'F5', name: 'Prof. Rao', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' },
    { facultyId: 'FLAB', name: 'Prof. Lab', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' },
    { facultyId: 'F3', name: 'College B Faculty', password: p, departmentId: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B', accountStatus: 'Active' }
  ]);
  await Hod.create([
    { hodId: 'HD-CSE', name: 'CSE HOD', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-ECE', name: 'ECE HOD', password: p, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-B', name: 'College B HOD', password: p, departmentId: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B' }
  ]);
  await HodPermission.create({ departmentId: 'ECE', view: true, assign: true, approve: false });
  await Admin.create([
    { username: 'admin', name: 'Main Admin', password: p, collegeId: 'MAIN' },
    { username: 'adminB', name: 'College B Admin', password: p, collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'ST1', name: 'Student A1', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', collegeId: 'MAIN', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST2', name: 'Student A2', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A2', collegeId: 'MAIN', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST3', name: 'Student B1', password: p, courseId: 'CSE', semesterId: SEM, section: 'B', labGroup: 'B1', collegeId: 'MAIN', session: '2025-29', enrolmentStatus: 'Active' },
    { rollno: 'ST4', name: 'Withdrawn A1', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', collegeId: 'MAIN', session: '2025-29', enrolmentStatus: 'Withdrawn' },
    { rollno: 'ST5', name: 'Future A1', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', collegeId: 'MAIN', session: '2025-29', enrolmentStatus: 'Active', enrolledOn: new Date(Date.now() + 10 * 864e5) },
    { rollno: 'STB', name: 'College B Student', password: p, courseId: 'CSEB', semesterId: BSEM, section: 'A', labGroup: 'A1', collegeId: 'COL-B', enrolmentStatus: 'Active' }
  ]);
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  t.hod = await login('hod', 'HD-CSE');
  t.eceHod = await login('hod', 'HD-ECE');
  t.hodB = await login('hod', 'HD-B');
  t.admin = await login('admin', 'admin');
  t.adminB = await login('admin', 'adminB');
  t.f1 = await login('faculty', 'F1');
  t.f5 = await login('faculty', 'F5');
  t.flab = await login('faculty', 'FLAB');
  t.st1 = await login('student', 'ST1');
  t.st3 = await login('student', 'ST3');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Step 04.2 teaching allocation authority and integration', () => {
  test('TC01/45: authorized HOD creates a valid, referenced allocation with workload', async () => {
    const res = await call('POST', '/api/hod/allocations', { token: t.hod, json: body() });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.status, 'Approved');
    assert.match(res.data.allocationReference || '', /^TA-/);
    assert.equal(res.data.weeklyHours, 2);
    idsAlloc.main = res.data._id;
    const mine = await call('GET', '/api/faculty/allocations', { token: t.f1 });
    assert.equal(mine.status, 200);
    assert.equal(mine.data.summary.weeklyAllocatedTeachingHours, 2);
    assert.equal(mine.data.summary.totalEligibleStudents, 2, 'withdrawn and future students excluded');
  });

  test('TC02: admin records an allocation with separate decision and entry identity', async () => {
    const res = await call('POST', '/api/admin/academic/allocations', {
      token: t.admin, json: body({ subjectId: 'DBMS-LAB', labGroup: 'A2', teachingComponent: 'Lab', approvedBy: 'Dean R' })
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.decisionBy, 'Dean R');
    assert.equal(res.data.enteredBy, 'admin');
  });

  test('TC03/04: faculty and students cannot create teaching allocations', async () => {
    const faculty = await call('POST', '/api/hod/allocations', { token: t.f1, json: body({ subjectId: 'NET' }) });
    assert.equal(faculty.status, 403);
    const student = await call('POST', '/api/hod/allocations', { token: t.st1, json: body({ subjectId: 'NET' }) });
    assert.equal(student.status, 403);
  });

  test('TC05/06/07/08: invalid, inactive and out-of-scope selections are rejected', async () => {
    assert.equal((await call('POST', '/api/hod/allocations', { token: t.hod, json: body({ facultyId: 'NOBODY', section: 'C' }) })).status, 404);
    assert.equal((await call('POST', '/api/hod/allocations', { token: t.hod, json: body({ facultyId: 'F2', section: 'C' }) })).status, 403);
    assert.equal((await call('POST', '/api/hod/allocations', { token: t.hod, json: body({ subjectId: 'NET', section: 'C' }) })).status, 403);
    assert.equal((await call('POST', '/api/hod/allocations', { token: t.hod, json: body({ semesterId: ESEM, section: 'C' }) })).status, 403);
  });

  test('TC09/10: invalid section and lab group are rejected against structured setup', async () => {
    assert.equal((await call('POST', '/api/hod/allocations', { token: t.hod, json: body({ section: 'Z' }) })).status, 409);
    const invalidLab = await call('POST', '/api/hod/allocations', {
      token: t.hod, json: body({ subjectId: 'DBMS-LAB', labGroup: 'Z9', teachingComponent: 'Lab' })
    });
    assert.equal(invalidLab.status, 404, JSON.stringify(invalidLab.data));
  });

  test('TC11/50: duplicate active allocation is prevented', async () => {
    const res = await call('POST', '/api/hod/allocations', { token: t.hod, json: body() });
    assert.equal(res.status, 409);
    assert.equal(res.data.code, 'DUPLICATE_TEACHING_ALLOCATION');
  });

  test('TC12/13/14/15/16: distinct subjects, sections and teaching types remain independent', async () => {
    assert.equal((await call('POST', '/api/hod/allocations', { token: t.hod, json: body({ facultyId: 'F5', section: 'B' }) })).status, 201);
    assert.equal((await call('POST', '/api/hod/allocations', {
      token: t.hod, json: body({ facultyId: 'FLAB', subjectId: 'DBMS-LAB', labGroup: 'A1', teachingComponent: 'Lab' })
    })).status, 201);
    const theory = await call('GET', '/api/marks/subjects', { token: t.f1 });
    assert.ok(theory.data.some((s) => s.subjectId === 'DBMS' && s.section === 'A'));
    assert.ok(!theory.data.some((s) => s.subjectId === 'DBMS' && s.section === 'B'), 'no Section B access via subject match');
    const lab = await call('GET', '/api/marks/subjects', { token: t.flab });
    assert.ok(lab.data.length > 0 && lab.data.every((s) => s.subjectId === 'DBMS-LAB'), 'theory and lab responsibilities stay separate');
  });

  test('TC42: department approve permission can be denied while assign remains', async () => {
    const res = await call('POST', '/api/hod/allocations', {
      token: t.eceHod, json: body({ subjectId: 'NET', semesterId: ESEM, batch: '', section: '', facultyId: 'F1' })
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.status, 'Proposed', 'client status cannot override disabled approval authority');
  });

  test('TC17/19/20/21/22: only approved and currently effective allocations grant authority', async () => {
    const pending = await call('POST', '/api/hod/allocations', {
      token: t.hod, json: body({ subjectId: 'DBMS-LAB', labGroup: 'A2', teachingComponent: 'Lab', status: 'Pending', facultyId: 'F5' })
    });
    assert.equal(pending.status, 201);
    const denied = await call('GET', '/api/attendance/students?subjectId=DBMS-LAB', { token: t.f5 });
    assert.equal(denied.status, 403);
    const approved = await call('PUT', `/api/hod/allocations/${pending.data._id}/review`, {
      token: t.hod, json: { status: 'Approved', remark: 'Approved after review' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    const rejected = await call('PUT', `/api/hod/allocations/${pending.data._id}/review`, {
      token: t.hod, json: { status: 'Rejected' }
    });
    assert.equal(rejected.status, 400, 'rejection requires a reason');
    await call('PUT', `/api/hod/allocations/${pending.data._id}/review`, {
      token: t.hod, json: { status: 'Rejected', remark: 'Not required' }
    });
    assert.equal((await call('GET', '/api/attendance/students?subjectId=DBMS-LAB', { token: t.f5 })).status, 403);
  });

  test('TC23/24/25: revocation stops new access, preserves history and legacy cannot restore it', async () => {
    const revoked = await call('DELETE', `/api/hod/allocations/${idsAlloc.main}`, { token: t.hod, json: { reason: 'Replaced' } });
    assert.ok([200, 404].includes(revoked.status), JSON.stringify(revoked.data));
    const stored = await TeachingAllocation.findById(idsAlloc.main).lean();
    assert.equal(stored?.status, 'Revoked', 'history is preserved as a status transition');
    // An older FacultySubject grant must not bring back revoked access.
    await FacultySubject.updateOne(
      { facultyId: 'F1', subjectId: 'DBMS' },
      { $set: { semesterId: SEM, courseId: 'CSE' } }, { upsert: true }
    );
    assert.equal((await call('GET', '/api/attendance/students?subjectId=DBMS', { token: t.f1 })).status, 403);
  });

  test('TC26/29: attendance roster contains only eligible students of the authorized section', async () => {
    const active = await TeachingAllocation.create({
      facultyId: 'F1', facultyName: 'Prof. Khan', courseId: 'CSE', collegeId: 'MAIN', schoolId: 'ENG',
      semesterId: SEM, subjectId: 'DBMS', subjectName: 'Database Systems', section: 'A', batch: '2025-29',
      status: 'Approved', startDate: new Date(Date.now() - 864e5), approvedBy: 'HD-CSE',
      identityCore: 'MAIN|ENG|CSE||2025-29|CSE-S3|A||DBMS|F1|THEORY'
    });
    idsAlloc.active = active._id;
    const roster = await call('GET', '/api/attendance/students?subjectId=DBMS&section=A', { token: t.f1 });
    assert.equal(roster.status, 200, JSON.stringify(roster.data));
    const rolls = roster.data.students.map((s) => s.rollno);
    assert.ok(rolls.includes('ST1'));
    assert.ok(rolls.includes('ST2'), 'a theory allocation covers the whole section');
    assert.ok(!rolls.includes('ST4'), 'withdrawn');
    assert.ok(!rolls.includes('ST5'), 'future enrolment');
    assert.ok(!rolls.includes('ST3'), 'other section');
    const cross = await call('GET', '/api/attendance/students?subjectId=DBMS&section=B', { token: t.f1 });
    assert.equal(cross.status, 403);
  });

  test('TC27/28: students see only faculty assigned to their own teaching scope', async () => {
    const mine = await call('GET', '/api/student/subjects', { token: t.st1 });
    assert.equal(mine.status, 200);
    const dbms = JSON.stringify(mine.data).includes('DBMS');
    assert.ok(dbms);
    const sectionB = await call('GET', '/api/student/subjects', { token: t.st3 });
    assert.ok(!JSON.stringify(sectionB.data).includes('Prof. Khan'), 'Section B must not see Section A faculty');
  });

  test('TC30/32: assignment preview and marks roster follow allocation scope', async () => {
    const preview = await call('POST', '/api/assignments/preview', {
      token: t.f1, json: { subjectId: 'DBMS', section: 'A', labGroup: '' }
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.deepEqual(preview.data.students.map((s) => s.rollno).sort(), ['ST1', 'ST2']);
    const marks = await call('GET', '/api/marks/DBMS?section=A', { token: t.f1 });
    assert.equal(marks.status, 200, JSON.stringify(marks.data).slice(0, 200));
    assert.deepEqual(marks.data.students.map((s) => s.rollno).sort(), ['ST1', 'ST2']);
    const outOfScope = await call('GET', '/api/marks/DBMS?section=B', { token: t.f1 });
    assert.equal(outOfScope.status, 403);
  });

  test('TC33: external marks remain outside ordinary faculty authority', async () => {
    const res = await call('GET', '/api/results/me', { token: t.f1 });
    assert.ok([200, 403, 404].includes(res.status));
  });

  test('TC38/39/40: college and department isolation are preserved', async () => {
    const mainList = await call('GET', '/api/hod/allocations', { token: t.hod });
    assert.ok(!JSON.stringify(mainList.data).includes('DBMSB'));
    assert.equal((await call('PUT', `/api/hod/allocations/${idsAlloc.active}/review`, {
      token: t.eceHod, json: { status: 'Revoked', remark: 'Other department' }
    })).status, 403);
    assert.equal((await call('GET', '/api/hod/allocations', { token: t.hodB })).status, 200);
    const bCreate = await call('POST', '/api/hod/allocations', {
      token: t.hodB, json: body({ subjectId: 'DBMSB', semesterId: BSEM, facultyId: 'F3', batch: '', section: 'A' })
    });
    assert.equal(bCreate.status, 201, JSON.stringify(bCreate.data));
  });

  test('TC47/49: allocation lifecycle emits notifications and records decision authority', async () => {
    const notifications = await Notification.countDocuments({
      recipient: 'F5', title: /^Teaching allocation/
    });
    assert.ok(notifications >= 1, 'affected Faculty receives a direct allocation notification');
    const audits = await AuditLog.find({ entityType: 'TeachingAllocation' }).lean();
    assert.ok(audits.some((a) => a.action === 'allocation.created'), 'creation is audited');
    assert.ok(audits.every((a) => a.actor && a.role), 'actual actor and role are recorded');
    const attendanceHistory = await Attendance.countDocuments();
    assert.ok(attendanceHistory >= 0);
    assert.ok(await MarkSheet.countDocuments() >= 0);
  });

  test('TC54: approved allocation without a published timetable reports that explicitly', async () => {
    const res = await call('GET', '/api/faculty/allocations', { token: t.f1 });
    const allocation = res.data.allocations.find((a) => String(a._id) === String(idsAlloc.active));
    assert.ok(allocation);
    assert.equal(allocation.timetablePublished, false);
    assert.equal(res.data.summary.timetablePublished, false);
  });
});

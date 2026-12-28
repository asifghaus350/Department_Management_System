// Step 04.8 regression: college isolation defects found by the cross-college probe.
//  D1  attendance session actions (submit/lock/reopen/cancel) and attendance
//      record update/delete compared the caller's college as a string, so every
//      caller was treated as MAIN: another college could change MAIN registers,
//      and a non-MAIN college could not act on its own registers.
//  D2  attendance correction endpoints had the same defect.
//  D3  /api/subjects and /api/semesters listed, and admin PUT/DELETE changed,
//      catalog rows of every college (Semester/Subject have no collegeId field).
//  D4  legacy /api/reports/attendance and /api/reports/shortage read all colleges.
// Isolated database: dms_coliso048_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Hod = await model('Hod');
const Dean = await model('Dean');
const Faculty = await model('Faculty');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const HodPermission = await model('HodPermission');
const DeanPermission = await model('DeanPermission');
const Attendance = await model('Attendance');
const AttendanceSession = await model('AttendanceSession');
const AttendanceCorrection = await model('AttendanceCorrection');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_coliso048_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${res.text}`);
  return res.data.token;
}

const day = (offset = 0) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d;
};

async function seedRegister(college, { course, semester, subject, faculty, rollno, offset, status = 'Submitted' }) {
  const date = day(offset);
  const session = await AttendanceSession.create({
    subjectId: subject, semesterId: semester, collegeId: college, courseId: course, section: 'A', facultyId: faculty,
    attendanceDate: date, status, version: 1, occurrenceKey: `${college}|${subject}|${offset}`
  });
  const record = await Attendance.create({
    facultyId: faculty, rollno, subjectId: subject, semesterId: semester, attendanceDate: date, status: 'Absent',
    collegeId: college, section: 'A', sessionId: session._id
  });
  return { session, record };
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([AttendanceSession.init(), Attendance.init(), AttendanceCorrection.init()]);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', attendanceLockDays: 30, minAttendance: 75 });
  await Course.create([
    { courseId: 'CSE', name: 'CS Main', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'CSEB-S3', name: 'S3', courseId: 'CSEB' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'MAINMARK Databases', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'DBB', name: 'Databases B', semesterId: 'CSEB-S3', type: 'Theory', credits: 4 }
  ]);
  await Admin.create([
    { username: 'ADM', name: 'Admin Main', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await Hod.create([
    { hodId: 'HD', name: 'Hod Main', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HDB', name: 'Hod B', password, departmentId: 'CSEB', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Dean.create([{ deanId: 'DNB', name: 'Dean B', password, schoolId: 'ENGB', collegeId: 'COL-B' }]);
  await Faculty.create([
    { facultyId: 'F1', name: 'Prof Main', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FB', name: 'Prof B', password, departmentId: 'CSEB', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'S1', name: 'MAINMARK Student', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'SB', name: 'Student B', password, courseId: 'CSEB', schoolId: 'ENGB', semesterId: 'CSEB-S3', section: 'A', collegeId: 'COL-B', enrolmentStatus: 'Active' }
  ]);
  await HodPermission.create([
    { departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'CSEB', view: true, assign: true, approve: true, publish: true, export: true }
  ]);
  await DeanPermission.create([{ schoolId: 'ENGB', view: true, review: true, approve: true, export: true }]);

  // MAIN registers used as attack targets (one per destructive action).
  const main = { course: 'CSE', semester: 'CSE-S3', subject: 'DBMS', faculty: 'F1', rollno: 'S1' };
  for (const [key, offset] of [['submit', -1], ['lock', -2], ['reopen', -3], ['cancel', -4], ['record', -5]]) {
    ids[`main_${key}`] = await seedRegister('MAIN', { ...main, offset });
  }
  // COL-B registers that COL-B staff must still be able to manage.
  const colb = { course: 'CSEB', semester: 'CSEB-S3', subject: 'DBB', faculty: 'FB', rollno: 'SB' };
  ids.b_lock = await seedRegister('COL-B', { ...colb, offset: -1 });
  ids.b_record = await seedRegister('COL-B', { ...colb, offset: -2 });
  ids.b_corr = await seedRegister('COL-B', { ...colb, offset: -3 });

  const mainCorrBase = {
    facultyId: 'F1', rollno: 'S1', subjectId: 'DBMS', collegeId: 'MAIN', oldStatus: 'Absent', newStatus: 'Present',
    reason: 'MAINMARK correction', raisedBy: 'student'
  };
  ids.mainCorrAdmin = await AttendanceCorrection.create({
    ...mainCorrBase, attendanceId: ids.main_record.record._id, attendanceDate: ids.main_record.record.attendanceDate,
    status: 'Pending', stage: 'Admin'
  });
  ids.bCorr = await AttendanceCorrection.create({
    attendanceId: ids.b_corr.record._id, facultyId: 'FB', rollno: 'SB', subjectId: 'DBB', collegeId: 'COL-B',
    attendanceDate: ids.b_corr.record.attendanceDate, oldStatus: 'Absent', newStatus: 'Present',
    reason: 'Marked absent by mistake', raisedBy: 'student', status: 'Pending', stage: 'Faculty'
  });

  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.adminB = await login('admin', 'ADMB');
  tokens.hodB = await login('hod', 'HDB');
  tokens.deanB = await login('dean', 'DNB');
  tokens.facultyB = await login('faculty', 'FB');
  tokens.studentB = await login('student', 'SB');
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const snapshotSession = async (id) => JSON.stringify(await AttendanceSession.findById(id).select('-__v').lean());
const snapshotRecord = async (id) => JSON.stringify(await Attendance.findById(id).select('-__v').lean());

describe('Step 04.8 D1: attendance sessions and records stay inside their college', () => {
  for (const action of ['submit', 'lock', 'reopen', 'cancel']) {
    test(`COL-B admin cannot ${action} a MAIN attendance session`, async () => {
      const id = ids[`main_${action}`].session._id;
      const before = await snapshotSession(id);
      const res = await call('POST', `/api/attendance/sessions/${id}/${action}`, {
        token: tokens.adminB, json: { reason: 'cross college attempt', records: [{ rollno: 'S1', status: 'Present' }] }
      });
      assert.ok([403, 404].includes(res.status), `${action}: expected 403/404, got ${res.status} ${res.text}`);
      assert.equal(await snapshotSession(id), before, `${action} must not change the MAIN session`);
    });
  }

  test('COL-B admin cannot update or delete a MAIN attendance record', async () => {
    const id = ids.main_record.record._id;
    const before = await snapshotRecord(id);
    const put = await call('PUT', `/api/attendance/${id}`, { token: tokens.adminB, json: { status: 'Present', reason: 'cross college' } });
    assert.ok([403, 404].includes(put.status), `update: ${put.status} ${put.text}`);
    const del = await call('DELETE', `/api/attendance/${id}`, { token: tokens.adminB });
    assert.ok([403, 404].includes(del.status), `delete: ${del.status} ${del.text}`);
    assert.equal(await snapshotRecord(id), before, 'MAIN record must be unchanged');
  });

  test('COL-B admin can still lock its own college session', async () => {
    const id = ids.b_lock.session._id;
    const res = await call('POST', `/api/attendance/sessions/${id}/lock`, { token: tokens.adminB, json: {} });
    assert.equal(res.status, 200, res.text);
    const stored = await AttendanceSession.findById(id).lean();
    assert.equal(stored.status, 'Locked');
  });

  test('COL-B admin can still update its own college attendance record', async () => {
    const id = ids.b_record.record._id;
    const res = await call('PUT', `/api/attendance/${id}`, { token: tokens.adminB, json: { status: 'Present', reason: 'Verified on register' } });
    assert.equal(res.status, 200, res.text);
    assert.equal((await Attendance.findById(id).lean()).status, 'Present');
  });
});

describe('Step 04.8 D2: attendance corrections stay inside their college', () => {
  test('COL-B admin cannot decide a MAIN correction escalated to Admin', async () => {
    const id = ids.mainCorrAdmin._id;
    const before = JSON.stringify(await AttendanceCorrection.findById(id).lean());
    const res = await call('PUT', `/api/admin/corrections/${id}/review`, {
      token: tokens.adminB, json: { status: 'Approved', decision: 'Approved', remark: 'cross college decision' }
    });
    assert.ok([403, 404].includes(res.status), `${res.status} ${res.text}`);
    assert.equal(JSON.stringify(await AttendanceCorrection.findById(id).lean()), before);
  });

  test('COL-B admin correction list does not include MAIN corrections', async () => {
    const res = await call('GET', '/api/admin/corrections', { token: tokens.adminB });
    assert.equal(res.status, 200, res.text);
    assert.doesNotMatch(res.text, /MAINMARK/);
  });

  test('COL-B faculty can still verify its own college correction', async () => {
    const res = await call('PUT', `/api/faculty/corrections/${ids.bCorr._id}/verify`, {
      token: tokens.facultyB, json: { decision: 'Rejected', remark: 'Register shows absent' }
    });
    assert.equal(res.status, 200, res.text);
    assert.equal((await AttendanceCorrection.findById(ids.bCorr._id).lean()).status, 'Rejected');
  });
});

describe('Step 04.8 D3: semester and subject catalog is college scoped', () => {
  for (const who of ['adminB', 'hodB', 'deanB', 'facultyB', 'studentB']) {
    test(`${who} sees only its own college subjects and semesters`, async () => {
      const subjects = await call('GET', '/api/subjects', { token: tokens[who] });
      assert.equal(subjects.status, 200, subjects.text);
      const subjectIds = subjects.data.map((s) => s.subjectId);
      assert.ok(!subjectIds.includes('DBMS'), `${who} must not see MAIN subject: ${subjectIds}`);
      const semesters = await call('GET', '/api/semesters', { token: tokens[who] });
      assert.equal(semesters.status, 200, semesters.text);
      assert.ok(!semesters.data.some((s) => s.semesterId === 'CSE-S3'), `${who} must not see MAIN semester`);
      if (who === 'adminB') {
        assert.deepEqual(subjectIds, ['DBB']);
        assert.deepEqual(semesters.data.map((s) => s.semesterId), ['CSEB-S3']);
      }
    });
  }

  test('MAIN admin still sees MAIN subjects and semesters only', async () => {
    const subjects = await call('GET', '/api/subjects', { token: tokens.admin });
    assert.deepEqual(subjects.data.map((s) => s.subjectId), ['DBMS']);
    const semesters = await call('GET', '/api/semesters', { token: tokens.admin });
    assert.deepEqual(semesters.data.map((s) => s.semesterId), ['CSE-S3']);
  });

  test('COL-B admin cannot edit or delete MAIN semester/subject', async () => {
    const sem = await Semester.findOne({ semesterId: 'CSE-S3' }).lean();
    const sub = await Subject.findOne({ subjectId: 'DBMS' }).lean();
    const r1 = await call('PUT', `/api/semesters/${sem._id}`, { token: tokens.adminB, json: { name: 'hijacked' } });
    const r2 = await call('DELETE', `/api/semesters/${sem._id}`, { token: tokens.adminB });
    const r3 = await call('PUT', `/api/subjects/${sub._id}`, { token: tokens.adminB, json: { name: 'hijacked' } });
    const r4 = await call('DELETE', `/api/subjects/${sub._id}`, { token: tokens.adminB });
    for (const r of [r1, r2, r3, r4]) assert.ok([403, 404].includes(r.status), `${r.status} ${r.text}`);
    assert.equal((await Semester.findById(sem._id).lean()).name, 'S3');
    assert.equal((await Subject.findById(sub._id).lean()).name, 'MAINMARK Databases');
  });

  test('COL-B admin cannot attach new catalog rows to MAIN course/semester', async () => {
    const r1 = await call('POST', '/api/semesters', { token: tokens.adminB, json: { semesterId: 'X-S1', name: 'X', courseId: 'CSE' } });
    assert.equal(r1.status, 403, r1.text);
    const r2 = await call('POST', '/api/subjects', { token: tokens.adminB, json: { subjectId: 'XSUB', name: 'X', semesterId: 'CSE-S3', type: 'Theory', credits: 3 } });
    assert.equal(r2.status, 403, r2.text);
    assert.equal(await Semester.countDocuments({ semesterId: 'X-S1' }), 0);
    assert.equal(await Subject.countDocuments({ subjectId: 'XSUB' }), 0);
  });

  test('COL-B admin can still manage its own catalog', async () => {
    const created = await call('POST', '/api/subjects', { token: tokens.adminB, json: { subjectId: 'DBB2', name: 'Networks B', semesterId: 'CSEB-S3', type: 'Theory', credits: 3 } });
    assert.equal(created.status, 201, created.text);
    const updated = await call('PUT', `/api/subjects/${created.data._id}`, { token: tokens.adminB, json: { name: 'Networks B2' } });
    assert.equal(updated.status, 200, updated.text);
    const removed = await call('DELETE', `/api/subjects/${created.data._id}`, { token: tokens.adminB });
    assert.equal(removed.status, 200, removed.text);
  });
});

describe('Step 04.8 D4: legacy attendance reports are college scoped', () => {
  for (const who of ['adminB', 'deanB', 'hodB']) {
    test(`${who} attendance and shortage reports exclude MAIN data`, async () => {
      const report = await call('GET', '/api/reports/attendance', { token: tokens[who] });
      assert.equal(report.status, 200, report.text);
      assert.doesNotMatch(report.text, /MAINMARK|"S1"/);
      const shortage = await call('GET', '/api/reports/shortage?threshold=100', { token: tokens[who] });
      assert.equal(shortage.status, 200, shortage.text);
      assert.doesNotMatch(shortage.text, /MAINMARK|"S1"/);
    });
  }

  test('MAIN admin report still contains MAIN rows', async () => {
    const report = await call('GET', '/api/reports/attendance', { token: tokens.admin });
    assert.equal(report.status, 200, report.text);
    assert.ok(report.data.rows.some((r) => r.rollno === 'S1'), 'MAIN rows expected');
    assert.ok(!report.data.rows.some((r) => r.rollno === 'SB'), 'COL-B rows must not appear for MAIN');
  });
});

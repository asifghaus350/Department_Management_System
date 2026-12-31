// X4 (third student portal audit): a detained, suspended, withdrawn or
// graduated student could still be issued an admit card and download it.
// Enrolment status is now part of admit eligibility, and an override (which
// lifts fee and attendance holds) does not lift it.
// Isolated database: dms_x4admit_<pid>_<timestamp>.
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
const ExamCell = await model('ExamCell');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const ExamSession = await model('ExamSession');
const Exam = await model('Exam');
const ExamRegistration = await model('ExamRegistration');
const AdmitOverride = await model('AdmitOverride');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_x4admit_${process.pid}_${Date.now()}`;
const SEM = 'CSE-S3';
const SID = 'EX-X4';
const DAY = 86400000;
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

const issue = (rollno) => call('POST', '/api/exam-cell/admit/issue', { token: tokens.ec, json: { sessionId: SID, rollno } });
const pdf = (token) => call('GET', `/api/admit/pdf?sessionId=${SID}`, { token });

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', admitRequireFees: false, admitRequireAttendance: false });
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE' });
  await Subject.create({ subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory' });
  const student = (rollno, enrolmentStatus) => ({
    rollno, name: `Student ${rollno}`, password, courseId: 'CSE', semesterId: SEM, section: 'A', enrolmentStatus
  });
  await Student.create([student('X4-A', 'Active'), student('X4-D', 'Detained'), student('X4-S', 'Active')]);
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password });
  await Admin.create({ username: 'admin', name: 'Admin', password });
  await ExamSession.create({
    sessionId: SID, name: 'S3 End term', academicYear: '2026-27', semesterId: SEM, courseId: 'CSE',
    status: 'Published', active: true, schedulePublished: true, admitReleaseDate: new Date(Date.now() - DAY)
  });
  await Exam.create({ sessionId: SID, subjectId: 'DBMS', subjectName: 'Database Systems', date: new Date(Date.now() + 5 * DAY), time: '10:00' });
  await ExamRegistration.create(['X4-A', 'X4-D', 'X4-S'].map((rollno, i) => ({
    rollno, sessionId: SID, semesterId: SEM, status: 'Approved', acknowledgementNo: `ACK-X4-${i}`,
    papers: [{ subjectId: 'DBMS', type: 'Regular' }]
  })));
  // An override exists for the detained student: it must not lift the block.
  await AdmitOverride.create({ rollno: 'X4-D', semesterId: SEM, reason: 'Fee waiver', approvedBy: 'admin' });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.ec = await login('examCell', 'EC1');
  tokens.admin = await login('admin', 'admin');
  tokens.a = await login('student', 'X4-A');
  tokens.s = await login('student', 'X4-S');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X4 enrolment status blocks the admit card', () => {
  test('an active student is issued a card and can download it (control)', async () => {
    const res = await issue('X4-A');
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.status, 'Available');
    const file = await pdf(tokens.a);
    assert.equal(file.status, 200, file.text);
  });

  test('a detained student gets the card on hold, even with an override', async () => {
    const res = await issue('X4-D');
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.status, 'On hold');
    assert.match(res.data.holdReason, /detained/i);
    assert.deepEqual(res.data.papers, []);
  });

  test('a card issued while active cannot be downloaded once the student is suspended', async () => {
    const issued = await issue('X4-S');
    assert.equal(issued.data.status, 'Available');
    assert.equal((await pdf(tokens.s)).status, 200);

    await Student.updateOne({ rollno: 'X4-S' }, { $set: { enrolmentStatus: 'Suspended' } });
    const file = await pdf(tokens.s);
    assert.equal(file.status, 409, file.text);
    assert.match(file.data.message, /suspended/i);

    const page = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s });
    assert.equal(page.status, 200, page.text);
    assert.equal(page.data.admit.status, 'On hold');
    assert.ok(page.data.admit.reasons.some((r) => /suspended/i.test(r)));

    const reissued = await call('POST', '/api/exam-cell/admit/reissue', { token: tokens.ec, json: { sessionId: SID, rollno: 'X4-S' } });
    assert.equal(reissued.status, 201, reissued.text);
    assert.equal(reissued.data.status, 'On hold', 'a reissue does not revive the card');
  });

  test('eligibility lists blocked students as not eligible', async () => {
    const res = await call('GET', `/api/admit/eligibility?semesterId=${SEM}`, { token: tokens.admin });
    assert.equal(res.status, 200, res.text);
    const row = (rollno) => res.data.rows.find((r) => r.rollno === rollno);
    assert.equal(row('X4-A').eligible, true);
    assert.equal(row('X4-D').eligible, false, 'override does not lift the enrolment block');
    assert.equal(row('X4-D').blocked, true);
    assert.equal(row('X4-S').eligible, false);
  });
});

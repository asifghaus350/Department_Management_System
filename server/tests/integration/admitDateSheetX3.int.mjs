// X3 (third student portal audit): an issued admit card keeps a copy of its
// papers, so a date sheet change after issue never reached it. A change now
// reissues every live card of the session whose papers differ.
// Isolated database: dms_x3sheet_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Student = await model('Student');
const ExamCell = await model('ExamCell');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const ExamSession = await model('ExamSession');
const Exam = await model('Exam');
const ExamRegistration = await model('ExamRegistration');
const AdmitCard = await model('AdmitCard');
const Notification = await model('Notification');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_x3sheet_${process.pid}_${Date.now()}`;
const SEM = 'CSE-S3';
const SID = 'EX-X3';
const DAY = 86400000;
let server;
let base;
const tokens = {};
const paperIds = {};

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

const latest = (rollno) => AdmitCard.findOne({ rollno, sessionId: SID }).sort({ version: -1 }).lean();
const ymd = (value) => new Date(value).toISOString().slice(0, 10);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', admitRequireFees: false, admitRequireAttendance: false });
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE' });
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory' },
    { subjectId: 'OS', name: 'Operating Systems', semesterId: SEM, type: 'Theory' }
  ]);
  const student = (rollno) => ({ rollno, name: `Student ${rollno}`, password, courseId: 'CSE', semesterId: SEM, section: 'A', enrolmentStatus: 'Active' });
  await Student.create([student('X3-A'), student('X3-C'), student('X3-D')]);
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password });
  await ExamSession.create({
    sessionId: SID, name: 'S3 End term', academicYear: '2026-27', semesterId: SEM, courseId: 'CSE',
    status: 'Published', active: true, schedulePublished: true, admitReleaseDate: new Date(Date.now() - DAY)
  });
  const [dbms, os] = await Exam.create([
    { sessionId: SID, subjectId: 'DBMS', subjectName: 'Database Systems', date: new Date('2027-01-10'), time: '10:00', venue: 'Hall A' },
    { sessionId: SID, subjectId: 'OS', subjectName: 'Operating Systems', date: new Date('2027-01-12'), time: '10:00', venue: 'Hall A' }
  ]);
  paperIds.DBMS = String(dbms._id);
  paperIds.OS = String(os._id);
  const register = (rollno, subjects, i) => ({
    rollno, sessionId: SID, semesterId: SEM, status: 'Approved', acknowledgementNo: `ACK-X3-${i}`,
    papers: subjects.map((subjectId) => ({ subjectId, type: 'Regular' }))
  });
  await ExamRegistration.create([register('X3-A', ['DBMS', 'OS'], 1), register('X3-C', ['OS'], 2), register('X3-D', ['DBMS'], 3)]);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.ec = await login('examCell', 'EC1');
  tokens.a = await login('student', 'X3-A');
  for (const rollno of ['X3-A', 'X3-C', 'X3-D']) {
    const res = await call('POST', '/api/exam-cell/admit/issue', { token: tokens.ec, json: { sessionId: SID, rollno } });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.status, 'Available');
  }
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X3 date sheet changes reach issued admit cards', () => {
  test('a changed paper reissues the cards that carry it, keeping corrections and holds', async () => {
    // A reviewed correction on A's card, and D suspended after issue.
    await AdmitCard.updateOne({ rollno: 'X3-A', sessionId: SID, version: 1 }, { $set: { 'snapshot.name': 'Corrected Name A' } });
    await Student.updateOne({ rollno: 'X3-D' }, { $set: { enrolmentStatus: 'Suspended' } });

    const res = await call('PUT', `/api/exam-cell/schedule/${paperIds.DBMS}`, {
      token: tokens.ec,
      json: { sessionId: SID, subjectId: 'DBMS', subjectName: 'Database Systems', date: '2027-01-15', time: '14:00', venue: 'Hall B' }
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.cardsReissued, 2, 'A and D carry DBMS; C does not');

    const a = await latest('X3-A');
    assert.equal(a.version, 2);
    assert.equal(a.status, 'Reissued');
    const dbms = a.papers.find((p) => p.subjectId === 'DBMS');
    assert.equal(ymd(dbms.date), '2027-01-15');
    assert.equal(dbms.time, '14:00');
    assert.equal(dbms.venue, 'Hall B');
    assert.equal(a.snapshot.name, 'Corrected Name A', 'a reviewed correction is kept');
    assert.equal((await AdmitCard.findOne({ rollno: 'X3-A', sessionId: SID, version: 1 }).lean()).status, 'Superseded');
    assert.ok(await Notification.exists({ recipient: 'X3-A', title: 'Admit card reissued' }), 'the student is told');

    const page = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.a });
    assert.equal(page.status, 200, page.text);
    assert.equal(ymd(page.data.admit.papers.find((p) => p.subjectId === 'DBMS').date), '2027-01-15');

    assert.equal((await latest('X3-C')).version, 1, 'a card without the paper is untouched');
    const d = await latest('X3-D');
    assert.equal(d.status, 'On hold', 'a suspended student is not given a fresh card');
  });

  test('saving a paper with nothing changed reissues nothing', async () => {
    const res = await call('PUT', `/api/exam-cell/schedule/${paperIds.DBMS}`, {
      token: tokens.ec,
      json: { sessionId: SID, subjectId: 'DBMS', subjectName: 'Database Systems', date: '2027-01-15', time: '14:00', venue: 'Hall B' }
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.cardsReissued, 0);
    assert.equal((await latest('X3-A')).version, 2);
  });

  test('a removed paper is taken off the issued cards', async () => {
    const res = await call('DELETE', `/api/exam-cell/schedule/${paperIds.OS}`, { token: tokens.ec });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.cardsReissued, 2, 'A and C carry OS');
    const a = await latest('X3-A');
    assert.equal(a.version, 3);
    assert.deepEqual(a.papers.map((p) => p.subjectId), ['DBMS']);
    const c = await latest('X3-C');
    assert.equal(c.version, 2);
    assert.deepEqual(c.papers, []);
  });
});

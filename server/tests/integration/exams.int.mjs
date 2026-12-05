// Integration tests: exam registration, published schedule and admit card
// (statuses, Exam Cell issue/reissue, correction flow and ownership).
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: ExamCell } = await import('../../src/models/ExamCell.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: Exam } = await import('../../src/models/Exam.js');
const { default: ExamRegistration } = await import('../../src/models/ExamRegistration.js');
const { default: AdmitCard } = await import('../../src/models/AdmitCard.js');
const { default: AdmitCardCorrection } = await import('../../src/models/AdmitCardCorrection.js');
const { default: Setting } = await import('../../src/models/Setting.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_exams_test_${Date.now()}`;
let server;
let base;
const tokens = {};
const SID = 'EXM-2026-S3';

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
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
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science', courseType: 'B.Tech' });
  await Semester.create({ semesterId: 'S3', name: 'Semester 3', courseId: 'CSE' });
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: 'S3' },
    { subjectId: 'OS', name: 'Operating Systems', semesterId: 'S3' }
  ]);
  await Student.create([
    { rollno: 'ST1', name: 'Student One', password, courseId: 'CSE', semesterId: 'S3', section: 'A', enroll: 'ENR1' },
    { rollno: 'ST2', name: 'Student Two', password, courseId: 'CSE', semesterId: 'S3', section: 'A', enroll: 'ENR2' }
  ]);
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password });
  await Setting.create({
    key: 'global',
    examRegistrationEnabled: true,
    admitRequireFees: false,
    admitRequireAttendance: false,
    institutionName: 'Test University',
    examTitle: 'End Semester Examination'
  });
  await ExamSession.create({
    sessionId: SID,
    name: 'Odd Semester 2026',
    academicYear: '2026-27',
    semesterId: 'S3',
    courseId: 'CSE',
    registrationOpen: new Date(Date.now() - 86400000),
    registrationDeadline: new Date(Date.now() + 86400000),
    examFee: 1500,
    schedulePublished: true,
    admitReleaseDate: new Date(Date.now() - 86400000),
    centre: 'Hall A',
    instructions: 'Bring your ID card.',
    status: 'Published',
    active: true
  });
  await Exam.create([
    { sessionId: SID, subjectId: 'DBMS', subjectName: 'Database Systems', paperCode: 'DBMS-P', date: new Date(Date.now() + 172800000), time: '10:00 – 13:00', reportingTime: '09:30', venue: 'Hall A', room: 'R1' },
    { sessionId: SID, subjectId: 'OS', subjectName: 'Operating Systems', paperCode: 'OS-P', date: new Date(Date.now() + 259200000), time: '10:00 – 13:00', reportingTime: '09:30', venue: 'Hall B', room: 'R2' }
  ]);
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.s1 = await login('student', 'ST1');
  tokens.s2 = await login('student', 'ST2');
  tokens.ec = await login('examCell', 'EC1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Exam registration, schedule and admit card', () => {
  test('student sees only own session with full published schedule details', async () => {
    const r = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s1 });
    assert.equal(r.status, 200);
    assert.equal(r.data.session.sessionId, SID);
    assert.equal(r.data.schedule.length, 2);
    assert.equal(r.data.schedule[0].paperCode, 'DBMS-P');
    assert.equal(r.data.schedule[0].reportingTime, '09:30');
    assert.equal(r.data.schedule[0].venue, 'Hall A');
    assert.equal(r.data.papers.length, 2);
    assert.equal(r.data.admit.status, 'Not issued yet');
  });

  test('registration creates an acknowledgement and blocks duplicates; student B cannot see A form', async () => {
    const submit = await call('POST', '/api/student/exams/register', {
      token: tokens.s1, json: { sessionId: SID, subjectIds: ['DBMS', 'OS'] }
    });
    assert.equal(submit.status, 201);
    assert.match(submit.data.acknowledgementNo, /^EXR-/);
    assert.equal(submit.data.papers.length, 2);
    const duplicate = await call('POST', '/api/student/exams/register', {
      token: tokens.s1, json: { sessionId: SID, subjectIds: ['DBMS'] }
    });
    assert.equal(duplicate.status, 409);
    const own = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s1 });
    assert.equal(own.data.registration.papers.length, 2);
    const other = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s2 });
    assert.equal(other.data.registration, null);
  });

  test('Exam Cell approves the form; only then card can be issued', async () => {
    const forms = await call('GET', `/api/exam-cell/registrations?sessionId=${SID}`, { token: tokens.ec });
    assert.equal(forms.data.length, 1);
    const blocked = await call('POST', '/api/exam-cell/admit/issue', {
      token: tokens.ec, json: { sessionId: SID, rollno: 'ST1' }
    });
    assert.equal(blocked.status, 400);
    const review = await call('PUT', `/api/exam-cell/registrations/${forms.data[0]._id}/review`, {
      token: tokens.ec, json: { status: 'Approved', remark: 'Verified' }
    });
    assert.equal(review.data.status, 'Approved');
    const afterApproval = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s1 });
    assert.equal(afterApproval.data.registration.status, 'Approved');
  });

  test('issue makes the card Available with approved snapshot and registered papers only', async () => {
    const res = await call('POST', '/api/exam-cell/admit/issue', {
      token: tokens.ec, json: { sessionId: SID, rollno: 'ST1' }
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.status, 'Available');
    assert.equal(res.data.version, 1);
    assert.equal(res.data.papers.length, 2);
    assert.equal(res.data.snapshot.name, 'Student One');
    assert.equal(res.data.snapshot.centre, 'Hall A');
    const student = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s1 });
    assert.equal(student.data.admit.status, 'Available');
    assert.equal(student.data.admit.version, 1);
    assert.equal(student.data.admit.papers.length, 2);
  });

  test('Exam Cell hold shows authorised reason and next action to the student', async () => {
    const held = await call('POST', '/api/exam-cell/admit/hold', {
      token: tokens.ec, json: { sessionId: SID, rollno: 'ST1', holdReason: 'Photo not verified' }
    });
    assert.equal(held.data.status, 'On hold');
    const student = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s1 });
    assert.equal(student.data.admit.status, 'On hold');
    assert.match(student.data.admit.reasons[0], /Photo not verified/);
    assert.ok(student.data.admit.nextActions.length > 0);
  });

  test('reissue creates a new version and marks older versions superseded', async () => {
    const res = await call('POST', '/api/exam-cell/admit/reissue', {
      token: tokens.ec, json: { sessionId: SID, rollno: 'ST1' }
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.status, 'Reissued');
    assert.equal(res.data.version, 2);
    const older = await AdmitCard.findOne({ rollno: 'ST1', sessionId: SID, version: 1 }).lean();
    assert.equal(older.status, 'Superseded');
    const student = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s1 });
    assert.equal(student.data.admit.status, 'Reissued');
    assert.equal(student.data.admit.version, 2);
  });

  test('student raises card correction from the card; approval reissues latest version', async () => {
    const form = new FormData();
    form.append('sessionId', SID);
    form.append('field', 'Name');
    form.append('currentValue', 'Student One');
    form.append('requestedValue', 'Student One (Corrected)');
    form.append('reason', 'Name mismatch in university record');
    const raised = await call('POST', '/api/student/exams/admit-correction', { token: tokens.s1, form });
    assert.equal(raised.status, 201);
    const list = await call('GET', `/api/exam-cell/corrections?sessionId=${SID}`, { token: tokens.ec });
    assert.equal(list.data.length, 1);
    const reviewed = await call('PUT', `/api/exam-cell/corrections/${list.data[0]._id}/review`, {
      token: tokens.ec, json: { status: 'Approved', remark: 'Corrected as per records' }
    });
    assert.equal(reviewed.data.status, 'Approved');
    const latest = await AdmitCard.findOne({ rollno: 'ST1', sessionId: SID }).sort({ version: -1 }).lean();
    assert.equal(latest.version, 3);
    assert.equal(latest.status, 'Reissued');
    assert.equal(latest.snapshot.name, 'Student One (Corrected)');
    const student = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s1 });
    assert.equal(student.data.admit.snapshot.name, 'Student One (Corrected)');
  });

  test('student cannot reach another student card data or corrections by API', async () => {
    const own = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: tokens.s2 });
    assert.equal(own.data.admit.card, null);
    assert.equal(own.data.admit.status, 'Not issued yet');
    assert.equal(own.data.corrections.length, 0);
    const denied = await call('GET', '/api/exam-cell/admit-queue', { token: tokens.s1 });
    assert.ok([403, 401].includes(denied.status));
  });

  test('dashboard admit widget reflects the reissued card and links to the session', async () => {
    const dash = await call('GET', '/api/dashboard/student', { token: tokens.s1 });
    assert.equal(dash.status, 200);
    assert.equal(dash.data.admit.status, 'Reissued');
    assert.equal(dash.data.admit.sessionId, SID);
  });
});

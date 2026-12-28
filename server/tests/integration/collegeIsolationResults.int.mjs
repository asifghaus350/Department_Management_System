// College isolation for result, marks, admit and exam-cell academic routes.
// A college admin must not read or change another college's semester, subject
// or student data, create result schemes for unknown semesters, or notify
// another college's students. Isolated database: dms_coliso_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: ExamCell } = await import('../../src/models/ExamCell.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');
const { default: MarkSheet } = await import('../../src/models/MarkSheet.js');
const { default: Marks } = await import('../../src/models/Marks.js');
const { default: AdmitOverride } = await import('../../src/models/AdmitOverride.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_coliso_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};

const MAIN_SEM = 'CSE-S3';
const MAIN_SUB = 'DBMS';
const MAIN_ROLL = 'S1';
const OTHER_SEM = 'CSEB-S3';
const OTHER_SUB = 'DBMS-B';
const OTHER_ROLL = 'SB1';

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

async function mainState() {
  return {
    schemes: await ResultScheme.find().sort({ semesterId: 1 }).lean(),
    publications: await ResultPublication.find().sort({ semesterId: 1 }).lean(),
    sheets: await MarkSheet.find().sort({ subjectId: 1 }).lean(),
    marks: await Marks.find().sort({ rollno: 1, subjectId: 1 }).lean(),
    overrides: await AdmitOverride.find().sort({ rollno: 1 }).lean(),
    sessions: await ExamSession.find().sort({ sessionId: 1 }).lean(),
    notifications: await Notification.find().sort({ _id: 1 }).lean()
  };
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([
    ResultScheme.init(), ResultPublication.init(), MarkSheet.init(), TeachingAllocation.init()
  ]);
  const p = await bcrypt.hash('pass1234', 4);
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'Computer Science B', schoolId: 'ENG', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: MAIN_SEM, name: 'CSE S3', courseId: 'CSE' },
    { semesterId: OTHER_SEM, name: 'CSEB S3', courseId: 'CSEB' }
  ]);
  await Subject.create([
    { subjectId: MAIN_SUB, name: 'Database Systems', semesterId: MAIN_SEM, credits: 4, type: 'Theory' },
    { subjectId: OTHER_SUB, name: 'Database Systems B', semesterId: OTHER_SEM, credits: 4, type: 'Theory' }
  ]);
  await Admin.create([
    { username: 'ADM-MAIN', name: 'Main Admin', password: p, collegeId: 'MAIN' },
    { username: 'ADM-B', name: 'College B Admin', password: p, collegeId: 'COL-B' }
  ]);
  await ExamCell.create([
    { examCellId: 'EC-MAIN', name: 'Main Exam Cell', password: p, collegeId: 'MAIN' },
    { examCellId: 'EC-B', name: 'College B Exam Cell', password: p, collegeId: 'COL-B' }
  ]);
  await Faculty.create([
    { facultyId: 'F-MAIN', name: 'Main Faculty', password: p, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'F-B', name: 'College B Faculty', password: p, departmentId: 'CSEB', collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: MAIN_ROLL, name: 'Main Student', password: p, courseId: 'CSE', semesterId: MAIN_SEM, section: 'A', collegeId: 'MAIN' },
    { rollno: OTHER_ROLL, name: 'College B Student', password: p, courseId: 'CSEB', semesterId: OTHER_SEM, section: 'A', collegeId: 'COL-B' }
  ]);
  await ResultScheme.create([
    {
      semesterId: MAIN_SEM, passPercent: 40, published: false,
      components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
    },
    {
      semesterId: OTHER_SEM, passPercent: 40, published: false,
      components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
    }
  ]);
  const allocation = await TeachingAllocation.create({
    facultyId: 'F-MAIN', facultyName: 'Main Faculty', courseId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN',
    semesterId: MAIN_SEM, subjectId: MAIN_SUB, subjectName: 'Database Systems', section: 'A',
    status: 'Approved', startDate: new Date('2020-01-01T00:00:00.000Z'), endDate: null,
    approvedBy: 'ADM-MAIN', approvedAt: new Date(), teachingComponent: 'Theory'
  });
  await MarkSheet.create([
    { subjectId: MAIN_SUB, semesterId: MAIN_SEM, status: 'Draft', section: 'A',
      allocationId: String(allocation._id), facultyId: 'F-MAIN',
      entries: [{ rollno: MAIN_ROLL, scores: { internal: 24 } }] },
    { subjectId: OTHER_SUB, semesterId: OTHER_SEM, status: 'Draft',
      entries: [{ rollno: OTHER_ROLL, scores: { internal: 20 } }] }
  ]);
  await AdmitOverride.create({ rollno: MAIN_ROLL, semesterId: MAIN_SEM, reason: 'Seeded', allowedBy: 'ADM-MAIN' });
  await ExamSession.create({
    sessionId: 'EXM-S3', name: 'Main Exam', academicYear: '2026-27',
    semesterId: MAIN_SEM, courseId: 'CSE', status: 'Published', schedulePublished: true
  });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.adminMain = await login('admin', 'ADM-MAIN');
  tokens.adminB = await login('admin', 'ADM-B');
  tokens.examMain = await login('examCell', 'EC-MAIN');
  tokens.examB = await login('examCell', 'EC-B');
  tokens.facultyMain = await login('faculty', 'F-MAIN');
});

after(async () => {
  try { await mongoose.connection.dropDatabase(); } catch { /* setup may have failed before connect */ }
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('College isolation on result, marks, admit and exam-cell routes', () => {
  test('COL-B admin cannot reach or change MAIN results, marks, admit or exam-cell records', async () => {
    const before = JSON.stringify(await mainState());
    const denied = [
      ['POST', `/api/results/publish/${MAIN_SEM}`, { published: true }],
      ['POST', `/api/exam-cell/results/finalize/${MAIN_SEM}`, {}],
      ['POST', '/api/exam-authority/results/finalize/' + MAIN_SEM, {}, tokens.examB],
      ['PUT', `/api/results/scheme/${MAIN_SEM}`, {
        components: [{ key: 'internal', name: 'Tampered', max: 10 }], passPercent: 50
      }],
      ['GET', `/api/results/overview?semesterId=${MAIN_SEM}`],
      ['GET', `/api/results/scheme/${MAIN_SEM}`],
      ['GET', `/api/marks/${MAIN_SUB}`],
      ['PUT', `/api/marks/${MAIN_SUB}`, {
        entries: [{ rollno: MAIN_ROLL, scores: { internal: 5 }, absent: false }]
      }],
      ['POST', `/api/marks/${MAIN_SUB}/unlock`, {}],
      ['GET', `/api/admit/eligibility?semesterId=${MAIN_SEM}`],
      ['GET', '/api/admit/eligibility?courseId=CSE'],
      ['POST', '/api/admit/override', { rollno: MAIN_ROLL, reason: 'Foreign override' }],
      ['DELETE', `/api/admit/override/${MAIN_ROLL}`],
      ['POST', '/api/exam-cell/results/external-marks', {
        sessionId: 'EXM-S3', rollno: MAIN_ROLL, subjectId: MAIN_SUB, externalMarks: 60
      }],
      ['POST', '/api/results/external-marks', {
        sessionId: 'EXM-S3', rollno: MAIN_ROLL, subjectId: MAIN_SUB, externalMarks: 60
      }],
      ['GET', `/api/admit/pdf?sessionId=EXM-S3&rollno=${MAIN_ROLL}`],
      ['POST', '/api/exam-cell/sessions', {
        sessionId: 'EXM-FOREIGN', name: 'Foreign', academicYear: '2026-27',
        semesterId: MAIN_SEM, courseId: 'CSE'
      }],
      ['GET', '/api/exam-cell/schedule?sessionId=EXM-S3'],
      ['GET', '/api/exam-cell/admit-queue?sessionId=EXM-S3']
    ];
    for (const [method, url, json, token] of denied) {
      const res = await call(method, url, { token: token || tokens.adminB, json });
      assert.equal(res.status, 404, `${method} ${url}: ${JSON.stringify(res.data)}`);
    }
    assert.equal(JSON.stringify(await mainState()), before, 'denied requests must leave all MAIN data unchanged');
    assert.equal(await Notification.countDocuments({ recipient: MAIN_ROLL }), 0, 'no notification sent to MAIN student');
    assert.equal(await Notification.countDocuments({ collegeId: 'MAIN', createdBy: 'ADM-B' }), 0);
  });

  test('unknown semester, subject and student identifiers return 404 without creating schemes', async () => {
    const before = JSON.stringify(await mainState());
    const unknown = [
      ['POST', '/api/results/publish/NOPE', { published: true }],
      ['POST', '/api/exam-cell/results/finalize/NOPE', {}],
      ['PUT', '/api/results/scheme/NOPE', {
        components: [{ key: 'internal', name: 'Internal', max: 30 }], passPercent: 40
      }],
      ['GET', '/api/results/overview?semesterId=NOPE'],
      ['GET', '/api/results/scheme/NOPE'],
      ['GET', '/api/marks/NO-SUBJECT'],
      ['POST', '/api/marks/NO-SUBJECT/unlock', {}],
      ['GET', '/api/admit/eligibility?semesterId=NOPE'],
      ['GET', '/api/admit/eligibility?courseId=NO-COURSE'],
      ['POST', '/api/admit/override', { rollno: 'NO-STUDENT', reason: 'No such student' }],
      ['DELETE', '/api/admit/override/NO-STUDENT'],
      ['POST', '/api/exam-cell/results/external-marks', {
        sessionId: 'EXM-S3', rollno: 'NO-STUDENT', subjectId: MAIN_SUB, externalMarks: 50
      }]
    ];
    for (const [method, url, json] of unknown) {
      const res = await call(method, url, { token: tokens.adminMain, json });
      assert.equal(res.status, 404, `${method} ${url}: ${JSON.stringify(res.data)}`);
    }
    assert.equal(await ResultScheme.exists({ semesterId: 'NOPE' }), null, 'publish/NOPE created no scheme');
    assert.equal(JSON.stringify(await mainState()), before, 'unknown identifiers changed nothing');
  });

  test('same-college admin, faculty and Exam Cell keep full behaviour', async () => {
    const overview = await call('GET', `/api/results/overview?semesterId=${MAIN_SEM}`, { token: tokens.adminMain });
    assert.equal(overview.status, 200, JSON.stringify(overview.data));
    assert.equal(overview.data.studentCount, 1);
    assert.equal(overview.data.scheme.passPercent, 40);

    const scheme = await call('GET', `/api/results/scheme/${MAIN_SEM}`, { token: tokens.facultyMain });
    assert.equal(scheme.status, 200, JSON.stringify(scheme.data));
    const savedScheme = await call('PUT', `/api/results/scheme/${MAIN_SEM}`, {
      token: tokens.adminMain,
      json: { components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }], passPercent: 40 }
    });
    assert.equal(savedScheme.status, 200, JSON.stringify(savedScheme.data));

    const sheet = await call('GET', `/api/marks/${MAIN_SUB}?section=A`, { token: tokens.adminMain });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.data));
    assert.equal(sheet.data.students[0].name, 'Main Student');
    const savedMarks = await call('PUT', `/api/marks/${MAIN_SUB}`, {
      token: tokens.facultyMain,
      json: { entries: [{ rollno: MAIN_ROLL, scores: { internal: 25 }, absent: false }] }
    });
    assert.equal(savedMarks.status, 200, JSON.stringify(savedMarks.data));
    assert.equal(savedMarks.data.message, 'Draft saved');
    const reloaded = await call('GET', `/api/marks/${MAIN_SUB}?section=A`, { token: tokens.adminMain });
    assert.equal(reloaded.status, 200, JSON.stringify(reloaded.data));
    assert.equal(reloaded.data.students[0].scores.internal, 25, JSON.stringify(reloaded.data.students));
    const unlocked = await call('POST', `/api/marks/${MAIN_SUB}/unlock`, { token: tokens.adminMain });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.data));

    const eligibility = await call('GET', `/api/admit/eligibility?semesterId=${MAIN_SEM}`, { token: tokens.adminMain });
    assert.equal(eligibility.status, 200, JSON.stringify(eligibility.data));
    assert.deepEqual(eligibility.data.rows.map((r) => r.rollno), [MAIN_ROLL]);
    const override = await call('POST', '/api/admit/override', {
      token: tokens.adminMain, json: { rollno: MAIN_ROLL, reason: 'Own override' }
    });
    assert.equal(override.status, 201, JSON.stringify(override.data));
    const removedOverride = await call('DELETE', `/api/admit/override/${MAIN_ROLL}`, { token: tokens.adminMain });
    assert.equal(removedOverride.status, 200, JSON.stringify(removedOverride.data));
    assert.equal(await AdmitOverride.exists({ rollno: MAIN_ROLL }), null);

    const external = await call('POST', '/api/exam-cell/results/external-marks', {
      token: tokens.examMain,
      json: { sessionId: 'EXM-S3', rollno: MAIN_ROLL, subjectId: MAIN_SUB, externalMarks: 52 }
    });
    assert.equal(external.status, 200, JSON.stringify(external.data));
    const finalized = await call('POST', `/api/exam-cell/results/finalize/${MAIN_SEM}`, {
      token: tokens.examMain, json: {}
    });
    assert.equal(finalized.status, 200, JSON.stringify(finalized.data));
    const published = await call('POST', `/api/results/publish/${MAIN_SEM}`, {
      token: tokens.adminMain, json: { published: true }
    });
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.equal((await ResultScheme.findOne({ semesterId: MAIN_SEM }).lean()).published, true);
    assert.ok(await ResultPublication.exists({ semesterId: MAIN_SEM }));
    assert.ok(await Notification.exists({ recipient: MAIN_ROLL, category: 'result' }), 'own student is notified');
  });

  test('COL-B admin succeeds on COL-B identifiers (isolation is symmetric)', async () => {
    const overview = await call('GET', `/api/results/overview?semesterId=${OTHER_SEM}`, { token: tokens.adminB });
    assert.equal(overview.status, 200, JSON.stringify(overview.data));
    assert.deepEqual(overview.data.subjects.map((s) => s.subjectId), [OTHER_SUB]);
    const sheet = await call('GET', `/api/marks/${OTHER_SUB}`, { token: tokens.adminB });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.data));
    assert.deepEqual(sheet.data.students.map((s) => s.rollno), [OTHER_ROLL]);
    const eligibility = await call('GET', `/api/admit/eligibility?semesterId=${OTHER_SEM}`, { token: tokens.adminB });
    assert.equal(eligibility.status, 200, JSON.stringify(eligibility.data));
    assert.deepEqual(eligibility.data.rows.map((r) => r.rollno), [OTHER_ROLL]);
    const override = await call('POST', '/api/admit/override', {
      token: tokens.adminB, json: { rollno: OTHER_ROLL, reason: 'Own override' }
    });
    assert.equal(override.status, 201, JSON.stringify(override.data));
    const publish = await call('POST', `/api/results/publish/${OTHER_SEM}`, {
      token: tokens.adminB, json: { published: true }
    });
    assert.equal(publish.status, 200, JSON.stringify(publish.data));
    assert.ok(await Notification.exists({ recipient: OTHER_ROLL, collegeId: 'COL-B' }));
    const cross = await call('GET', `/api/marks/${MAIN_SUB}`, { token: tokens.adminB });
    assert.equal(cross.status, 404, JSON.stringify(cross.data));
  });
});

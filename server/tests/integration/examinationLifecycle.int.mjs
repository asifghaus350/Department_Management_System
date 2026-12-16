// Step 04: isolated, deterministic numeric and publication regression fixtures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ||= 'step04-test-secret';
const { default: app } = await import('../../src/app.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: ExamCell } = await import('../../src/models/ExamCell.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: Marks } = await import('../../src/models/Marks.js');
const { default: MarkSheet } = await import('../../src/models/MarkSheet.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { storePublication } = await import('../../src/services/resultPublication.js');
const dbName = `dms_step04_${Date.now()}_${process.pid}`;
let server, base, ec, faculty, student;
const components = [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }];
async function call(method, path, token, json) {
  const response = await fetch(base + path, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: json === undefined ? undefined : JSON.stringify(json) });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}
const finalize = () => call('POST', '/api/exam-cell/results/finalize/CSE-S3', ec, { sessionId: 'EXM-CSE-S3' });
before(async () => {
  await mongoose.connect(process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017', { dbName });
  const password = await bcrypt.hash('step04pass', 4);
  await Course.create([{ courseId: 'CSE', name: 'Computer Science' }, { courseId: 'ECE', name: 'Electronics' }]);
  await Semester.create([{ semesterId: 'CSE-S3', courseId: 'CSE', name: 'Semester 3' },
    { semesterId: 'ECE-S5', courseId: 'ECE', name: 'Semester 5' }]);
  await Subject.create([{ subjectId: 'DBMS', semesterId: 'CSE-S3', name: 'Database Management Systems', credits: 4 },
    { subjectId: 'DIGITAL', semesterId: 'ECE-S5', name: 'Digital Electronics', credits: 3 }]);
  await Student.create(Array.from({ length: 20 }, (_, index) => ({
    rollno: `ST${index + 1}`, name: `Synthetic Student ${index + 1}`, password,
    courseId: index < 10 ? 'CSE' : 'ECE', semesterId: index < 10 ? 'CSE-S3' : 'ECE-S5',
    section: index % 2 ? 'B' : 'A', admissionBatch: index % 2 ? '2025-2029' : '2026-2030'
  })));
  await Faculty.create({ facultyId: 'FT-TEST', name: 'Test Faculty', departmentId: 'CSE', password });
  await FacultySubject.create({ facultyId: 'FT-TEST', subjectId: 'DBMS', semesterId: 'CSE-S3' });
  await ExamCell.create({ examCellId: 'EC-TEST', name: 'Test Exam Cell', password });
  await ResultScheme.create({ semesterId: 'CSE-S3', components, passPercent: 40 });
  await ExamSession.create({ sessionId: 'EXM-CSE-S3', name: 'Regular', academicYear: '2026-27',
    semesterId: 'CSE-S3', courseId: 'CSE', status: 'Published' });
  await MarkSheet.create({ subjectId: 'DBMS', semesterId: 'CSE-S3',
    entries: [{ rollno: 'ST1', scores: { internal: 24 } }, { rollno: 'ST2', scores: { internal: 0 } }] });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  async function login(usertype, username) {
    const response = await call('POST', '/api/auth/login', null, { usertype, username, password: 'step04pass' });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return response.data.token;
  }
  ec = await login('examCell', 'EC-TEST');
  faculty = await login('faculty', 'FT-TEST');
  student = await login('student', 'ST1');
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('S04-01 invalid external scores and unrelated subjects make no writes', async () => {
  for (const value of [-1, 71, '', ' ', 'invalid', true, null, []]) {
    const response = await call('POST', '/api/exam-cell/results/external-marks', ec,
      { sessionId: 'EXM-CSE-S3', rollno: 'ST1', subjectId: 'DBMS', externalMarks: value });
    assert.equal(response.status, 400, JSON.stringify(value));
  }
  assert.equal((await call('POST', '/api/exam-cell/results/external-marks', ec,
    { sessionId: 'EXM-CSE-S3', rollno: 'ST11', subjectId: 'DBMS', externalMarks: 52 })).status, 403);
  assert.equal(await Marks.countDocuments(), 0);
});

test('S04-02 faculty validation rejects coercion and unsupported components atomically', async () => {
  for (const scores of [{ internal: true }, { internal: ' ' }, { bogus: 10 }, { external: 52 }]) {
    const response = await call('PUT', '/api/marks/DBMS', faculty, { entries: [{ rollno: 'ST1', scores }] });
    assert.equal(response.status, 400, JSON.stringify(scores));
  }
  assert.equal((await MarkSheet.findOne({ subjectId: 'DBMS' }).lean()).entries[0].scores.internal, 24);
});

test('S04-03 internal editing preserves examination-office components', async () => {
  await MarkSheet.updateOne({ subjectId: 'DBMS', 'entries.rollno': 'ST1' }, { $set: { 'entries.$.scores.external': 52 } });
  assert.equal((await call('PUT', '/api/marks/DBMS', faculty, {
    entries: [{ rollno: 'ST1', scores: { internal: 24 } }]
  })).status, 200);
  const sheet = await MarkSheet.findOne({ subjectId: 'DBMS' }).lean();
  assert.equal(sheet.entries.find((r) => r.rollno === 'ST1').scores.external, 52);
  assert.equal(sheet.entries.find((r) => r.rollno === 'ST2').scores.internal, 0);
});

test('S04-04 external marks with missing internal assessment remain pending', async () => {
  const response = await call('POST', '/api/exam-cell/results/external-marks', ec,
    { sessionId: 'EXM-CSE-S3', rollno: 'ST3', subjectId: 'DBMS', externalMarks: 52 });
  assert.equal(response.status, 200);
  assert.equal(response.data.marks.status, 'Pending Internal');
  assert.equal(response.data.marks.total, null);
  assert.equal(response.data.marks.grade, '');
  assert.equal((await Marks.findOne({ rollno: 'ST3' }).lean()).totalMarks, null);
});

test('S04-05 publication stores 24+52=76, credits and pending internal without cross-department rows', async () => {
  assert.equal((await call('POST', '/api/exam-cell/results/external-marks', ec,
    { sessionId: 'EXM-CSE-S3', rollno: 'ST1', subjectId: 'DBMS', externalMarks: 52 })).status, 200);
  const response = await finalize();
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const publication = await ResultPublication.findOne({ semesterId: 'CSE-S3' }).lean();
  assert.equal(publication.rows.length, 10);
  const row = publication.rows.find((r) => r.rollno === 'ST1');
  assert.equal(row.totalMarks, 76);
  assert.equal(row.grade, 'A');
  assert.equal(row.points, 8);
  assert.equal(row.credits, 4);
  assert.equal(publication.rows.find((r) => r.rollno === 'ST3').status, 'Pending Internal');
  const screen = await call('GET', '/api/results/me', student);
  assert.equal(screen.data.results[0].sgpa, 8);
  assert.equal(screen.data.results[0].earnedCredits, 4);
});

test('S04-06 retrying identical finalization does not append a result version', async () => {
  const before = await ResultPublication.findOne({ semesterId: 'CSE-S3' }).lean();
  assert.equal((await finalize()).status, 200);
  const after = await ResultPublication.findOne({ semesterId: 'CSE-S3' }).lean();
  assert.equal(after.version, before.version);
  assert.equal(after.revisions.length, before.revisions.length);
});

test('S04-16 first publication notifies a student once and a repeat does not duplicate', async () => {
  const query = { recipient: 'ST1', category: 'result', recordId: 'CSE-S3' };
  assert.equal(await Notification.countDocuments(query), 1);
  assert.equal((await finalize()).status, 200);
  assert.equal(await Notification.countDocuments(query), 1);
});

test('S04-07 later curriculum changes do not change published credits or component maxima', async () => {
  await Subject.updateOne({ subjectId: 'DBMS' }, { $set: { credits: 9 } });
  await ResultScheme.updateOne({ semesterId: 'CSE-S3' }, { $set: { components: [{ key: 'exam', name: 'New', max: 200 }] } });
  const response = await call('GET', '/api/results/me', student);
  assert.equal(response.data.results[0].subjects[0].credits, 4);
  assert.equal(response.data.results[0].subjects[0].max, 100);
  assert.deepEqual(response.data.results[0].components.map((c) => c.max), [30, 70]);
  await Subject.updateOne({ subjectId: 'DBMS' }, { $set: { credits: 4 } });
  await ResultScheme.updateOne({ semesterId: 'CSE-S3' }, { $set: { components } });
});

test('S04-08 unpublished snapshots are absent from student API and PDF', async () => {
  await ResultPublication.updateOne({ semesterId: 'CSE-S3' }, { $set: { published: false } });
  assert.equal((await call('GET', '/api/results/me', student)).data.results.length, 0);
  assert.equal((await call('GET', '/api/results/me/CSE-S3/pdf', student)).status, 404);
  await ResultPublication.updateOne({ semesterId: 'CSE-S3' }, { $set: { published: true } });
});

test('S04-09 revaluation recalculates from external marks and preserves original publication', async () => {
  const applied = await call('POST', '/api/student/results/revaluation-request', student,
    { subjectId: 'DBMS', sessionId: 'EXM-CSE-S3', reason: 'Check evaluation' });
  assert.equal(applied.status, 201, JSON.stringify(applied.data));
  const id = applied.data.request?._id || applied.data._id;
  assert.ok(id);
  const duplicate = await call('POST', '/api/student/results/revaluation-request', student,
    { subjectId: 'DBMS', sessionId: 'EXM-CSE-S3', reason: 'Retry' });
  assert.equal(duplicate.status, 409);
  const reviewed = await call('PUT', `/api/student/results/revaluation-requests/${id}/review`, ec,
    { status: 'Approved', revisedExternalMarks: 62, revisedGrade: 'F', revisedPercentage: 1, remark: 'Checked' });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  assert.equal(await Notification.countDocuments({ recipient: 'ST1', category: 'result', title: 'Revaluation result updated' }), 1);
  let publication = await ResultPublication.findOne({ semesterId: 'CSE-S3' }).lean();
  assert.equal(publication.rows.find((r) => r.rollno === 'ST1').totalMarks, 86);
  assert.equal(publication.rows.find((r) => r.rollno === 'ST1').grade, 'A+');
  assert.equal(publication.revisions.at(-1).rows.find((r) => r.rollno === 'ST1').totalMarks, 76);
  assert.equal((await finalize()).status, 200);
  publication = await ResultPublication.findOne({ semesterId: 'CSE-S3' }).lean();
  assert.equal(publication.rows.find((r) => r.rollno === 'ST1').totalMarks, 86, 'finalization cannot restore superseded marks');
  const repeat = await call('PUT', `/api/student/results/revaluation-requests/${id}/review`, ec,
    { status: 'Approved', revisedExternalMarks: 1 });
  assert.equal(repeat.status, 409);
  const pdf = await call('GET', '/api/results/me/CSE-S3/pdf', student);
  assert.equal(pdf.status, 200);
  assert.match(pdf.data, /86\/100/);
});

test('S04-10 stale publication update is rejected and prior result remains in history', async () => {
  const previous = await ResultPublication.findOne({ semesterId: 'CSE-S3' }).lean();
  const { _id, revisions, __v, ...fields } = previous;
  const rows = previous.rows.map((row) => ({ ...row, subjectName: `${row.subjectName} corrected` }));
  await storePublication({ ...fields, rows }, previous);
  await assert.rejects(storePublication({ ...fields, rows: rows.map((r) => ({ ...r, subjectName: 'Stale' })) }, previous),
    (error) => error.status === 409);
  const current = await ResultPublication.findById(_id).lean();
  assert.equal(current.version, previous.version + 1);
  assert.equal(current.revisions.at(-1).version, previous.version);
});

test('S04-11 API calculates 133/16 SGPA and 497/60 CGPA using stored credits', async () => {
  const specs = [
    ['NUM-S1', [[20, 8]]], ['NUM-S2', [[24, 8.5]]],
    ['NUM-S3', [[4, 8], [4, 9], [3, 7], [2, 10], [3, 8], [0, 10]]]
  ];
  // Separate synthetic student avoids the earlier result's cumulative contribution.
  for (const [semesterId, subjects] of specs) {
    await ResultPublication.create({ semesterId, scope: 'final', rows: subjects.map(([credits, points], index) => ({
      rollno: 'ST10', subjectId: `${semesterId}-${index}`, marks: 80, max: 100, percentage: 80, credits, points, passed: true
    })) });
  }
  const login = await call('POST', '/api/auth/login', null, { usertype: 'student', username: 'ST10', password: 'step04pass' });
  const response = await call('GET', '/api/results/me', login.data.token);
  assert.equal(response.data.results.find((r) => r.semesterId === 'NUM-S3').sgpa, 8.31);
  assert.equal(response.data.cgpa, 8.28);
});

test('S04-12 session dates, duplicate IDs and programme relationships are validated', async () => {
  const fields = { sessionId: 'EXM-NEW', name: 'New session', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE' };
  for (const override of [
    { registrationOpen: 'bad-date' },
    { registrationOpen: '2026-12-10', registrationDeadline: '2026-12-01' },
    { courseId: 'ECE' }, { semesterId: 'UNKNOWN' }
  ]) {
    const response = await call('POST', '/api/exam-cell/sessions', ec, { ...fields, ...override });
    assert.equal(response.status, 400, JSON.stringify(response.data));
  }
  assert.equal((await call('POST', '/api/exam-cell/sessions', ec, fields)).status, 201);
  assert.equal((await call('POST', '/api/exam-cell/sessions', ec, fields)).status, 409);
  assert.equal(await ExamSession.countDocuments({ sessionId: 'EXM-NEW' }), 1);
});

test('S04-13 date sheet rejects unknown, unrelated and invalid-date papers', async () => {
  for (const override of [{ subjectId: 'UNKNOWN' }, { subjectId: 'DIGITAL' }, { sessionId: 'UNKNOWN' }, { date: 'not-a-date' }]) {
    const response = await call('POST', '/api/exam-cell/schedule', ec, {
      sessionId: 'EXM-NEW', subjectId: 'DBMS', date: '2026-12-20', time: '10:00 – 13:00', ...override
    });
    assert.equal(response.status, 400, JSON.stringify(response.data));
  }
  const response = await call('POST', '/api/exam-cell/schedule', ec, {
    sessionId: 'EXM-NEW', subjectId: 'DBMS', date: '2026-12-20', time: '10:00 – 13:00'
  });
  assert.equal(response.status, 201);
  const changed = await call('PUT', `/api/exam-cell/schedule/${response.data._id}`, ec, {
    sessionId: 'EXM-CSE-S3', subjectId: 'DBMS', date: '2026-12-21'
  });
  assert.equal(changed.status, 409);
});

test('S04-14 examination session with marks cannot be deleted', async () => {
  const session = await ExamSession.findOne({ sessionId: 'EXM-CSE-S3' }).lean();
  const response = await call('DELETE', `/api/exam-cell/sessions/${session._id}`, ec);
  assert.equal(response.status, 409);
  assert.ok(await ExamSession.exists({ _id: session._id }));
  assert.ok(await Marks.exists({ session: session.sessionId }));
});

test('S04-15 stale faculty form cannot overwrite a newer legitimate draft', async () => {
  const loaded = await call('GET', '/api/marks/DBMS', faculty);
  const revision = loaded.data.revision;
  const first = await call('PUT', '/api/marks/DBMS', faculty,
    { revision, entries: [{ rollno: 'ST2', scores: { internal: 15 } }] });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const stale = await call('PUT', '/api/marks/DBMS', faculty,
    { revision, entries: [{ rollno: 'ST2', scores: { internal: 5 } }] });
  assert.equal(stale.status, 409);
  const stored = await MarkSheet.findOne({ subjectId: 'DBMS' }).lean();
  assert.equal(stored.entries.find((entry) => entry.rollno === 'ST2').scores.internal, 15);
});

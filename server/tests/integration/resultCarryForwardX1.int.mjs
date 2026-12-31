// X1 (third student portal audit): one ResultPublication per semester. A new
// version is built from the students in the semester today, so re-finalising
// after a promotion, or publishing the next batch's result, used to drop the
// earlier students' rows. Their rows are now carried forward.
// Isolated database: dms_x1carry_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { carryForwardRows } = await import('../../src/services/resultPublication.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Student = await model('Student');
const ExamCell = await model('ExamCell');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const ResultScheme = await model('ResultScheme');
const ResultPublication = await model('ResultPublication');
const MarkSheet = await model('MarkSheet');
const Marks = await model('Marks');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_x1carry_${process.pid}_${Date.now()}`;
const S3 = 'CSE-S3';
const S4 = 'CSE-S4';
const SID = 'EXM-S3';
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

const finalize = async () => {
  const res = await call('POST', `/api/exam-cell/results/finalize/${S3}`, { token: tokens.ec, json: { reason: 'X1 test' } });
  assert.equal(res.status, 200, res.text);
  return ResultPublication.findOne({ semesterId: S3 }).lean();
};
const rowOf = (pub, rollno) => pub.rows.find((r) => r.rollno === rollno && r.subjectId === 'DBMS');
const giveMarks = (rollno, internal, external) => Promise.all([
  MarkSheet.updateOne({ subjectId: 'DBMS', semesterId: S3 }, { $push: { entries: { rollno, scores: { internal } } } }, { upsert: true }),
  Marks.create({ rollno, subjectId: 'DBMS', semesterId: S3, session: SID, examType: 'Final', external })
]);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create([
    { semesterId: S3, name: 'Semester 3', courseId: 'CSE' },
    { semesterId: S4, name: 'Semester 4', courseId: 'CSE' }
  ]);
  await Subject.create({ subjectId: 'DBMS', name: 'Database Systems', semesterId: S3, credits: 4, type: 'Theory' });
  await Student.create([
    { rollno: 'X1-A', name: 'Student A', password, courseId: 'CSE', semesterId: S3, section: 'A' },
    { rollno: 'X1-B', name: 'Student B', password, courseId: 'CSE', semesterId: S3, section: 'A' }
  ]);
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password });
  await Setting.create({ key: 'global' });
  await ResultScheme.create({
    semesterId: S3,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }],
    passPercent: 40
  });
  await giveMarks('X1-A', 20, 50);
  await giveMarks('X1-B', 25, 45);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.ec = await login('examCell', 'EC1');
  tokens.b = await login('student', 'X1-B');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X1 result rows survive a re-finalisation', () => {
  test('a promoted student keeps the published result after the semester is re-finalised', async () => {
    const v1 = await finalize();
    assert.equal(rowOf(v1, 'X1-B').totalMarks, 70);
    assert.equal(rowOf(v1, 'X1-B').carriedFromVersion, undefined);

    // B is promoted; A's external mark is corrected and the result re-finalised.
    await Student.updateOne({ rollno: 'X1-B' }, { $set: { semesterId: S4 } });
    await Marks.updateOne({ rollno: 'X1-A', subjectId: 'DBMS' }, { $set: { external: 60 } });
    const v2 = await finalize();
    assert.equal(v2.version, v1.version + 1);
    assert.equal(rowOf(v2, 'X1-A').totalMarks, 80, 'the student still in the semester gets the new marks');
    assert.equal(rowOf(v2, 'X1-A').carriedFromVersion, undefined);
    const kept = rowOf(v2, 'X1-B');
    assert.ok(kept, "the promoted student's row is kept");
    assert.equal(kept.totalMarks, 70);
    assert.equal(kept.carriedFromVersion, v1.version);
    assert.equal(v2.finalTotals['X1-B']?.total, 70, 'per-student totals are kept too');

    const mine = await call('GET', '/api/results/me', { token: tokens.b });
    assert.equal(mine.status, 200, mine.text);
    const s3 = mine.data.results.find((r) => r.semesterId === S3);
    assert.ok(s3, 'the promoted student still sees the S3 result');
  });

  test('re-finalising with nothing changed does not create another version', async () => {
    const before = await ResultPublication.findOne({ semesterId: S3 }).lean();
    const again = await finalize();
    assert.equal(again.version, before.version);
    assert.equal(again.rows.length, before.rows.length);
  });

  test("the next batch's result keeps the earlier batch and the original version mark", async () => {
    const password = await bcrypt.hash('pass1234', 4);
    await Student.create({ rollno: 'X1-C', name: 'Student C', password, courseId: 'CSE', semesterId: S3, section: 'A' });
    await giveMarks('X1-C', 22, 40);
    const v3 = await finalize();
    assert.equal(rowOf(v3, 'X1-C').totalMarks, 62);
    assert.equal(rowOf(v3, 'X1-A').totalMarks, 80);
    assert.equal(rowOf(v3, 'X1-B').totalMarks, 70);
    assert.equal(rowOf(v3, 'X1-B').carriedFromVersion, 1, 'still marked with the version it was published in');
    assert.equal(v3.rows.filter((r) => r.rollno === 'X1-B').length, 1, 'carried once, never duplicated');
  });
});

describe('X1 carry-forward rules', () => {
  const previous = {
    version: 4, scope: 'final',
    rows: [
      { rollno: 'P', subjectId: 'S1', totalMarks: 50 },
      { rollno: 'P', subjectId: 'S2', totalMarks: 60 },
      { rollno: 'Q', subjectId: 'S1', totalMarks: 70 }
    ],
    finalTotals: { P: { total: 110 }, Q: { total: 70 } }
  };

  test('a student in the new rows gets only the new rows', () => {
    const next = carryForwardRows({ scope: 'final', rows: [{ rollno: 'P', subjectId: 'S1', totalMarks: 55 }], finalTotals: { P: { total: 55 } } }, previous);
    assert.deepEqual(next.rows.filter((r) => r.rollno === 'P').map((r) => r.totalMarks), [55]);
    assert.equal(next.finalTotals.P.total, 55);
    assert.deepEqual(next.rows.filter((r) => r.rollno === 'Q').map((r) => [r.totalMarks, r.carriedFromVersion]), [[70, 4]]);
    assert.equal(next.finalTotals.Q.total, 70);
  });

  test('internal rows are never carried into a final result', () => {
    const fields = { scope: 'final', rows: [{ rollno: 'Q', subjectId: 'S1', totalMarks: 71 }] };
    assert.equal(carryForwardRows(fields, { ...previous, scope: 'internal' }), fields);
  });
});

// X9 (third student portal audit): changing a student's semester, section or
// lab group through the admin placement endpoints overwrote the placement
// without keeping it in semesterHistory, so the student's earlier semester
// (attendance, results, fees) dropped out of reach. Both endpoints now keep it.
// Isolated database: dms_x9place_<pid>_<timestamp>.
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
const Course = await model('Course');
const Semester = await model('Semester');
const Setting = await model('Setting');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_x9place_${process.pid}_${Date.now()}`;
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

const history = async (rollno) => (await Student.findOne({ rollno }).lean()).semesterHistory || [];
const placement = (rollno, json) => call('PUT', `/api/admin/enrolments/${rollno}/placement`, { token: tokens.admin, json });

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' });
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'Semester 3', courseId: 'CSE' },
    { semesterId: 'CSE-S4', name: 'Semester 4', courseId: 'CSE' }
  ]);
  await Admin.create({ username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' });
  const student = (rollno, section, labGroup) => ({
    rollno, name: rollno, password, courseId: 'CSE', semesterId: 'CSE-S3', section, labGroup,
    academicYear: '2026-27', collegeId: 'MAIN', enrolmentStatus: 'Active'
  });
  await Student.create([student('X9-P', 'A', 'A1'), student('X9-N', '', ''), student('X9-S', 'B', 'B1')]);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.p = await login('student', 'X9-P');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X9 admin placement keeps the earlier placement', () => {
  test('moving a student to another semester keeps the old one in history', async () => {
    const res = await placement('X9-P', { semesterId: 'CSE-S4', section: 'A', labGroup: 'A1' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.semesterId, 'CSE-S4');
    const rows = await history('X9-P');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].semesterId, 'CSE-S3');
    assert.equal(rows[0].section, 'A');
    assert.equal(rows[0].labGroup, 'A1');
    assert.equal(rows[0].academicYear, '2026-27');
    assert.ok(rows[0].until, 'the move date is recorded');

    // The earlier semester is still reachable from the student portal.
    const fees = await call('GET', '/api/fees/me', { token: tokens.p });
    assert.equal(fees.status, 200, fees.text);
    assert.ok(fees.data.semesters.some((s) => s.semesterId === 'CSE-S3'), 'S3 still listed');
  });

  test('a section change within the semester is recorded; repeating it adds nothing', async () => {
    const res = await placement('X9-P', { section: 'B' });
    assert.equal(res.status, 200, res.text);
    let rows = await history('X9-P');
    assert.equal(rows.length, 2);
    assert.deepEqual([rows[1].semesterId, rows[1].section], ['CSE-S4', 'A']);
    assert.equal((await placement('X9-P', { section: 'B' })).status, 200);
    rows = await history('X9-P');
    assert.equal(rows.length, 2, 'no change, no entry');
  });

  test('a first placement (blank section) leaves no history entry', async () => {
    const res = await placement('X9-N', { section: 'A', labGroup: 'A1' });
    assert.equal(res.status, 200, res.text);
    assert.equal((await history('X9-N')).length, 0);
  });

  test('an unknown semester is refused and nothing changes', async () => {
    const res = await placement('X9-S', { semesterId: 'NO-SUCH' });
    assert.equal(res.status, 400, res.text);
    const s = await Student.findOne({ rollno: 'X9-S' }).lean();
    assert.equal(s.semesterId, 'CSE-S3');
    assert.equal((s.semesterHistory || []).length, 0);
  });

  test('assign-section keeps the earlier section too', async () => {
    const res = await call('PUT', '/api/admin/enrolments/X9-S/section', {
      token: tokens.admin, json: { section: 'C', labGroup: 'C1', authority: 'College Admin' }
    });
    assert.equal(res.status, 200, res.text);
    const rows = await history('X9-S');
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].semesterId, rows[0].section, rows[0].labGroup], ['CSE-S3', 'B', 'B1']);
  });

  test('two concurrent moves never lose a history entry', async () => {
    const [a, b] = await Promise.all([placement('X9-S', { section: 'D' }), placement('X9-S', { section: 'E' })]);
    for (const r of [a, b]) assert.ok([200, 409].includes(r.status), r.text);
    const accepted = [a, b].filter((r) => r.status === 200).length;
    assert.equal((await history('X9-S')).length, 1 + accepted);
  });
});

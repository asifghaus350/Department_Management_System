// X6 (third student portal audit): assignment recipients were fixed when the
// assignment was created, so a student who joined the section (new admission,
// transfer, section change) afterwards never received it. A whole-scope
// assignment that is still open now reaches them when they open their
// assignments or dashboard. Isolated database: dms_x6late_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Student = await model('Student');
const Faculty = await model('Faculty');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const TeachingAllocation = await model('TeachingAllocation');
const Assignment = await model('Assignment');
const FacultyAssignment = await model('FacultyAssignment');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_x6late_${process.pid}_${Date.now()}`;
const SEM = 'CSE-S3';
let server;
let base;
let password;
const tokens = {};
const masters = {};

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

const day = (n) => new Date(Date.now() + n * 86400000);
const student = (rollno, section, extra = {}) => ({
  rollno, name: rollno, password, courseId: 'CSE', semesterId: SEM, section, labGroup: '',
  session: '2025-29', enrolmentStatus: 'Active', collegeId: 'MAIN', ...extra
});
const recipients = async (id) => (await Assignment.find({ facultyAssignmentId: id }).select('rollno -_id').lean()).map((r) => r.rollno).sort();
const myAssignments = async (rollno) => {
  const res = await call('GET', '/api/assignments', { token: await login('student', rollno) });
  assert.equal(res.status, 200, res.text);
  return res.data.map((a) => a.assignmentName);
};

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Assignment.init();
  password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', collegeId: 'MAIN' });
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE' });
  await Subject.create({ subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, courseId: 'CSE', type: 'Theory' });
  await Student.create([student('X6-A1', 'A'), student('X6-B1', 'B')]);
  await Faculty.create({ facultyId: 'FK', name: 'Prof Khan', password, departmentId: 'CSE', collegeId: 'MAIN' });
  await TeachingAllocation.create({
    facultyId: 'FK', subjectId: 'DBMS', semesterId: SEM, courseId: 'CSE', batch: '2025-29', section: 'A', status: 'Approved'
  });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.fk = await login('faculty', 'FK');

  const create = async (key, body) => {
    const res = await call('POST', '/api/assignments', { token: tokens.fk, json: { subjectId: 'DBMS', section: 'A', ...body } });
    assert.equal(res.status, 201, res.text);
    masters[key] = res.data._id;
  };
  await create('open', { assignmentName: 'Open for section A', dueDate: day(7).toISOString() });
  await create('picked', { assignmentName: 'Only A1', dueDate: day(7).toISOString(), rollnos: ['X6-A1'] });
  await create('closed', { assignmentName: 'Already closed', dueDate: day(-3).toISOString() });
  // An assignment created before openScope existed.
  await create('legacy', { assignmentName: 'Legacy', dueDate: day(7).toISOString() });
  await FacultyAssignment.updateOne({ _id: masters.legacy }, { $unset: { openScope: '' } });
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X6 assignments reach students who join the scope later', () => {
  test('at creation only the students then in section A are recipients', async () => {
    assert.deepEqual(await recipients(masters.open), ['X6-A1']);
    const master = await FacultyAssignment.findById(masters.open).lean();
    assert.equal(master.openScope, true);
    assert.equal((await FacultyAssignment.findById(masters.picked).lean()).openScope, false);
  });

  test('a student admitted to section A later receives the open whole-scope assignment only', async () => {
    await Student.create(student('X6-LATE', 'A'));
    const names = await myAssignments('X6-LATE');
    assert.deepEqual(names, ['Open for section A'], 'not the hand-picked, closed or legacy ones');
    assert.deepEqual(await recipients(masters.open), ['X6-A1', 'X6-LATE']);
    // Opening the page again adds nothing.
    await myAssignments('X6-LATE');
    assert.deepEqual(await recipients(masters.open), ['X6-A1', 'X6-LATE']);
  });

  test('a student moved into section A receives it through the dashboard', async () => {
    assert.deepEqual(await myAssignments('X6-B1'), [], 'section B is not in scope');
    await Student.updateOne({ rollno: 'X6-B1' }, { $set: { section: 'A' } });
    const res = await call('GET', '/api/dashboard/student', { token: await login('student', 'X6-B1') });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.assignments.pending, 1);
    assert.deepEqual(await recipients(masters.open), ['X6-A1', 'X6-B1', 'X6-LATE']);
  });

  test('a student who is not active, or is in another section, receives nothing', async () => {
    await Student.create([student('X6-WD', 'A', { enrolmentStatus: 'Withdrawn' }), student('X6-C1', 'C')]);
    assert.deepEqual(await myAssignments('X6-C1'), []);
    await myAssignments('X6-WD').catch(() => {});
    assert.equal(await Assignment.countDocuments({ rollno: { $in: ['X6-WD', 'X6-C1'] } }), 0);
  });
});

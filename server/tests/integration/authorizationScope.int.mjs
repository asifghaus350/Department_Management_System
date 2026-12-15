// Authorization scope regression coverage. Each test uses a new database and
// verifies that college ownership is enforced on both reads and mutations.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_authorization_scope_${Date.now()}`;
let server;
let base;
let adminA;
let studentB;
let facultyB;

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(base + url, { method, headers, body });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}

async function login(username) {
  const response = await call('POST', '/api/auth/login', {
    json: { usertype: 'admin', username, password: 'pass1234' }
  });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Admin.create([
    { username: 'scope-admin-a', name: 'Scope Admin A', password, collegeId: 'COL-A' },
    { username: 'scope-admin-b', name: 'Scope Admin B', password, collegeId: 'COL-B' }
  ]);
  await Course.create([
    { courseId: 'SCOPE-CSE-A', name: 'CSE A', collegeId: 'COL-A' },
    { courseId: 'SCOPE-CSE-B', name: 'CSE B', collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'SCOPE-ST-A', name: 'Student A', password, courseId: 'SCOPE-CSE-A', collegeId: 'COL-A' },
    { rollno: 'SCOPE-ST-B', name: 'Student B', password, courseId: 'SCOPE-CSE-B', collegeId: 'COL-B' }
  ]);
  await Faculty.create([
    { facultyId: 'SCOPE-F-A', name: 'Faculty A', password, departmentId: 'SCOPE-CSE-A', collegeId: 'COL-A' },
    { facultyId: 'SCOPE-F-B', name: 'Faculty B', password, departmentId: 'SCOPE-CSE-B', collegeId: 'COL-B' }
  ]);
  await FeeStructure.create({
    courseId: 'SCOPE-CSE-B', semesterId: 'SCOPE-S3-B',
    heads: [{ name: 'Tuition', amount: 1000 }],
    dueDate: new Date(Date.now() + 86400000)
  });
  studentB = await Student.findOne({ rollno: 'SCOPE-ST-B' });
  facultyB = await Faculty.findOne({ facultyId: 'SCOPE-F-B' });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  adminA = await login('scope-admin-a');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('College authorization scope', () => {
  test('cross-college student and faculty records are not listed or opened', async () => {
    const students = await call('GET', '/api/students', { token: adminA });
    assert.equal(students.status, 200);
    assert.deepEqual(students.data.map((row) => row.rollno), ['SCOPE-ST-A']);

    const student = await call('GET', `/api/students/${studentB._id}`, { token: adminA });
    assert.equal(student.status, 404);

    const faculty = await call('GET', '/api/faculty', { token: adminA });
    assert.equal(faculty.status, 200);
    assert.deepEqual(faculty.data.map((row) => row.facultyId), ['SCOPE-F-A']);
  });

  test('cross-college update and delete attempts do not mutate records', async () => {
    const update = await call('PUT', `/api/students/${studentB._id}`, {
      token: adminA, json: { name: 'Should Not Change' }
    });
    assert.equal(update.status, 404);
    assert.equal((await Student.findById(studentB._id).lean()).name, 'Student B');

    const remove = await call('DELETE', `/api/faculty/${facultyB._id}`, { token: adminA });
    assert.equal(remove.status, 404);
    assert.ok(await Faculty.exists({ _id: facultyB._id }));
  });

  test('account creation cannot override the authenticated college', async () => {
    const created = await call('POST', '/api/students', {
      token: adminA,
      json: {
        rollno: 'SCOPE-ST-NEW', name: 'New Student', password: 'pass1234',
        collegeId: 'COL-B', courseId: 'SCOPE-CSE-B'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.collegeId, 'COL-A');
    assert.equal((await Student.findOne({ rollno: 'SCOPE-ST-NEW' }).lean()).collegeId, 'COL-A');
  });

  test('fee account lookup cannot cross the authenticated college', async () => {
    const account = await call('GET', '/api/fees/student/SCOPE-ST-B', { token: adminA });
    assert.equal(account.status, 404);
  });
});

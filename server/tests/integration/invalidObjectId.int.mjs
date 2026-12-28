// Invalid ObjectId :id parameter regression coverage.
// Isolated database: dms_invobj_<pid>_<timestamp>. Never touches shared data.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Announcement } = await import('../../src/models/Announcement.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_invobj_${process.pid}_${Date.now()}`;
const BAD_ID = 'not-an-id';
let server;
let base;
let adminToken;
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
  return { status: res.status, data };
}

async function expectNotFound(method, url, { token = adminToken, json } = {}) {
  const res = await call(method, url, { token, json });
  assert.equal(res.status, 404, `${method} ${url} should return 404, got ${res.status}: ${JSON.stringify(res.data)}`);
  assert.ok(res.data && typeof res.data.message === 'string' && res.data.message.length > 0,
    `${method} ${url} should return a JSON error message`);
  return res;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Promise.all([
    Course.init(), Semester.init(), Subject.init(), Student.init(), Faculty.init(), Announcement.init()
  ]);
  const [student, faculty, course, semester, subject, announcement] = await Promise.all([
    Student.create({
      rollno: 'S1', name: 'Student One', password, courseId: 'CSE', schoolId: 'ENG',
      semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active'
    }),
    Faculty.create({
      facultyId: 'F1', name: 'Prof One', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN'
    }),
    Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' }),
    Semester.create({ semesterId: 'CSE-S3', name: 'Semester 3', courseId: 'CSE' }),
    Subject.create({ subjectId: 'DBMS', name: 'Database Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 }),
    Announcement.create({ title: 'Notice', content: 'Welcome', published: true })
  ]);
  await Admin.create({ username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' });
  ids.student = String(student._id);
  ids.faculty = String(faculty._id);
  ids.course = String(course._id);
  ids.semester = String(semester._id);
  ids.subject = String(subject._id);
  ids.announcement = String(announcement._id);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await call('POST', '/api/auth/login', { json: { usertype: 'admin', username: 'ADM', password: 'pass1234' } });
  assert.equal(res.status, 200, `admin login failed: ${JSON.stringify(res.data)}`);
  adminToken = res.data.token;
});

after(async () => {
  try { await mongoose.connection.dropDatabase(); } catch { /* setup may have failed before connect */ }
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('Invalid ObjectId :id routes return 404 instead of 500', () => {
  test('students: GET, PUT and DELETE /:id with non-ObjectId', async () => {
    await expectNotFound('GET', `/api/students/${BAD_ID}`);
    await expectNotFound('PUT', `/api/students/${BAD_ID}`, { json: { name: 'Nope' } });
    await expectNotFound('DELETE', `/api/students/${BAD_ID}`);
  });

  test('faculty: GET, PUT and DELETE /:id with non-ObjectId', async () => {
    await expectNotFound('GET', `/api/faculty/${BAD_ID}`);
    await expectNotFound('PUT', `/api/faculty/${BAD_ID}`, { json: { name: 'Nope' } });
    await expectNotFound('DELETE', `/api/faculty/${BAD_ID}`);
  });

  test('catalog (shared crudHandlers): courses, semesters, subjects, exams', async () => {
    for (const resource of ['courses', 'semesters', 'subjects', 'exams']) {
      await expectNotFound('PUT', `/api/${resource}/${BAD_ID}`, { json: { name: 'Nope' } });
      await expectNotFound('DELETE', `/api/${resource}/${BAD_ID}`);
    }
  });

  test('announcements: GET, PUT and DELETE /:id with non-ObjectId', async () => {
    await expectNotFound('GET', `/api/announcements/${BAD_ID}`);
    await expectNotFound('PUT', `/api/announcements/${BAD_ID}`, { json: { content: 'Nope' } });
    await expectNotFound('DELETE', `/api/announcements/${BAD_ID}`);
  });

  test('other /:id routes fixed by the central CastError mapping', async () => {
    await expectNotFound('PUT', `/api/notifications/${BAD_ID}/read`);
    await expectNotFound('DELETE', `/api/notifications/${BAD_ID}`);
    await expectNotFound('GET', `/api/timetable-changes/${BAD_ID}`);
    await expectNotFound('GET', `/api/attendance/sessions/${BAD_ID}`);
    await expectNotFound('GET', `/api/attendance/sessions/${BAD_ID}/history`);
    await expectNotFound('GET', `/api/fees/receipt/${BAD_ID}`);
    // Role/permission-gated routes may return 403 for the fixture admin, but
    // must never surface as a 500 CastError.
    for (const url of [
      `/api/academic/escalations/${BAD_ID}`,
      `/api/certificates/${BAD_ID}/print`,
      `/api/assignments/${BAD_ID}/receipt`,
      `/api/dean/shared-requests/${BAD_ID}`,
      `/api/dean/shared-requests/${BAD_ID}/context`
    ]) {
      const res = await call('GET', url, { token: adminToken });
      assert.notEqual(res.status, 500, `${url} returned 500: ${JSON.stringify(res.data)}`);
    }
    await expectNotFound('DELETE', `/api/hods/${BAD_ID}`);
    await expectNotFound('DELETE', `/api/deans/${BAD_ID}`);
    await expectNotFound('DELETE', `/api/exam-cells/${BAD_ID}`);
    await expectNotFound('DELETE', `/api/timetable/${BAD_ID}`);
    await expectNotFound('DELETE', `/api/allotments/${BAD_ID}`);
    await expectNotFound('PUT', `/api/events/${BAD_ID}`, { json: { title: 'Nope' } });
    await expectNotFound('DELETE', `/api/events/${BAD_ID}`);
    await expectNotFound('PUT', `/api/leave-requests/${BAD_ID}/review`, { json: { status: 'Approved' } });
    await expectNotFound('PUT', `/api/library/books/${BAD_ID}`, { json: { title: 'Nope' } });
    await expectNotFound('DELETE', `/api/library/books/${BAD_ID}`);
    await expectNotFound('PUT', `/api/hostel/rooms/${BAD_ID}`, { json: { roomNo: 'Nope' } });
    await expectNotFound('DELETE', `/api/hostel/rooms/${BAD_ID}`);
    await expectNotFound('PUT', `/api/transport/buses/${BAD_ID}`, { json: { busNo: 'Nope' } });
    await expectNotFound('DELETE', `/api/transport/buses/${BAD_ID}`);
    await expectNotFound('DELETE', `/api/admin/setup/departments/${BAD_ID}`);
  });

  test('every GET route containing :id never returns 500 for an admin token', async () => {
    const routesFile = fileURLToPath(new URL('../../src/routes/index.js', import.meta.url));
    const source = fs.readFileSync(routesFile, 'utf8');
    const paths = [...source.matchAll(/router\.get\('([^']*:[^']*)'/g)]
      .map((m) => m[1])
      .filter((p) => p.includes(':id'));
    assert.ok(paths.length >= 10, `expected to discover GET /:id routes, found ${paths.length}`);
    const failures = [];
    for (const route of paths) {
      const url = `/api${route.replace(/:id/g, BAD_ID)}`;
      const res = await call('GET', url, { token: adminToken });
      if (res.status === 500) failures.push(url);
      assert.notEqual(res.status, 500, `${url} returned 500`);
    }
    assert.deepEqual(failures, [], `GET /:id routes returning 500: ${failures.join(', ')}`);
  });

  test('valid ObjectId behaviour is unchanged', async () => {
    const student = await call('GET', `/api/students/${ids.student}`, { token: adminToken });
    assert.equal(student.status, 200, JSON.stringify(student.data));
    assert.equal(student.data.rollno, 'S1');

    const faculty = await call('GET', `/api/faculty/${ids.faculty}`, { token: adminToken });
    assert.equal(faculty.status, 200, JSON.stringify(faculty.data));
    assert.equal(faculty.data.facultyId, 'F1');

    const announcement = await call('GET', `/api/announcements/${ids.announcement}`, { token: adminToken });
    assert.equal(announcement.status, 200, JSON.stringify(announcement.data));
    assert.equal(announcement.data.content, 'Welcome');

    const course = await call('PUT', `/api/courses/${ids.course}`, { token: adminToken, json: { name: 'Computer Science (updated)' } });
    assert.equal(course.status, 200, JSON.stringify(course.data));
    assert.equal(course.data.name, 'Computer Science (updated)');

    const subject = await call('PUT', `/api/subjects/${ids.subject}`, { token: adminToken, json: { name: 'Database Systems (updated)' } });
    assert.equal(subject.status, 200, JSON.stringify(subject.data));
    assert.equal(subject.data.name, 'Database Systems (updated)');
  });
});

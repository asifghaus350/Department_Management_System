// Integration tests for the student portal: profile permissions, correction
// approval, contact verification and record-ownership checks.
// Needs a MongoDB server. Uses its own throw-away database and drops it at the end.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { uploadDir } = await import('../../src/config/upload.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Marks } = await import('../../src/models/Marks.js');
const { default: Assignment } = await import('../../src/models/Assignment.js');
const { default: Announcement } = await import('../../src/models/Announcement.js');
const { default: ProfileChangeRequest } = await import('../../src/models/ProfileChangeRequest.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_portal_test_${Date.now()}`;
let server;
let base;
const createdFiles = [];

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(usertype, username, password) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password } });
  assert.equal(res.status, 200, `login ${username}`);
  return res.data.token;
}

function writeUpload(name, content = 'test file') {
  fs.writeFileSync(path.join(uploadDir, name), content);
  createdFiles.push(name);
  return `/uploads/${name}`;
}

const pdf = (name) => new Blob(['%PDF-1.4 test'], { type: 'application/pdf' });

const tokens = {};

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const hash = await bcrypt.hash('pass1234', 4);
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', courseType: 'B.Tech', schoolId: 'SOE' },
    { courseId: 'ECE', name: 'Electronics', courseType: 'B.Tech', schoolId: 'SOE' }
  ]);
  await Student.create([
    { rollno: 'A001', name: 'Student A', password: hash, courseId: 'CSE', semesterId: 'CSE-S3', section: 'A', labGroup: 'A1' },
    { rollno: 'B001', name: 'Student B', password: hash, courseId: 'CSE', semesterId: 'CSE-S3', section: 'B', labGroup: 'B2' }
  ]);
  await Hod.create([
    { hodId: 'HCSE', name: 'HOD CSE', password: hash, departmentId: 'CSE', schoolId: 'SOE' },
    { hodId: 'HECE', name: 'HOD ECE', password: hash, departmentId: 'ECE', schoolId: 'SOE' }
  ]);

  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;

  tokens.a = await login('student', 'A001', 'pass1234');
  tokens.b = await login('student', 'B001', 'pass1234');
  tokens.hodCse = await login('hod', 'HCSE', 'pass1234');
  tokens.hodEce = await login('hod', 'HECE', 'pass1234');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
  for (const name of createdFiles) fs.rmSync(path.join(uploadDir, name), { force: true });
});

describe('profile', () => {
  test('shows the enrolment record with academic context', async () => {
    const res = await call('GET', '/api/profile', { token: tokens.a });
    assert.equal(res.status, 200);
    assert.equal(res.data.rollno, 'A001');
    assert.equal(res.data.enrolmentStatus, 'Active');
    assert.equal(res.data.academic.programme, 'B.Tech');
    assert.equal(res.data.academic.department, 'Computer Science');
    assert.equal(res.data.labGroup, 'A1');
    assert.equal(res.data.password, undefined);
  });

  test('student cannot directly change official or verified fields', async () => {
    const res = await call('PUT', '/api/profile', {
      token: tokens.a, json: { name: 'Hacked', phone: '9999999999', rollno: 'Z9', semesterId: 'X' }
    });
    assert.equal(res.status, 400);
    const doc = await Student.findOne({ rollno: 'A001' }).lean();
    assert.equal(doc.name, 'Student A');
    assert.equal(doc.phone, undefined);
  });

  test('student can update address and emergency contact', async () => {
    const res = await call('PUT', '/api/profile', {
      token: tokens.a, json: { address: 'Hostel 2', emergencyContactPhone: '9876543210' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.address, 'Hostel 2');
  });

  test('student photo cannot be replaced without approval', async () => {
    const form = new FormData();
    form.append('photo', new Blob(['png'], { type: 'image/png' }), 'me.png');
    const res = await call('POST', '/api/profile/photo', { token: tokens.a, form });
    assert.equal(res.status, 403);
  });

  test('notification preferences are saved', async () => {
    const res = await call('PUT', '/api/profile/preferences', { token: tokens.a, json: { fees: false, email: true } });
    assert.equal(res.status, 200);
    assert.equal(res.data.notificationPrefs.fees, false);
    assert.equal(res.data.notificationPrefs.email, true);
    assert.equal(res.data.notificationPrefs.exams, true);
  });
});

describe('contact verification', () => {
  test('mobile number is saved only after the correct code', async () => {
    const start = await call('POST', '/api/profile/verify/start', {
      token: tokens.a, json: { field: 'phone', value: '98765 43210' }
    });
    assert.equal(start.status, 200);
    assert.match(start.data.devCode, /^\d{6}$/);

    const wrong = await call('POST', '/api/profile/verify/confirm', {
      token: tokens.a, json: { field: 'phone', code: start.data.devCode === '000000' ? '111111' : '000000' }
    });
    assert.equal(wrong.status, 400);
    assert.equal((await Student.findOne({ rollno: 'A001' }).lean()).phone, undefined);

    const ok = await call('POST', '/api/profile/verify/confirm', {
      token: tokens.a, json: { field: 'phone', code: start.data.devCode }
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.phone, '9876543210');
    assert.ok(ok.data.phoneVerifiedAt);
  });

  test('a code cannot be reused', async () => {
    const res = await call('POST', '/api/profile/verify/confirm', { token: tokens.a, json: { field: 'phone', code: '123456' } });
    assert.equal(res.status, 400);
  });
});

describe('official name correction', () => {
  let requestId;
  let documentUrl;

  test('needs a supporting document', async () => {
    const form = new FormData();
    form.append('field', 'name');
    form.append('value', 'Student A Kumar');
    form.append('reason', 'Spelling as per 10th certificate');
    const res = await call('POST', '/api/profile-requests', { token: tokens.a, form });
    assert.equal(res.status, 400);
  });

  test('is submitted with a document and the official name stays unchanged', async () => {
    const form = new FormData();
    form.append('field', 'name');
    form.append('value', 'Student A Kumar');
    form.append('reason', 'Spelling as per 10th certificate');
    form.append('documents', pdf(), 'certificate.pdf');
    const res = await call('POST', '/api/profile-requests', { token: tokens.a, form });
    assert.equal(res.status, 201);
    assert.equal(res.data.currentValue, 'Student A');
    assert.equal(res.data.departmentId, 'CSE');
    assert.match(res.data.reference, /^PCR-/);
    requestId = res.data._id;
    documentUrl = res.data.documents[0].file;
    createdFiles.push(path.basename(documentUrl));
    assert.equal((await Student.findOne({ rollno: 'A001' }).lean()).name, 'Student A');
  });

  test('a second pending request for the same field is refused', async () => {
    const form = new FormData();
    form.append('field', 'name');
    form.append('value', 'Another');
    form.append('reason', 'Again');
    form.append('documents', pdf(), 'certificate.pdf');
    const res = await call('POST', '/api/profile-requests', { token: tokens.a, form });
    assert.equal(res.status, 409);
  });

  test('evidence is visible to the owner and the department HOD only', async () => {
    assert.equal((await call('GET', `${documentUrl}?token=${tokens.a}`)).status, 200);
    assert.equal((await call('GET', `${documentUrl}?token=${tokens.hodCse}`)).status, 200);
    assert.equal((await call('GET', `${documentUrl}?token=${tokens.b}`)).status, 404);
    assert.equal((await call('GET', `${documentUrl}?token=${tokens.hodEce}`)).status, 404);
    assert.equal((await call('GET', documentUrl)).status, 401);
  });

  test('another department HOD cannot see or decide it', async () => {
    const list = await call('GET', '/api/profile-requests/all', { token: tokens.hodEce });
    assert.equal(list.status, 200);
    assert.equal(list.data.length, 0);
    const decide = await call('PUT', `/api/profile-requests/${requestId}/review`, {
      token: tokens.hodEce, json: { status: 'approved' }
    });
    assert.equal(decide.status, 404);
  });

  test('a student cannot review requests', async () => {
    const res = await call('PUT', `/api/profile-requests/${requestId}/review`, {
      token: tokens.b, json: { status: 'approved' }
    });
    assert.equal(res.status, 403);
  });

  test('department HOD approval updates the official record', async () => {
    const list = await call('GET', '/api/profile-requests/all', { token: tokens.hodCse });
    assert.equal(list.data.length, 1);
    const res = await call('PUT', `/api/profile-requests/${requestId}/review`, {
      token: tokens.hodCse, json: { status: 'approved', reviewNote: 'Verified with certificate' }
    });
    assert.equal(res.status, 200);
    assert.equal((await Student.findOne({ rollno: 'A001' }).lean()).name, 'Student A Kumar');
  });

  test('shows up in My Requests for the owner only', async () => {
    const mine = await call('GET', '/api/student/requests', { token: tokens.a });
    assert.equal(mine.status, 200);
    assert.equal(mine.data.length, 1);
    assert.equal(mine.data[0].status, 'approved');
    const other = await call('GET', '/api/student/requests', { token: tokens.b });
    assert.equal(other.data.length, 0);
  });
});

describe('record ownership', () => {
  test('marks of another student cannot be listed', async () => {
    await Marks.create({ rollno: 'B001', subjectId: 'DBMS', marksObtained: 70, session: '2025' });
    const res = await call('GET', '/api/marks?rollno=B001', { token: tokens.a });
    assert.equal(res.status, 200);
    assert.equal(res.data.length, 0);
  });

  test('another student assignment file cannot be downloaded', async () => {
    const url = writeUpload(`test-${Date.now()}-b-answer.pdf`);
    await Assignment.create({ rollno: 'B001', assignmentName: 'DBMS 1', submissionFile: url, facultyAssignmentId: new mongoose.Types.ObjectId() });
    assert.equal((await call('GET', `${url}?token=${tokens.b}`)).status, 200);
    assert.equal((await call('GET', `${url}?token=${tokens.a}`)).status, 404);
    assert.equal((await call('GET', url)).status, 401);
  });

  test('assignment of another student cannot be edited', async () => {
    const doc = await Assignment.create({ rollno: 'B001', assignmentName: 'DBMS 2', facultyAssignmentId: new mongoose.Types.ObjectId() });
    const res = await call('PUT', `/api/assignments/${doc._id}`, { token: tokens.a, json: { answer: 'x' } });
    assert.equal(res.status, 404);
  });

  test('submission after the deadline is refused', async () => {
    const doc = await Assignment.create({ rollno: 'A001', assignmentName: 'Old', dueDate: new Date('2020-01-01'), facultyAssignmentId: new mongoose.Types.ObjectId() });
    const form = new FormData();
    form.append('file', pdf(), 'late.pdf');
    const res = await call('POST', `/api/assignments/${doc._id}/submit`, { token: tokens.a, form });
    assert.equal(res.status, 403);
    assert.equal((await Assignment.findById(doc._id).lean()).submissionFile, undefined);
  });

  test('a notice for another section cannot be opened by id', async () => {
    const notice = await Announcement.create({ content: 'Section B only', audienceScope: 'section', section: 'B' });
    assert.equal((await call('GET', `/api/announcements/${notice._id}`, { token: tokens.a })).status, 404);
    assert.equal((await call('GET', `/api/announcements/${notice._id}`, { token: tokens.b })).status, 200);
  });

  test('path tricks on file names are rejected', async () => {
    const res = await call('GET', `/uploads/..%2Fpackage.json?token=${tokens.a}`);
    assert.equal(res.status, 404);
  });

  test('request evidence of another student is not exposed through the request list', async () => {
    const res = await call('GET', '/api/profile-requests', { token: tokens.b });
    assert.equal(res.status, 200);
    assert.equal(res.data.length, 0);
    assert.equal(await ProfileChangeRequest.countDocuments({ identifier: 'B001' }), 0);
  });
});

// Integration tests: student services — library, placements, projects,
// certificates and enabled-service gating.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Book } = await import('../../src/models/Book.js');
const { default: BookIssue } = await import('../../src/models/BookIssue.js');
const { default: Setting } = await import('../../src/models/Setting.js');
const { default: PlacementDrive } = await import('../../src/models/PlacementDrive.js');
const { default: PlacementApplication } = await import('../../src/models/PlacementApplication.js');
const { default: Project } = await import('../../src/models/Project.js');
const { default: ProjectSubmission } = await import('../../src/models/ProjectSubmission.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_services_test_${Date.now()}`;
let server;
let base;
const tokens = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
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
  await Course.create({ courseId: 'CS', name: 'Computer Science' });
  await Semester.create({ semesterId: 'S3', name: 'Semester 3', courseId: 'CS' });
  await Student.create([
    { rollno: 'ST1', name: 'Student One', password, courseId: 'CS', semesterId: 'S3', percentage: 75, section: 'A' },
    { rollno: 'ST2', name: 'Student Two', password, courseId: 'CS', semesterId: 'S3', percentage: 45, section: 'A' }
  ]);
  await Faculty.create({ facultyId: 'FT1', name: 'Guide One', password, departmentId: 'CS' });
  await Admin.create({ username: 'admin', name: 'Admin', password });
  await Setting.create({
    key: 'global',
    services: { library: true, placements: true, projects: true, certificates: true, hostel: false, transport: false }
  });
  const book = await Book.create({ title: 'DBMS', copies: 3, available: 2 });
  await BookIssue.create({
    bookId: book._id, title: 'DBMS', memberId: 'ST1', memberName: 'Student One', memberRole: 'student',
    issueDate: new Date(Date.now() - 30 * 86400000), dueDate: new Date(Date.now() - 10 * 86400000)
  });
  await PlacementDrive.create([
    {
      driveId: 'DRV1', company: 'Infosys', role: 'Engineer', applicationDeadline: new Date(Date.now() + 86400000),
      status: 'Published', eligibility: { courseIds: ['CS'], minPercentage: 60, semesters: [] }
    },
    {
      driveId: 'DRV2', company: 'TCS', role: 'Engineer', applicationDeadline: new Date(Date.now() + 86400000),
      status: 'Draft', eligibility: { courseIds: [], minPercentage: 0, semesters: [] }
    }
  ]);
  await Project.create({
    projectId: 'PRJ1', title: 'Capstone', team: ['ST1'], guideId: 'FT1', guideName: 'Guide One',
    milestones: [{ title: 'Proposal', dueDate: null, description: '' }], status: 'Active'
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.s1 = await login('student', 'ST1');
  tokens.s2 = await login('student', 'ST2');
  tokens.admin = await login('admin', 'admin');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Student services', () => {
  test('enabled services endpoint reflects college config', async () => {
    const r = await call('GET', '/api/services', { token: tokens.s1 });
    assert.equal(r.status, 200);
    assert.equal(r.data.library, true);
    assert.equal(r.data.placements, true);
    assert.equal(r.data.hostel, false);
  });

  // Step S5 (Student_Portal_Issue_List.md): a student may only request a
  // return; the library confirms receipt, which frees the copy and fixes the
  // fine. Previously this test asserted that the student's own call returned
  // the book, which let a student stop fines while still holding it.
  test('library shows issued books with overdue computed; student requests return, library confirms', async () => {
    const before = await call('GET', '/api/student/library', { token: tokens.s1 });
    assert.equal(before.data.rows.length, 1);
    assert.equal(before.data.rows[0].statusLabel, 'Overdue');
    assert.equal(before.data.summary.overdue, 1);
    const list = await call('GET', '/api/library/issues', { token: tokens.s1 });
    const id = list.data.rows[0]._id;
    const denied = await call('POST', `/api/student/library/return/${id}`, { token: tokens.s2 });
    assert.equal(denied.status, 404);
    const requested = await call('POST', `/api/student/library/return/${id}`, { token: tokens.s1 });
    assert.equal(requested.status, 200);
    assert.equal(requested.data.status, 'Issued', 'the student cannot close the issue');
    assert.ok(requested.data.returnRequestedAt);
    assert.equal((await Book.findOne({ title: 'DBMS' }).lean()).available, 2, 'copy not freed before receipt');
    const again = await call('POST', `/api/student/library/return/${id}`, { token: tokens.s1 });
    assert.equal(again.status, 409);
    const view = await call('GET', '/api/student/library', { token: tokens.s1 });
    assert.equal(view.data.rows[0].statusLabel, 'Return requested');
    const studentConfirm = await call('POST', `/api/library/return/${id}`, { token: tokens.s1 });
    assert.equal(studentConfirm.status, 403, 'only the library confirms receipt');
    const confirmed = await call('POST', `/api/library/return/${id}`, { token: tokens.admin });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.data.status, 'Returned');
    assert.ok(confirmed.data.fine > 0);
    assert.equal(confirmed.data.receivedBy, 'admin');
    const book = await Book.findOne({ title: 'DBMS' }).lean();
    assert.equal(book.available, 3);
    const twice = await call('POST', `/api/library/return/${id}`, { token: tokens.admin });
    assert.equal(twice.status, 400);
    assert.equal((await Book.findOne({ title: 'DBMS' }).lean()).available, 3, 'copy freed only once');
  });

  test('placements show only eligible published drives; apply works and blocks duplicate', async () => {
    const r = await call('GET', '/api/student/placements', { token: tokens.s1 });
    assert.equal(r.status, 200);
    assert.equal(r.data.rows.length, 1, 'only eligible published DRV1');
    assert.equal(r.data.rows[0].driveId, 'DRV1');
    assert.equal(r.data.rows[0].canApply, true);
    const applied = await call('POST', '/api/student/placements/DRV1/apply', { token: tokens.s1 });
    assert.equal(applied.status, 201);
    assert.equal(applied.data.status, 'Applied');
    const duplicate = await call('POST', '/api/student/placements/DRV1/apply', { token: tokens.s1 });
    assert.equal(duplicate.status, 409);
    // ST2 has 45% (<60) — not eligible
    const r2 = await call('GET', '/api/student/placements', { token: tokens.s2 });
    assert.equal(r2.data.rows.length, 0);
    const denied = await call('POST', '/api/student/placements/DRV1/apply', { token: tokens.s2 });
    assert.equal(denied.status, 403);
  });

  test('admin can change application status and student sees it', async () => {
    const apps = await call('GET', '/api/admin/placements/applications', { token: tokens.admin });
    assert.equal(apps.data.length, 1);
    const changed = await call('PUT', `/api/admin/placements/applications/${apps.data[0]._id}/status`, {
      token: tokens.admin, json: { status: 'Shortlisted' }
    });
    assert.equal(changed.data.status, 'Shortlisted');
    const mine = await call('GET', '/api/student/placements', { token: tokens.s1 });
    assert.equal(mine.data.rows[0].application.status, 'Shortlisted');
  });

  test('projects show assigned team, guide and milestones; student submits and guide feedback', async () => {
    const r = await call('GET', '/api/student/projects', { token: tokens.s1 });
    assert.equal(r.status, 200);
    assert.equal(r.data.length, 1);
    assert.equal(r.data[0].guideName, 'Guide One');
    assert.equal(r.data[0].milestones.length, 1);
    const submit = await call('POST', '/api/student/projects/PRJ1/submissions', {
      token: tokens.s1, json: { milestoneTitle: 'Proposal', note: 'Here is my proposal' }
    });
    assert.equal(submit.status, 201);
    const projects = await call('GET', '/api/admin/projects', { token: tokens.admin });
    const submission = projects.data.find((p) => p.projectId === 'PRJ1').submissions[0];
    assert.ok(submission);
    const review = await call('PUT', `/api/admin/projects/submissions/${submission._id}/review`, {
      token: tokens.admin, json: { feedback: 'Looks good', status: 'Reviewed' }
    });
    assert.equal(review.data.status, 'Reviewed');
    const mine = await call('GET', '/api/student/projects', { token: tokens.s1 });
    assert.equal(mine.data[0].submissions[0].feedback, 'Looks good');
    // ST2 is not on the team
    const other = await call('GET', '/api/student/projects', { token: tokens.s2 });
    assert.equal(other.data.length, 0);
    const denied = await call('POST', '/api/student/projects/PRJ1/submissions', {
      token: tokens.s2, json: { milestoneTitle: 'Proposal' }
    });
    assert.equal(denied.status, 404);
  });

  test('certificate options show types and requirements', async () => {
    const r = await call('GET', '/api/student/certificates/options', { token: tokens.s1 });
    assert.equal(r.status, 200);
    assert.ok(r.data.some((t) => t.type === 'Bonafide' && t.requirements.length));
  });

  test('disabled service returns 403 and exposes no data', async () => {
    await Setting.findOneAndUpdate({ key: 'global' }, { $set: { 'services.library': false } });
    const r = await call('GET', '/api/student/library', { token: tokens.s1 });
    assert.equal(r.status, 403);
    const options = await call('GET', '/api/services', { token: tokens.s1 });
    assert.equal(options.data.library, false);
  });
});

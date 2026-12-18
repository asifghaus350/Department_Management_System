// College Admin: actionable dashboard counts → filtered list → authorised action.
// Verifies that each action records both the decision authority and the system entry.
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
const { default: StaffInvitation } = await import('../../src/models/StaffInvitation.js');
const { default: ImportBatch } = await import('../../src/models/ImportBatch.js');
const { default: ProfileChangeRequest } = await import('../../src/models/ProfileChangeRequest.js');
const { default: ActingAssignment } = await import('../../src/models/ActingAssignment.js');
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_admin_ops_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};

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
async function login(usertype, username, password = 'pass1234') {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Admin.create({ username: 'admin', name: 'College Admin', password, collegeId: 'COL-1', collegeName: 'Engineering College' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create({ semesterId: 'CSE-S3', name: 'Semester 3', courseId: 'CSE' });
  await Student.create([
    { rollno: 'ST1', name: 'Student One', password, courseId: 'CSE', semesterId: 'CSE-S3', collegeId: 'COL-1' },
    { rollno: 'ST2', name: 'Student Two', password, courseId: 'CSE', semesterId: 'CSE-S3', section: 'A', collegeId: 'COL-1' }
  ]);
  await Faculty.create({ facultyId: 'FT1', name: 'Faculty One', password, departmentId: 'CSE' });
  await Faculty.create({ facultyId: 'FT2', name: 'Faculty Two', password, departmentId: 'CSE', collegeId: 'COL-1' });
  await ProfileChangeRequest.create({
    reference: 'PCR-1', userId: (await Student.findOne({ rollno: 'ST1' }).lean())._id,
    role: 'student', identifier: 'ST1', name: 'Student One', field: 'name',
    currentValue: 'Student One', requestedValue: 'Student One Kumar',
    departmentId: 'CSE', status: 'pending'
  });
  const batch = await ImportBatch.create({
    reference: 'IMP-1', collegeId: 'COL-1', kind: 'students', fileName: 'students.xlsx',
    totalRows: 3, acceptedRows: 1, uploadedBy: 'admin', status: 'Review needed',
    rejectedRows: [
      { row: 2, values: '{"rollno":"","name":"X"}', reason: 'Missing roll number' },
      { row: 3, values: '{"rollno":"ST2","name":"Y"}', reason: 'Already exists' }
    ]
  });
  ids.batch = batch._id;
  ids.rejectedRow = batch.rejectedRows[0]._id;
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.student = await login('student', 'ST1');
  tokens.faculty = await login('faculty', 'FT1');
  tokens.faculty2 = await login('faculty', 'FT2');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('College Admin actionable tasks', () => {
  test('dashboard groups all five actionable counts and is admin-only', async () => {
    const res = await call('GET', '/api/admin/actionable', { token: tokens.admin });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.collegeId, 'COL-1');
    assert.equal(res.data.counts.sectionPending, 1);
    assert.equal(res.data.counts.staffInvitations, 0);
    assert.equal(res.data.counts.importRejections, 1);
    assert.equal(res.data.counts.profileCorrections, 1);
    assert.ok(res.data.counts.actingExpiring >= 0);
    assert.equal(res.data.summary.total, 3);
    assert.ok(res.data.rows.every((row) => row.decisionAuthority && 'enteredBy' in row));

    const denied = await call('GET', '/api/admin/actionable', { token: tokens.student });
    assert.equal(denied.status, 403);
    const filtered = await call('GET', '/api/admin/actionable?kind=sectionPending', { token: tokens.admin });
    assert.equal(filtered.data.rows.length, 1);
    assert.equal(filtered.data.rows[0].reference, 'ST1');
  });

  test('section assignment is authorised by the admin and attributed to the logged-in user', async () => {
    const res = await call('PUT', '/api/admin/enrolments/ST1/section', {
      token: tokens.admin, json: { section: 'A', labGroup: 'A2', authority: 'College Admin', note: 'Enrolment verified' }
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.student.section, 'A');
    const audit = await AuditLog.findOne({ action: 'assign-section', entityId: 'ST1' }).lean();
    assert.ok(audit);
    assert.equal(audit.decisionBy, 'College Admin');
    assert.equal(audit.enteredBy, 'admin');
    assert.equal(audit.actor, 'admin');
    const after = await call('GET', '/api/admin/actionable?kind=sectionPending', { token: tokens.admin });
    assert.equal(after.data.rows.length, 0);
  });

  test('invitation created by admin is authorised and only the invited account can accept', async () => {
    const created = await call('POST', '/api/admin/invitations', {
      token: tokens.admin,
      json: { identifier: 'FT1', name: 'Faculty One', role: 'faculty', departmentId: 'CSE', authority: 'College Admin' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    ids.invitation = created.data._id;
    const list = await call('GET', '/api/admin/actionable?kind=staffInvitations', { token: tokens.admin });
    assert.equal(list.data.rows.length, 1);
    assert.equal(created.data.authorized, true);
    assert.equal(created.data.invitedBy, 'admin');

    const wrong = await call('POST', `/api/invitations/${ids.invitation}/accept`, { token: tokens.faculty2 });
    assert.equal(wrong.status, 403);
    const accepted = await call('POST', `/api/invitations/${ids.invitation}/accept`, { token: tokens.faculty });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.status, 'Accepted');
    assert.equal(accepted.data.acceptedBy, 'FT1');
    const audit = await AuditLog.findOne({ action: 'invitation-accepted', entityId: created.data.reference }).lean();
    assert.equal(audit.decisionBy, 'College Admin');
    assert.equal(audit.enteredBy, 'FT1');
  });

  test('rejected import rows can only be resolved by an admin', async () => {
    const denied = await call('PUT', `/api/admin/imports/${ids.batch}/resolve`, {
      token: tokens.student, json: { rowIds: [String(ids.rejectedRow)], resolution: 'x' }
    });
    assert.equal(denied.status, 403);
    const resolved = await call('PUT', `/api/admin/imports/${ids.batch}/resolve`, {
      token: tokens.admin,
      json: { rowIds: [String(ids.rejectedRow)], resolution: 'Re-checked with the registrar', authority: 'College Admin' }
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
    assert.equal(resolved.data.remaining, 1);
    const batch = await ImportBatch.findById(ids.batch).lean();
    assert.equal(batch.status, 'Partially resolved');
    const row = batch.rejectedRows.find((r) => String(r._id) === String(ids.rejectedRow));
    assert.equal(row.resolvedBy, 'admin');
    assert.equal(await AuditLog.countDocuments({ action: 'resolve-import-rows' }), 1);
  });

  test('profile correction uses the existing review flow and now leaves an audit entry', async () => {
    const request = await ProfileChangeRequest.findOne({ reference: 'PCR-1' }).lean();
    const res = await call('PUT', `/api/profile-requests/${request._id}/review`, {
      token: tokens.admin, json: { status: 'approved', authority: 'College Admin', reviewNote: 'Verified with the admission record' }
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal((await Student.findOne({ rollno: 'ST1' }).lean()).name, 'Student One Kumar');
    const audit = await AuditLog.findOne({ action: 'profile-correction-approved', entityId: 'PCR-1' }).lean();
    assert.equal(audit.decisionBy, 'College Admin');
    assert.equal(audit.enteredBy, 'admin');
  });

  test('acting HOD assignment appears as expiring and can be revoked with authority recorded', async () => {
    const created = await call('POST', '/api/admin/acting-assignments', {
      token: tokens.admin,
      json: {
        identifier: 'FT2', name: 'Faculty Two', role: 'hod', departmentId: 'CSE',
        until: new Date(Date.now() + 7 * 86400000).toISOString(), reason: 'HOD on leave', authority: 'College Admin'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    ids.acting = created.data._id;
    assert.equal(created.data.status, 'Pending Approval');
    const acceptUrl = `/api/acting-assignments/${ids.acting}/accept`;
    assert.equal((await call('POST', acceptUrl, { token: tokens.faculty2 })).status, 400);
    const approved = await call('PUT', `/api/admin/acting-assignments/${ids.acting}/decision`, {
      token: tokens.admin, json: { decision: 'Approved' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal((await call('POST', acceptUrl, { token: tokens.admin })).status, 403);
    const accepted = await call('POST', `/api/acting-assignments/${ids.acting}/accept`, { token: tokens.faculty2 });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.status, 'Active');
    assert.equal((await call('POST', acceptUrl, { token: tokens.faculty2 })).status, 400);
    const list = await call('GET', '/api/admin/actionable?kind=actingExpiring', { token: tokens.admin });
    assert.equal(list.data.counts.actingExpiring, 1);
    assert.equal(list.data.rows[0].decisionBy, 'College Admin');
    const revoked = await call('PUT', `/api/admin/acting-assignments/${ids.acting}/decision`, {
      token: tokens.admin, json: { decision: 'Revoked', note: 'HOD returned' }
    });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
    assert.equal(revoked.data.status, 'Revoked');
    const role = await RoleAssignment.findOne({ appointmentRef: created.data.reference }).lean();
    assert.equal(role.status, 'Revoked');
    const audit = await AuditLog.findOne({ action: 'acting-revoked', entityId: created.data.reference }).lean();
    assert.equal(audit.enteredBy, 'admin');
  });

  test('audit trail exposes decision authority and system entry for every action', async () => {
    const res = await call('GET', '/api/admin/audit?limit=50', { token: tokens.admin });
    assert.equal(res.status, 200);
    assert.ok(res.data.length >= 5);
    assert.ok(res.data.every((row) => row.decisionAuthority && row.enteredBy));
    const denied = await call('GET', '/api/admin/audit', { token: tokens.faculty });
    assert.equal(denied.status, 403);
  });
});

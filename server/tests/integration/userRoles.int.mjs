// User accounts & role assignments: delegated grants, sensitive-role approval
// references, self-escalation block, multiple roles per login, transfer vs exit,
// and Exam Cell acting-role attribution for result publication.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');
const { default: AdminDelegation } = await import('../../src/models/AdminDelegation.js');
const { default: StaffInvitation } = await import('../../src/models/StaffInvitation.js');
const { default: PasswordResetRequest } = await import('../../src/models/PasswordResetRequest.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_user_roles_${Date.now()}`;
let server;
let base;
const tokens = {};
const COLLEGE = 'COL-ROLES';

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
  await Admin.create([
    { username: 'admin', name: 'College Admin', password, collegeId: COLLEGE },
    { username: 'admin2', name: 'Delegated Admin', password, collegeId: COLLEGE }
  ]);
  await Faculty.create([
    { facultyId: 'FT1', name: 'Faculty One', password, departmentId: 'CSE', collegeId: COLLEGE },
    { facultyId: 'FT2', name: 'Faculty Two', password, departmentId: 'CSE', collegeId: COLLEGE }
  ]);
  await Student.create({ rollno: 'ST1', name: 'Student One', password, courseId: 'CSE', semesterId: 'CSE-S3', collegeId: COLLEGE });
  await Semester.create({ semesterId: 'CSE-S3', name: 'Semester 3', courseId: 'CSE' });
  await Subject.create({ subjectId: 'DBMS', name: 'Database Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 });
  await ResultScheme.create({
    semesterId: 'CSE-S3', passPercent: 40,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.admin2 = await login('admin', 'admin2');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('User accounts & role assignments', () => {
  test('admin without delegation cannot grant a sensitive role, and cannot self-grant', async () => {
    const sensitive = await call('POST', '/api/admin/users/roles', {
      token: tokens.admin,
      json: { identifier: 'FT1', role: 'examCell', appointmentRef: 'APPT-1', departmentId: 'CSE' }
    });
    assert.equal(sensitive.status, 403, JSON.stringify(sensitive.data));
    assert.match(sensitive.data.message, /not delegated/i);
    const self = await call('POST', '/api/admin/users/roles', {
      token: tokens.admin, json: { identifier: 'admin', role: 'hod', appointmentRef: 'APPT-SELF' }
    });
    assert.equal(self.status, 403);
    assert.match(self.data.message, /own account/i);
  });

  test('delegation is recorded and enables sensitive roles only with an approval reference', async () => {
    const permissions = ['student', 'faculty', 'hod', 'examCell'];
    const grant = {
      identifier: 'admin2', allowedRoles: permissions,
      reference: 'DEL-2026-01', grantedBy: 'Governing Body'
    };
    const delegate = () => call('POST', '/api/admin/users/delegation', { token: tokens.admin, json: grant });
    assert.equal((await delegate()).status, 403);
    const authority = await AdminDelegation.create({
      collegeId: COLLEGE, identifier: 'admin', allowedRoles: permissions,
      reference: 'ROOT-01', grantedBy: 'Governing Body', validUntil: new Date(Date.now() - 60000)
    });
    assert.equal((await delegate()).status, 403);
    assert.equal(await AdminDelegation.countDocuments({ collegeId: COLLEGE, identifier: 'admin2' }), 0);
    authority.validUntil = null;
    await authority.save();
    const granted = await delegate();
    assert.equal(granted.status, 200, JSON.stringify(granted.data));
    const delegation = await call('GET', '/api/admin/users/delegation', { token: tokens.admin2 });
    assert.deepEqual(delegation.data.allowedRoles.sort(), ['examCell', 'faculty', 'hod', 'student']);
    const missingRef = await call('POST', '/api/admin/users/roles', {
      token: tokens.admin2, json: { identifier: 'FT1', role: 'examCell', departmentId: 'CSE' }
    });
    assert.equal(missingRef.status, 400);
    assert.match(missingRef.data.message, /appointment/i);
    const assigned = await call('POST', '/api/admin/users/roles', {
      token: tokens.admin2,
      json: { identifier: 'FT1', role: 'examCell', departmentId: 'CSE', appointmentRef: 'APPT-EC-17', reason: 'Exam cell support' }
    });
    assert.equal(assigned.status, 201, JSON.stringify(assigned.data));
    assert.equal(assigned.data.userId, String((await Faculty.findOne({ facultyId: 'FT1' }))._id));
    assert.equal(assigned.data.scopeType, 'department');
    assert.equal(assigned.data.scopeId, 'CSE');
    assert.equal(assigned.data.appointmentRef, 'APPT-EC-17');
    assert.equal(assigned.data.delegatedBy, 'DEL-2026-01');
  });

  test('multiple authorised roles appear in one login and active role can be switched', async () => {
    const loginRes = await call('POST', '/api/auth/login', { json: { usertype: 'faculty', username: 'FT1', password: 'pass1234' } });
    assert.equal(loginRes.status, 200);
    assert.deepEqual(loginRes.data.user.roles.map((r) => r.role).sort(), ['examCell', 'faculty']);
    const roles = await call('GET', '/api/auth/roles', { token: loginRes.data.token });
    assert.ok(roles.data.assignments.length >= 2);
    const switched = await call('POST', '/api/auth/active-role', { token: loginRes.data.token, json: { role: 'examCell' } });
    assert.equal(switched.status, 200, JSON.stringify(switched.data));
    assert.equal(switched.data.user.activeRole, 'examCell');
    const denied = await call('POST', '/api/auth/active-role', { token: loginRes.data.token, json: { role: 'dean' } });
    assert.equal(denied.status, 403);
    tokens.facultyExam = switched.data.token;
    tokens.facultyExamId = loginRes.data.token;
  });

  test('result publication by a dual-role employee is attributed to Exam Cell', async () => {
    const before = await AuditLog.countDocuments({ action: 'finalize-results' });
    const published = await call('POST', '/api/exam-cell/results/finalize/CSE-S3', {
      token: tokens.facultyExamId, json: { reason: 'declared' }
    });
    assert.equal(published.status, 200, JSON.stringify(published.data));
    const audit = await AuditLog.find({ action: 'finalize-results' }).sort({ at: -1 }).lean();
    assert.equal(audit.length, before + 1);
    assert.equal(audit[0].actingRole, 'examCell');
    assert.equal(audit[0].actor, 'FT1');
    const schemePublish = await call('POST', '/api/results/publish/CSE-S3', { token: tokens.facultyExamId, json: { published: true } });
    assert.equal(schemePublish.status, 200, JSON.stringify(schemePublish.data));
    const pubAudit = await AuditLog.findOne({ action: 'publish-results' }).sort({ at: -1 }).lean();
    assert.equal(pubAudit.actingRole, 'examCell');
  });

  test('account create/import, activation status, password recovery, invitation', async () => {
    const created = await call('POST', '/api/admin/users', {
      token: tokens.admin2,
      json: { identifier: 'FT3', name: 'Faculty Three', role: 'faculty', password: 'pass1234', departmentId: 'CSE' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const imported = await call('POST', '/api/admin/users/import', {
      token: tokens.admin2,
      json: { rows: [{ identifier: 'FT4', name: 'Faculty Four', role: 'faculty', password: 'pass1234', departmentId: 'EC' }] }
    });
    assert.equal(imported.data.created, 1);
    const users = await call('GET', '/api/admin/users?role=faculty', { token: tokens.admin2 });
    assert.equal(users.data.length, 4);
    assert.ok(users.data.every((u) => u.activationStatus === 'Active'));

    const priorSession = await login('faculty', 'FT3');
    const suspended = await call('PUT', '/api/admin/users/FT3/status', {
      token: tokens.admin2, json: { role: 'faculty', status: 'Suspended' }
    });
    assert.equal(suspended.status, 200);
    const inactiveLogin = await call('POST', '/api/auth/login', { json: { usertype: 'faculty', username: 'FT3', password: 'pass1234' } });
    assert.equal(inactiveLogin.status, 403);
    assert.ok(!inactiveLogin.data.token);
    assert.equal((await call('GET', '/api/auth/me', { token: priorSession })).status, 403);

    const recovery = await call('POST', '/api/admin/users/recovery', {
      token: tokens.admin2, json: { identifier: 'FT3', role: 'faculty', reason: 'Forgot password' }
    });
    assert.equal(recovery.status, 201);
    assert.equal(await PasswordResetRequest.countDocuments({ username: 'FT3' }), 1);

    const invitation = await call('POST', '/api/admin/users/invite', {
      token: tokens.admin2,
      json: { identifier: 'HD2', name: 'HOD Two', role: 'hod', departmentId: 'EC', appointmentRef: 'APPT-HD-2' }
    });
    assert.equal(invitation.status, 201, JSON.stringify(invitation.data));
    assert.equal(await StaffInvitation.countDocuments({ identifier: 'HD2' }), 1);
  });

  test('transfer keeps the account active; exit ends access (separate actions)', async () => {
    const transfer = await call('POST', '/api/admin/users/FT4/transfer', {
      token: tokens.admin2, json: { role: 'faculty', departmentId: 'MECH', reason: 'Department transfer' }
    });
    assert.equal(transfer.status, 200, JSON.stringify(transfer.data));
    assert.equal(transfer.data.accountStatus, 'Active');
    const faculty = await Faculty.findOne({ facultyId: 'FT4' }).lean();
    assert.equal(faculty.departmentId, 'MECH');
    assert.equal(faculty.accountStatus, 'Active');
    const assignments = await RoleAssignment.find({ identifier: 'FT4' }).lean();
    assert.equal(assignments.filter((a) => a.status === 'Active').length, 1);
    assert.equal(assignments.find((a) => a.status === 'Active').scopeId, 'MECH');
    assert.equal((await AuditLog.countDocuments({ action: 'user-transfer' })), 1);

    const exit = await call('POST', '/api/admin/users/FT4/exit', {
      token: tokens.admin2, json: { role: 'faculty', reason: 'Left institution' }
    });
    assert.equal(exit.status, 200);
    assert.equal(exit.data.accountStatus, 'Inactive');
    const after = await Faculty.findOne({ facultyId: 'FT4' }).lean();
    assert.equal(after.accountStatus, 'Inactive');
    assert.equal(await RoleAssignment.countDocuments({ identifier: 'FT4', status: 'Active' }), 0);
    const blocked = await call('POST', '/api/auth/login', { json: { usertype: 'faculty', username: 'FT4', password: 'pass1234' } });
    assert.equal(blocked.status, 403);
    assert.equal((await AuditLog.countDocuments({ action: 'user-exit' })), 1);
  });
});

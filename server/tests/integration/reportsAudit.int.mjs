// Reports, exports and audit: college-scoped report counts, permission-gated
// sensitive exports, read-only audit history with full attribution, and live
// enforcement of revoked/expired roles on the next protected request.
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
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');
const { default: StaffInvitation } = await import('../../src/models/StaffInvitation.js');
const { default: PasswordResetRequest } = await import('../../src/models/PasswordResetRequest.js');
const { default: ImportBatch } = await import('../../src/models/ImportBatch.js');
const { default: FeePayment } = await import('../../src/models/FeePayment.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: ExportPermission } = await import('../../src/models/ExportPermission.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_reports_audit_${Date.now()}`;
let server;
let base;
const t = {};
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
  return { status: res.status, data, text };
}
async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const p = await bcrypt.hash('pass1234', 4);
  await Admin.create([
    { username: 'admin', name: 'College Admin', password: p, collegeId: 'COL-REP' },
    { username: 'REP1', name: 'Report Staff', password: p, collegeId: 'COL-REP' }
  ]);
  await Faculty.create({ facultyId: 'FT1', name: 'Faculty One', password: p, departmentId: 'CSE', collegeId: 'COL-REP' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Student.create([
    { rollno: 'S1', name: 'Mapped Student', password: p, courseId: 'CSE', semesterId: 'S3', section: 'A', labGroup: 'A1', batchId: 'B1', programmeApprovalId: 'P1', collegeId: 'COL-REP' },
    { rollno: 'S2', name: 'Unmapped Student', password: p, courseId: 'CSE', semesterId: 'S3', collegeId: 'COL-REP' }
  ]);
  await RoleAssignment.create([
    { collegeId: 'COL-REP', identifier: 'FT1', name: 'Faculty One', role: 'faculty', status: 'Active', startDate: new Date(), appointmentRef: 'APPT-1' },
    { collegeId: 'COL-REP', identifier: 'REP1', name: 'Report Staff', role: 'accounts', status: 'Active', startDate: new Date(), endDate: new Date(Date.now() + 5 * 86400000), appointmentRef: 'APPT-2' }
  ]);
  await StaffInvitation.create({ reference: 'INV-1', collegeId: 'COL-REP', identifier: 'FT9', role: 'faculty', status: 'Invited', invitedBy: 'admin' });
  await PasswordResetRequest.create({ username: 'S1', usertype: 'student', status: 'Pending' });
  await ImportBatch.create({
    reference: 'IMP-1', collegeId: 'COL-REP', kind: 'students', fileName: 'admission.xlsx',
    totalRows: 2, acceptedRows: 1, uploadedBy: 'admin', status: 'Review needed',
    rejectedRows: [{ row: 2, values: '{"rollno":"","name":"X"}', reason: 'Missing roll number' }]
  });
  await FeePayment.create({ rollno: 'S1', semesterId: 'S3', courseId: 'CSE', amount: 4000, mode: 'UPI', status: 'Success', receiptNo: 'RC-1' });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  t.admin = await login('admin', 'admin');
  t.staff = await login('admin', 'REP1');
  t.faculty = await login('faculty', 'FT1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Reports, exports and audit history', () => {
  test('college report shows active users, pending activations, enrolments, missing mappings, import errors and expiring roles', async () => {
    const res = await call('GET', '/api/admin/reports/college', { token: t.admin });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.collegeId, 'COL-REP');
    assert.equal(res.data.summary.activeUsers, 2);
    assert.equal(res.data.summary.pendingActivations, 2);
    assert.equal(res.data.summary.enrolments, 2);
    assert.equal(res.data.summary.missingMappings, 1);
    assert.equal(res.data.summary.importErrors, 1);
    assert.equal(res.data.summary.expiringRoles, 1);
    assert.equal(res.data.missingMappings[0].rollno, 'S2');
    assert.match(res.data.missingMappings[0].missing, /batchId/);
    const denied = await call('GET', '/api/admin/reports/college', { token: t.faculty });
    assert.equal(denied.status, 403);
  });

  test('non-sensitive export works; sensitive exports need separate permission', async () => {
    const normal = await call('GET', '/api/admin/reports/export?kind=enrolments', { token: t.admin });
    assert.equal(normal.status, 200);
    assert.match(normal.text, /S1/);
    for (const kind of ['users', 'academic', 'financial']) {
      const res = await call('GET', `/api/admin/reports/export?kind=${kind}&reason=external%20audit`, { token: t.admin });
      assert.equal(res.status, 403, `${kind} should require permission`);
      assert.match(res.data.message, /permission/i);
    }
    assert.equal(await AuditLog.countDocuments({ action: 'sensitive-export-denied' }), 3);

    const granted = await call('POST', '/api/admin/reports/export-permission', {
      token: t.admin,
      json: { identifier: 'REP1', allowedKinds: ['personal', 'academic', 'financial'], reference: 'EXP-2026-9', grantedBy: 'College Admin' }
    });
    assert.equal(granted.status, 200, JSON.stringify(granted.data));
    const self = await call('POST', '/api/admin/reports/export-permission', {
      token: t.admin, json: { identifier: 'admin', allowedKinds: ['financial'], reference: 'EXP-SELF' }
    });
    assert.equal(self.status, 403, 'self-grant blocked');

    const sensitive = await call('GET', '/api/admin/reports/export?kind=financial&reason=quarterly%20audit', { token: t.staff });
    assert.equal(sensitive.status, 200, JSON.stringify(sensitive.data));
    assert.match(sensitive.text, /RC-1/);
    const audit = await AuditLog.findOne({ action: 'sensitive-export', entityId: 'financial' }).lean();
    assert.ok(audit);
    assert.equal(audit.actor, 'REP1');
    assert.ok(['admin', 'accounts'].includes(audit.actingRole));
    assert.match(audit.comment, /quarterly audit/);
  });

  test('audit history is read-only and records actor, acting role, record, time, action and reason', async () => {
    const res = await call('GET', '/api/audit?limit=50', { token: t.admin });
    assert.equal(res.status, 200);
    assert.ok(res.data.length >= 1);
    for (const row of res.data) {
      assert.ok(row.actor);
      assert.ok(row.actingRole);
      assert.ok(row.action);
      assert.ok(row.time);
      assert.ok(row.affectedRecord);
    }
    const grant = res.data.find((r) => r.action === 'grant-export-permission');
    assert.equal(grant.decisionAuthority, 'College Admin');
    assert.match(grant.comment, /EXP-2026-9/);
    assert.equal((await call('POST', '/api/audit', { token: t.admin, json: {} })).status, 404);
    assert.equal((await call('DELETE', '/api/audit/anything', { token: t.admin })).status, 404);
    const studentDenied = await call('GET', '/api/audit', { token: (await login('student', 'S1')) });
    assert.equal(studentDenied.status, 403);
  });

  test('revoked role is enforced on the next protected request with the same token', async () => {
    const before = await call('GET', '/api/accounts/settings', { token: t.staff });
    assert.equal(before.status, 200, 'accounts role initially active');
    await RoleAssignment.updateMany({ identifier: 'REP1' }, { $set: { status: 'Revoked', endDate: new Date() } });
    const after = await call('GET', '/api/accounts/settings', { token: t.staff });
    assert.equal(after.status, 403);
    assert.match(after.data.message, /expired|revoked/i);
    const own = await call('GET', '/api/auth/me', { token: t.staff });
    assert.equal(own.status, 200, 'the primary admin session remains valid');
    assert.ok(!own.data.user.roles.some(({ role }) => role === 'accounts'));
    const other = await call('GET', '/api/auth/me', { token: t.faculty });
    assert.equal(other.status, 200, 'other sessions unaffected');
  });
});

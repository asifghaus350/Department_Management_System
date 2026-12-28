// Four-eyes export permission: self-grant refused, grant by another admin,
// revoke, college scoping and audit trail. Isolated database:
// dms_exportperm_<pid>_<timestamp>. Never touches shared data.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');
const { default: FeePayment } = await import('../../src/models/FeePayment.js');
const { default: ExportPermission } = await import('../../src/models/ExportPermission.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_exportperm_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function login(username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype: 'admin', username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([ExportPermission.init(), AuditLog.init()]);
  const p = await bcrypt.hash('pass1234', 4);
  await Admin.create([
    { username: 'ADM-A', name: 'Main Admin A', password: p, collegeId: 'MAIN' },
    { username: 'ADM-B', name: 'Main Admin B', password: p, collegeId: 'MAIN' },
    { username: 'ADM-OTHER', name: 'College B Admin A', password: p, collegeId: 'COL-B' },
    { username: 'ADM-OTHER2', name: 'College B Admin B', password: p, collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'S-M', name: 'Main Student', password: p, courseId: 'CSE', semesterId: 'CSE-S3', collegeId: 'MAIN' },
    { rollno: 'S-B', name: 'College B Student', password: p, courseId: 'CSEB', semesterId: 'CSEB-S3', collegeId: 'COL-B' }
  ]);
  await RoleAssignment.create([
    { collegeId: 'MAIN', identifier: 'ADM-A', name: 'Main Admin A', role: 'admin', scopeType: 'college', status: 'Active' },
    { collegeId: 'COL-B', identifier: 'ADM-OTHER', name: 'College B Admin A', role: 'admin', scopeType: 'college', status: 'Active' }
  ]);
  await FeePayment.create([
    { rollno: 'S-M', semesterId: 'CSE-S3', amount: 1000, mode: 'UPI', status: 'Success', receiptNo: 'RC-MAIN-1' },
    { rollno: 'S-B', semesterId: 'CSEB-S3', amount: 2000, mode: 'UPI', status: 'Success', receiptNo: 'RC-COLB-1' }
  ]);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.a = await login('ADM-A');
  tokens.b = await login('ADM-B');
  tokens.other = await login('ADM-OTHER');
  tokens.other2 = await login('ADM-OTHER2');
});

after(async () => {
  try { await mongoose.connection.dropDatabase(); } catch { /* setup may have failed before connect */ }
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('Export permissions (four-eyes, college-scoped, audited)', () => {
  test('self-grant is refused and sensitive export stays blocked', async () => {
    const denied = await call('POST', '/api/admin/reports/export-permission', {
      token: tokens.a, json: { identifier: 'ADM-A', allowedKinds: ['personal'], reference: 'EXP-SELF' }
    });
    assert.equal(denied.status, 403, JSON.stringify(denied.data));
    assert.match(denied.data.message, /yourself/i);
    assert.equal(await ExportPermission.countDocuments({ identifier: 'ADM-A' }), 0);

    const exportDenied = await call('GET', '/api/admin/reports/export?kind=users', { token: tokens.a });
    assert.equal(exportDenied.status, 403, JSON.stringify(exportDenied.data));
    assert.match(exportDenied.data.message, /personal export permission/i);
    assert.ok(await AuditLog.exists({ action: 'sensitive-export-denied', entityId: 'users' }));
  });

  test('grant by another MAIN admin allows sensitive exports and is listed/audited', async () => {
    const granted = await call('POST', '/api/admin/reports/export-permission', {
      token: tokens.b,
      json: {
        identifier: 'ADM-A', allowedKinds: ['personal', 'financial'],
        reference: 'EXP-2026-1', reason: 'Quarterly audit', grantedBy: 'College Admin'
      }
    });
    assert.equal(granted.status, 200, JSON.stringify(granted.data));
    assert.equal(granted.data.status, 'Active');
    assert.equal(granted.data.collegeId, 'MAIN');
    assert.deepEqual(granted.data.allowedKinds, ['personal', 'financial']);
    const audit = await AuditLog.findOne({ action: 'grant-export-permission', entityId: 'ADM-A' }).lean();
    assert.ok(audit);
    assert.equal(audit.decisionBy, 'College Admin');
    assert.match(audit.comment, /EXP-2026-1/);

    const list = await call('GET', '/api/admin/reports/export-permission', { token: tokens.a });
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].identifier, 'ADM-A');

    const users = await call('GET', '/api/admin/reports/export?kind=users', { token: tokens.a });
    assert.equal(users.status, 200, JSON.stringify(users.data));
    assert.match(users.text, /ADM-A/);
    assert.doesNotMatch(users.text, /ADM-OTHER/);
    const financial = await call('GET', '/api/admin/reports/export?kind=financial', { token: tokens.a });
    assert.equal(financial.status, 200, JSON.stringify(financial.data));
    assert.match(financial.text, /RC-MAIN-1/);
    assert.doesNotMatch(financial.text, /RC-COLB-1/);
    assert.ok(await AuditLog.exists({ action: 'sensitive-export', entityId: 'users', actor: 'ADM-A' }));
  });

  test('cross-college grant, list and revoke are refused', async () => {
    const otherList = await call('GET', '/api/admin/reports/export-permission', { token: tokens.other });
    assert.equal(otherList.status, 200, JSON.stringify(otherList.data));
    assert.deepEqual(otherList.data, [], 'COL-B cannot see MAIN grants');

    const crossGrant = await call('POST', '/api/admin/reports/export-permission', {
      token: tokens.other,
      json: { identifier: 'ADM-A', allowedKinds: ['personal'], reference: 'EXP-CROSS' }
    });
    assert.equal(crossGrant.status, 404, JSON.stringify(crossGrant.data));
    assert.equal(await ExportPermission.countDocuments({ collegeId: 'COL-B' }), 0);
    const mainGrant = await ExportPermission.findOne({ collegeId: 'MAIN', identifier: 'ADM-A' }).lean();
    assert.equal(mainGrant.reference, 'EXP-2026-1', 'MAIN grant is unchanged');

    const crossRevoke = await call('DELETE', '/api/admin/reports/export-permission/ADM-A', { token: tokens.other });
    assert.equal(crossRevoke.status, 404, JSON.stringify(crossRevoke.data));
    assert.equal((await ExportPermission.findOne({ collegeId: 'MAIN', identifier: 'ADM-A' }).lean()).status, 'Active');

    // Same-college four-eyes grant works in COL-B too.
    const ownGrant = await call('POST', '/api/admin/reports/export-permission', {
      token: tokens.other2,
      json: { identifier: 'ADM-OTHER', allowedKinds: ['personal'], reference: 'EXP-COLB-1', reason: 'College B review' }
    });
    assert.equal(ownGrant.status, 200, JSON.stringify(ownGrant.data));
    const ownExport = await call('GET', '/api/admin/reports/export?kind=users', { token: tokens.other });
    assert.equal(ownExport.status, 200, JSON.stringify(ownExport.data));
    assert.match(ownExport.text, /ADM-OTHER/);
    assert.doesNotMatch(ownExport.text, /ADM-A/);
    const colBList = await call('GET', '/api/admin/reports/export-permission', { token: tokens.other });
    assert.equal(colBList.data.length, 1);
    assert.equal(colBList.data[0].collegeId, 'COL-B');
  });

  test('revoke by another admin blocks sensitive export and is audited', async () => {
    const selfRevoke = await call('DELETE', '/api/admin/reports/export-permission/ADM-A', { token: tokens.a });
    assert.equal(selfRevoke.status, 403, JSON.stringify(selfRevoke.data));
    const revoke = await call('DELETE', '/api/admin/reports/export-permission/ADM-A', {
      token: tokens.b, json: { reason: 'Audit complete' }
    });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.data));
    assert.equal(revoke.data.status, 'Revoked');
    assert.equal(revoke.data.revokedBy, 'ADM-B');
    const audit = await AuditLog.findOne({ action: 'revoke-export-permission', entityId: 'ADM-A' }).lean();
    assert.ok(audit);
    assert.equal(audit.fromStatus, 'Active');
    assert.equal(audit.toStatus, 'Revoked');
    assert.match(audit.comment, /Audit complete/);

    const exportAgain = await call('GET', '/api/admin/reports/export?kind=users', { token: tokens.a });
    assert.equal(exportAgain.status, 403, JSON.stringify(exportAgain.data));
    assert.match(exportAgain.data.message, /personal export permission/i);
    const repeat = await call('DELETE', '/api/admin/reports/export-permission/ADM-A', { token: tokens.b });
    assert.equal(repeat.status, 404);
  });
});

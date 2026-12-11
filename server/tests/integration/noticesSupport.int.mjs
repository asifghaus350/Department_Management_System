// Notices & support requests: audience scoping with publish/expiry/sender,
// support routing rules, admin assign/forward, and decisions only by the
// responsible office while forwarded requests stay open.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: School } = await import('../../src/models/School.js');
const { default: Announcement } = await import('../../src/models/Announcement.js');
const { default: ProfileChangeRequest } = await import('../../src/models/ProfileChangeRequest.js');
const { default: FeeComplaint } = await import('../../src/models/FeeComplaint.js');
const { default: AdmitCardCorrection } = await import('../../src/models/AdmitCardCorrection.js');
const { default: RevaluationRequest } = await import('../../src/models/RevaluationRequest.js');
const { default: SupportRequest } = await import('../../src/models/SupportRequest.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_notices_support_${Date.now()}`;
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
  return { status: res.status, data };
}
async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const p = await bcrypt.hash('pass1234', 4);
  await School.create({ schoolId: 'ENG', name: 'School of Engineering' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG' });
  await Admin.create([
    { username: 'admin', name: 'College Admin', password: p, collegeId: 'MAIN' },
    { username: 'ACC1', name: 'Accounts Staff', password: p, collegeId: 'MAIN' }
  ]);
  await Hod.create({ hodId: 'HD1', name: 'HOD CSE', password: p, departmentId: 'CSE', schoolId: 'ENG' });
  await Faculty.create({ facultyId: 'FT1', name: 'Faculty One', password: p, departmentId: 'CSE', schoolId: 'ENG' });
  const student = await Student.create({ rollno: 'ST1', name: 'Student One', password: p, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A' });
  const profile = await ProfileChangeRequest.create({
    reference: 'PCR-7', userId: student._id, role: 'student', identifier: 'ST1',
    field: 'name', currentValue: 'Student One', requestedValue: 'Student One Kumar', reason: 'Certificate spelling', status: 'pending'
  });
  const fee = await FeeComplaint.create({ reference: 'FC-7', rollno: 'ST1', type: 'Payment deducted but not reflected', description: 'Paid twice', status: 'Open' });
  const admit = await AdmitCardCorrection.create({ rollno: 'ST1', name: 'Student One', sessionId: 'EXM-1', reference: 'ADC-7', field: 'Name', currentValue: 'Student One', requestedValue: 'Student One Kumar', reason: 'Name mismatch', status: 'Pending' });
  const reval = await RevaluationRequest.create({ rollno: 'ST1', subjectId: 'DBMS', sessionId: 'CSE-S3', reason: 'Recheck totals', status: 'Pending' });
  ids.profile = String(profile._id);
  ids.fee = String(fee._id);
  ids.admit = String(admit._id);
  ids.reval = String(reval._id);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  t.admin = await login('admin', 'admin');
  t.hod = await login('hod', 'HD1');
  t.faculty = await login('faculty', 'FT1');
  t.student = await login('student', 'ST1');
  const granted = await call('POST', '/api/admin/authority/fees', {
    token: t.admin, json: { identifier: 'ACC1', name: 'Accounts Staff', appointmentRef: 'APPT-ACC-77' }
  });
  assert.equal(granted.status, 200, JSON.stringify(granted.data));
  t.accounts = await login('admin', 'ACC1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Notices & support requests', () => {
  test('admin notice carries publish date, expiry, sender and audience scope', async () => {
    const all = await call('POST', '/api/admin/notices', {
      token: t.admin,
      json: { title: 'College reopening', content: 'Classes resume Monday', audienceScope: 'all', sender: 'Principal' }
    });
    assert.equal(all.status, 201, JSON.stringify(all.data));
    assert.equal(all.data.sender, 'Principal');
    assert.ok(all.data.publishDate);

    const scoped = await call('POST', '/api/admin/notices', {
      token: t.admin,
      json: {
        title: 'CSE lab schedule', content: 'Lab timetable changes', audienceScope: 'department',
        departmentId: 'CSE', sender: 'HOD CSE',
        expiresAt: new Date(Date.now() + 3 * 86400000).toISOString()
      }
    });
    assert.equal(scoped.status, 201, JSON.stringify(scoped.data));
    ids.deptNotice = scoped.data._id;

    const staff = await call('POST', '/api/admin/notices', {
      token: t.admin, json: { title: 'Staff meeting', content: 'Faculty and HODs only', audienceScope: 'staff', sender: 'Admin' }
    });
    assert.equal(staff.status, 201, JSON.stringify(staff.data));

    await Announcement.create({
      title: 'Old notice', content: 'Expired', audienceScope: 'all', published: true,
      publishDate: new Date(Date.now() - 10 * 86400000), expiresAt: new Date(Date.now() - 86400000)
    });

    const studentView = await call('GET', '/api/announcements', { token: t.student });
    const titles = studentView.data.map((n) => n.title);
    assert.ok(titles.includes('College reopening'));
    assert.ok(titles.includes('CSE lab schedule'));
    assert.equal(titles.includes('Staff meeting'), false);
    assert.equal(titles.includes('Old notice'), false);

    const facultyView = await call('GET', '/api/announcements', { token: t.faculty });
    assert.ok(facultyView.data.some((n) => n.title === 'Staff meeting'));
    const single = await call('GET', `/api/announcements/${ids.deptNotice}`, { token: t.student });
    assert.equal(single.status, 200);
  });

  test('four request kinds route to their responsible offices with reference and pending duration', async () => {
    const synced = await call('POST', '/api/support/sync', { token: t.admin });
    assert.equal(synced.status, 200, JSON.stringify(synced.data));
    const queue = await call('GET', '/api/support/queue', { token: t.admin });
    assert.equal(queue.data.length, 4);
    const byKind = Object.fromEntries(queue.data.map((r) => [r.kind, r]));
    assert.equal(byKind.profile.currentOwner, 'Department Office');
    assert.equal(byKind.fee.currentOwner, 'Accounts');
    assert.equal(byKind.admitCard.currentOwner, 'Exam Cell');
    assert.equal(byKind.revaluation.currentOwner, 'Faculty/HOD');
    assert.ok(queue.data.every((r) => r.referenceNo && r.pendingDuration && r.status === 'Open'));
    const denied = await call('GET', '/api/support/queue', { token: t.student });
    assert.equal(denied.status, 403);
  });

  test('admin assign/forward keeps the request open; student sees status but no final response yet', async () => {
    const queue = await call('GET', '/api/support/queue?kind=profile', { token: t.admin });
    const row = queue.data[0];
    const forwarded = await call('POST', `/api/support/${row._id}/forward`, {
      token: t.admin, json: { toOwner: 'Department Office', note: 'Route to HOD for verification' }
    });
    assert.equal(forwarded.status, 200, JSON.stringify(forwarded.data));
    assert.equal(forwarded.data.status, 'Forwarded');
    assert.equal(forwarded.data.open, true);
    assert.equal(forwarded.data.currentOwner, 'Department Office');

    const mine = await call('GET', '/api/support/mine', { token: t.student });
    const myRow = mine.data.find((r) => r.kind === 'profile');
    assert.equal(myRow.status, 'Forwarded');
    assert.equal(myRow.finalResponse, '');
    assert.equal((await SupportRequest.findById(row._id).lean()).status, 'Forwarded', 'still open after forward');
    assert.equal((await AuditLog.countDocuments({ action: 'support-forward' })), 1);
  });

  test('only the responsible office decides; final response reaches the student', async () => {
    const feeRow = (await call('GET', '/api/support/queue?kind=fee', { token: t.admin })).data[0];
    const studentTry = await call('POST', `/api/support/${feeRow._id}/decide`, {
      token: t.student, json: { decision: 'Approved', response: 'ok' }
    });
    assert.equal(studentTry.status, 403);
    const hodTry = await call('POST', `/api/support/${feeRow._id}/decide`, {
      token: t.hod, json: { decision: 'Approved', response: 'ok' }
    });
    assert.equal(hodTry.status, 403);
    assert.match(hodTry.data.message, /Accounts/);

    const decided = await call('POST', `/api/support/${feeRow._id}/decide`, {
      token: t.accounts, json: { decision: 'Approved', response: 'Refund verified and credited' }
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.data));
    assert.equal(decided.data.status, 'Resolved');
    assert.equal(decided.data.finalResponse, 'Refund verified and credited');
    const fee = await FeeComplaint.findById(ids.fee).lean();
    assert.equal(fee.status, 'Resolved');
    assert.equal(fee.response, 'Refund verified and credited');
    const mine = await call('GET', '/api/support/mine', { token: t.student });
    assert.equal(mine.data.find((r) => r.kind === 'fee').finalResponse, 'Refund verified and credited');
    assert.equal((await AuditLog.countDocuments({ action: 'support-decision' })), 1);
  });

  test('forwarded profile correction is closed by the Department Office (HOD)', async () => {
    const row = (await call('GET', '/api/support/queue?kind=profile', { token: t.admin })).data[0];
    const decided = await call('POST', `/api/support/${row._id}/decide`, {
      token: t.hod, json: { decision: 'Approved', response: 'Name corrected as per records' }
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.data));
    assert.equal(decided.data.status, 'Resolved');
    const profile = await ProfileChangeRequest.findById(ids.profile).lean();
    assert.equal(profile.status, 'approved');
    const mine = await call('GET', '/api/support/mine', { token: t.student });
    assert.equal(mine.data.find((r) => r.kind === 'profile').finalResponse, 'Name corrected as per records');
  });
});

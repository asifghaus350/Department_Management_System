// Issue 06 regression: one effective allocation per faculty/subject/academic scope
// across HOD, Admin and Dean workflows, including concurrent requests.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: School } = await import('../../src/models/School.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Dean } = await import('../../src/models/Dean.js');
const { default: DeanPermission } = await import('../../src/models/DeanPermission.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: Notification } = await import('../../src/models/Notification.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_alloc_dupes_${Date.now()}`;
let server;
let base;
const t = {};
const ids = {};
const SEM = 'CSE-S3';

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
  assert.equal(res.status, 200, `login ${username}`);
  return res.data.token;
}
const allocBody = (patch = {}) => ({
  facultyId: 'FT1', subjectId: 'DBMS', semesterId: SEM, section: 'A',
  batch: '2025-29', status: 'Approved', startDate: new Date(Date.now() - 864e5).toISOString(),
  ...patch
});

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  // Build indexes before any write so concurrent upserts cannot create duplicates.
  await Promise.all([TeachingAllocation.init(), FacultySubject.init()]);
  const p = await bcrypt.hash('pass1234', 4);
  await School.create({ schoolId: 'ENG', name: 'School of Engineering' });
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG' },
    { courseId: 'EC', name: 'Electronics', schoolId: 'ENG' }
  ]);
  await Semester.create([
    { semesterId: SEM, name: 'Semester 3', courseId: 'CSE' },
    { semesterId: 'CSE-S4', name: 'Semester 4', courseId: 'CSE' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory' },
    { subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: SEM, type: 'Lab' }
  ]);
  await Faculty.create({ facultyId: 'FT1', name: 'Prof. Khan', password: p, departmentId: 'EC', schoolId: 'ENG', collegeId: 'MAIN' });
  await Hod.create([
    { hodId: 'HD-CSE', name: 'CSE HOD', password: p, departmentId: 'CSE', schoolId: 'ENG' },
    { hodId: 'HD-EC', name: 'EC HOD', password: p, departmentId: 'EC', schoolId: 'ENG' }
  ]);
  await Dean.create({ deanId: 'DN1', name: 'Dean', password: p, schoolId: 'ENG' });
  await DeanPermission.create({ schoolId: 'ENG', view: true, review: true, approve: true });
  await Admin.create({ username: 'admin', name: 'Admin', password: p });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  t.hod = await login('hod', 'HD-CSE');
  t.receiver = await login('hod', 'HD-EC');
  t.dean = await login('dean', 'DN1');
  t.admin = await login('admin', 'admin');
  t.faculty = await login('faculty', 'FT1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Duplicate teaching allocation prevention (Issue 06)', () => {
  test('TEST01/02/25: HOD creates once; identical repeat is 409; one faculty row', async () => {
    const first = await call('POST', '/api/hod/allocations', { token: t.hod, json: allocBody() });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.status, 'Approved');
    ids.original = first.data._id;
    const second = await call('POST', '/api/hod/allocations', { token: t.hod, json: allocBody() });
    assert.equal(second.status, 409, JSON.stringify(second.data));
    assert.equal(second.data.code, 'DUPLICATE_TEACHING_ALLOCATION');
    assert.match(second.data.message, /already assigned/i);
    assert.equal(await TeachingAllocation.countDocuments({ facultyId: 'FT1', subjectId: 'DBMS', section: 'A', semesterId: SEM, batch: '2025-29' }), 1);
    const mine = await call('GET', '/api/faculty/allocations', { token: t.faculty });
    const rows = mine.data.allocations.filter((a) => String(a._id) === String(ids.original));
    assert.equal(rows.length, 1);
  });

  test('TEST03/04: Admin and HOD cannot create the same effective allocation', async () => {
    const admin = await call('POST', '/api/admin/academic/allocations', {
      token: t.admin, json: { ...allocBody(), approvedBy: 'Dean' }
    });
    assert.equal(admin.status, 409, JSON.stringify(admin.data));
    assert.equal(admin.data.code, 'DUPLICATE_TEACHING_ALLOCATION');
    const other = await call('POST', '/api/hod/allocations', { token: t.hod, json: allocBody({ section: 'B' }) });
    assert.equal(other.status, 201);
    const adminSameAsB = await call('POST', '/api/admin/academic/allocations', {
      token: t.admin, json: { ...allocBody(), section: 'B' }
    });
    assert.equal(adminSameAsB.status, 409);
  });

  test('TEST05/06/07: Dean shared approval links to the existing allocation and is idempotent', async () => {
    const created = await call('POST', '/api/dean/shared-requests', {
      token: t.hod,
      json: {
        toDepartment: 'EC', subjectId: 'DBMS', subjectName: 'Database Systems', semesterId: SEM,
        section: 'A', batch: '2025-29', proposedFacultyId: 'FT1', proposedFacultyName: 'Prof. Khan',
        reason: 'Shared teaching'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    ids.request = created.data._id;
    const recommended = await call('PUT', `/api/dean/shared-requests/${ids.request}/recommend`, {
      token: t.receiver, json: { recommendation: 'Available' }
    });
    assert.equal(recommended.status, 200);
    const beforeNotifications = await Notification.countDocuments({ recordId: String(ids.request) });
    const approved = await call('PUT', `/api/dean/shared-requests/${ids.request}/decision`, {
      token: t.dean, json: { status: 'Approved', comment: 'Approved' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    const retry = await call('PUT', `/api/dean/shared-requests/${ids.request}/decision`, {
      token: t.dean, json: { status: 'Approved', comment: 'Retry' }
    });
    assert.equal(retry.status, 200);
    const canonical = await TeachingAllocation.findOne({
      facultyId: 'FT1', subjectId: 'DBMS', section: 'A', semesterId: SEM, batch: '2025-29'
    }).lean();
    assert.equal(String(canonical.sourceRequestId), String(ids.request), 'request linked to canonical allocation');
    assert.equal(await Notification.countDocuments({ recordId: String(ids.request) }), beforeNotifications);
  });

  test('TEST11/12/13/17/18: distinct scopes remain valid', async () => {
    for (const patch of [
      { section: 'C' },
      { semesterId: 'CSE-S4', section: 'A' },
      { batch: '2026-30', section: 'A' },
      { subjectId: 'DBMS-LAB', section: 'A' }
    ]) {
      const res = await call('POST', '/api/hod/allocations', { token: t.hod, json: allocBody(patch) });
      assert.equal(res.status, 201, `${JSON.stringify(patch)}: ${JSON.stringify(res.data)}`);
    }
    const mine = await call('GET', '/api/marks/subjects', { token: t.faculty });
    const exact = mine.data.filter((s) => s.subjectId === 'DBMS' && s.section === 'A'
      && s.semesterId === SEM && s.batch === '2025-29');
    assert.equal(exact.length, 1, 'no duplicate identical context');
    assert.equal(mine.data.filter((s) => s.subjectId === 'DBMS' && s.section === 'B').length, 1);
    assert.ok(mine.data.some((s) => s.subjectId === 'DBMS-LAB'));
    // Distinct scopes are preserved (different semester / batch).
    assert.ok(mine.data.some((s) => s.subjectId === 'DBMS' && s.semesterId === 'CSE-S4'));
    assert.ok(mine.data.some((s) => s.subjectId === 'DBMS' && s.batch === '2026-30'));
  });

  test('TEST08/09/10: concurrent identical requests create only one allocation', async () => {
    const [h1, h2] = await Promise.all([
      call('POST', '/api/hod/allocations', { token: t.hod, json: allocBody({ section: 'D' }) }),
      call('POST', '/api/hod/allocations', { token: t.hod, json: allocBody({ section: 'D' }) })
    ]);
    assert.deepEqual([h1.status, h2.status].sort(), [201, 409]);
    const [a1, a2] = await Promise.all([
      call('POST', '/api/admin/academic/allocations', { token: t.admin, json: allocBody({ section: 'E' }) }),
      call('POST', '/api/hod/allocations', { token: t.hod, json: allocBody({ section: 'E' }) })
    ]);
    assert.deepEqual([a1.status, a2.status].sort(), [201, 409]);
    assert.equal(await TeachingAllocation.countDocuments({ facultyId: 'FT1', section: 'D' }), 1);
    assert.equal(await TeachingAllocation.countDocuments({ facultyId: 'FT1', section: 'E' }), 1);
  });

  test('TEST39/43: FacultySubject mapping stays unique after repeated approvals', async () => {
    assert.equal(await FacultySubject.countDocuments({ facultyId: 'FT1', subjectId: 'DBMS' }), 1);
    const rows = await call('GET', '/api/hod/allocations', { token: t.hod });
    const exact = rows.data.filter((a) => a.subjectId === 'DBMS' && a.section === 'A'
      && a.semesterId === SEM && a.batch === '2025-29' && a.status === 'Approved');
    assert.equal(exact.length, 1);
  });

  test('TEST22/36: revoking one scope leaves the other active', async () => {
    await TeachingAllocation.updateOne(
      { _id: ids.original }, { $set: { status: 'Revoked', endDate: new Date() } }
    );
    const mine = await call('GET', '/api/faculty/allocations', { token: t.faculty });
    assert.equal(mine.data.allocations.some((a) => String(a._id) === String(ids.original)), false);
    const stillActive = await TeachingAllocation.findOne({ facultyId: 'FT1', subjectId: 'DBMS', section: 'B' }).lean();
    assert.ok(stillActive);
  });

  test('TEST47/48: normalization and valid replacement after revocation', async () => {
    const spaced = await call('POST', '/api/hod/allocations', {
      token: t.hod, json: allocBody({ section: 'F', startDate: new Date(Date.now() + 40 * 864e5).toISOString() })
    });
    assert.equal(spaced.status, 201, JSON.stringify(spaced.data));
    // Same normalized scope with a different start date is still a duplicate.
    const duplicate = await call('POST', '/api/hod/allocations', {
      token: t.hod, json: allocBody({ section: ' f ', startDate: new Date(Date.now() + 41 * 864e5).toISOString() })
    });
    assert.equal(duplicate.status, 409);
    // Revoking the old one frees the scope for a later, non-overlapping period.
    await TeachingAllocation.updateOne(
      { _id: spaced.data._id }, { $set: { status: 'Revoked', endDate: new Date() } }
    );
    const replacement = await call('POST', '/api/hod/allocations', {
      token: t.hod, json: allocBody({ section: 'f', startDate: new Date(Date.now() + 80 * 864e5).toISOString() })
    });
    assert.equal(replacement.status, 201, JSON.stringify(replacement.data));
    assert.equal(await TeachingAllocation.countDocuments({ facultyId: 'FT1', section: { $in: ['F', 'f'] }, status: 'Approved' }), 1);
  });
});

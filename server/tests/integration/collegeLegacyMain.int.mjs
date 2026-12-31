// College filters written by hand as { $in: ['MAIN', ''] } missed MAIN's legacy
// records saved with a null or missing collegeId, and academic setup listed and
// changed records with { $in: [college, 'MAIN', ''] }, so another college's
// admin saw, archived and deleted MAIN's setup. Every filter now uses
// collegeIdQuery / collegeOwns. Isolated database: dms_legacymain_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Student = await model('Student');
const Faculty = await model('Faculty');
const Hod = await model('Hod');
const School = await model('School');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const AuditLog = await model('AuditLog');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_legacymain_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${res.text}`);
  return res.data.token;
}

// Inserted without Mongoose defaults: one row with collegeId null, one with
// the field missing, as records saved before colleges existed.
async function legacy(Model, doc, mode) {
  const row = { ...doc, createdAt: new Date(), updatedAt: new Date() };
  if (mode === 'null') row.collegeId = null;
  const { insertedId } = await Model.collection.insertOne(row);
  return String(insertedId);
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Admin.create([
    { username: 'ADM', name: 'Main Admin', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  ids.studentNull = await legacy(Student, { rollno: 'LG-S1', name: 'Legacy Null', password, accountStatus: 'Active' }, 'null');
  ids.studentMissing = await legacy(Student, { rollno: 'LG-S2', name: 'Legacy Missing', password, accountStatus: 'Active' }, 'missing');
  await Student.create({ rollno: 'B-S1', name: 'College B', password, collegeId: 'COL-B' });
  ids.faculty = await legacy(Faculty, { facultyId: 'LG-F1', name: 'Legacy Faculty', password }, 'missing');
  ids.hod = await legacy(Hod, { hodId: 'LG-H1', name: 'Legacy HOD', password, departmentId: 'CSE' }, 'null');
  await AuditLog.collection.insertOne({ actor: 'old', role: 'admin', action: 'legacy-audit-row', at: new Date() });

  ids.mainSchool = await legacy(School, { schoolId: 'SCH-MAIN', name: 'Main School' }, 'missing');
  ids.bSchool = String((await School.create({ schoolId: 'SCH-B', name: 'B School', collegeId: 'COL-B' }))._id);
  await Course.create({ courseId: 'CSE', name: 'Computer Science', collegeId: 'MAIN' });
  await Semester.create({ semesterId: 'CSE-S1', name: 'Semester 1', courseId: 'CSE' });
  ids.mainSubject = String((await Subject.create({
    subjectId: 'MAIN-SUB', name: 'Main Subject', semesterId: 'CSE-S1', courseId: 'CSE', type: 'Theory'
  }))._id);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.main = await login('admin', 'ADM');
  tokens.b = await login('admin', 'ADMB');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('MAIN legacy records without a college', () => {
  test('the MAIN admin lists and opens them; another college does not', async () => {
    const list = await call('GET', '/api/students', { token: tokens.main });
    assert.equal(list.status, 200, list.text);
    const rollnos = list.data.map((s) => s.rollno).sort();
    assert.deepEqual(rollnos, ['LG-S1', 'LG-S2']);
    const bList = await call('GET', '/api/students', { token: tokens.b });
    assert.deepEqual(bList.data.map((s) => s.rollno), ['B-S1']);

    assert.equal((await call('GET', `/api/students/${ids.studentNull}`, { token: tokens.main })).status, 200);
    assert.equal((await call('GET', `/api/students/${ids.studentNull}`, { token: tokens.b })).status, 404);
  });

  test('the MAIN admin can update them; another college gets 404', async () => {
    assert.equal((await call('PUT', `/api/students/${ids.studentMissing}`, { token: tokens.b, json: { name: 'Hijack' } })).status, 404);
    const student = await call('PUT', `/api/students/${ids.studentMissing}`, { token: tokens.main, json: { name: 'Legacy Renamed' } });
    assert.equal(student.status, 200, student.text);
    assert.equal((await Student.findById(ids.studentMissing).lean()).name, 'Legacy Renamed');

    assert.equal((await call('PUT', `/api/faculty/${ids.faculty}`, { token: tokens.b, json: { name: 'Hijack' } })).status, 404);
    const faculty = await call('PUT', `/api/faculty/${ids.faculty}`, { token: tokens.main, json: { name: 'Faculty Renamed' } });
    assert.equal(faculty.status, 200, faculty.text);

    assert.equal((await call('PUT', `/api/hods/${ids.hod}`, { token: tokens.b, json: { name: 'Hijack' } })).status, 404);
    const hod = await call('PUT', `/api/hods/${ids.hod}`, { token: tokens.main, json: { name: 'HOD Renamed' } });
    assert.equal(hod.status, 200, hod.text);
  });

  test('the MAIN admin can change their account status; another college cannot', async () => {
    const denied = await call('PUT', '/api/admin/users/LG-S1/status', { token: tokens.b, json: { role: 'student', status: 'Suspended' } });
    assert.equal(denied.status, 404, denied.text);
    const res = await call('PUT', '/api/admin/users/LG-S1/status', { token: tokens.main, json: { role: 'student', status: 'Suspended' } });
    assert.equal(res.status, 200, res.text);
    assert.equal((await Student.findOne({ rollno: 'LG-S1' }).lean()).accountStatus, 'Suspended');
  });

  test('the MAIN audit trail includes legacy rows; another college does not see them', async () => {
    const main = await call('GET', '/api/admin/audit', { token: tokens.main });
    assert.equal(main.status, 200, main.text);
    assert.ok(main.data.some((r) => r.action === 'legacy-audit-row'));
    const b = await call('GET', '/api/admin/audit', { token: tokens.b });
    assert.ok(!b.data.some((r) => r.action === 'legacy-audit-row'));
  });
});

describe('academic setup stays in its own college', () => {
  test('another college neither lists nor counts MAIN setup', async () => {
    const b = await call('GET', '/api/admin/setup/schools', { token: tokens.b });
    assert.equal(b.status, 200, b.text);
    assert.deepEqual(b.data.map((s) => s.schoolId), ['SCH-B']);
    const main = await call('GET', '/api/admin/setup/schools', { token: tokens.main });
    assert.deepEqual(main.data.map((s) => s.schoolId), ['SCH-MAIN'], 'MAIN sees its legacy school, not college B');
    const overview = await call('GET', '/api/admin/setup/overview', { token: tokens.b });
    assert.equal(overview.status, 200, overview.text);
    assert.equal(overview.data.counts.schools, 1);
    assert.deepEqual(overview.data.schools.map((s) => s.schoolId), ['SCH-B']);
  });

  test('another college cannot archive or delete MAIN setup', async () => {
    assert.equal((await call('PUT', `/api/admin/setup/schools/${ids.mainSchool}/archive`, { token: tokens.b, json: {} })).status, 404);
    assert.equal((await call('DELETE', `/api/admin/setup/schools/${ids.mainSchool}`, { token: tokens.b })).status, 404);
    const kept = await School.findById(ids.mainSchool).lean();
    assert.ok(kept, 'still there');
    assert.notEqual(kept.status, 'Archived');

    assert.equal((await call('DELETE', `/api/admin/setup/subjects/${ids.mainSubject}`, { token: tokens.b })).status, 404);
    assert.ok(await Subject.exists({ _id: ids.mainSubject }), 'subject of a MAIN semester kept');
  });

  test('a record is created in the admin\'s own college, whatever the body says', async () => {
    const res = await call('POST', '/api/admin/setup/schools', {
      token: tokens.b, json: { schoolId: 'SCH-B2', name: 'Planted', collegeId: 'MAIN' }
    });
    assert.equal(res.status, 201, res.text);
    assert.equal((await School.findOne({ schoolId: 'SCH-B2' }).lean()).collegeId, 'COL-B');

    const subject = await call('POST', '/api/admin/setup/subjects', {
      token: tokens.b,
      json: { subjectId: 'B-INTO-MAIN', name: 'Planted', credits: 3, type: 'Theory', semesterId: 'CSE-S1', syllabusVersion: 'v1', effectiveTerm: '2026' }
    });
    assert.equal(subject.status, 404, 'cannot add a subject to another college\'s semester');
  });

  test('the owning admin can still archive its own record', async () => {
    const res = await call('PUT', `/api/admin/setup/schools/${ids.mainSchool}/archive`, { token: tokens.main, json: {} });
    assert.equal(res.status, 200, res.text);
  });
});

// College & Academic Setup: approved programmes/effective terms, batch → section
// hierarchy, subject catalogue versions, archive-on-use and historical snapshots.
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
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: CollegeProfile } = await import('../../src/models/CollegeProfile.js');
const { default: ProgrammeApproval } = await import('../../src/models/ProgrammeApproval.js');
const { default: Batch } = await import('../../src/models/Batch.js');
const { default: AcademicSection } = await import('../../src/models/AcademicSection.js');
const { default: LabGroup } = await import('../../src/models/LabGroup.js');
const { default: AcademicRoom } = await import('../../src/models/AcademicRoom.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: MarkSheet } = await import('../../src/models/MarkSheet.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_setup_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};
const COLLEGE = 'COL-SETUP';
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
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}
const create = (type, body) => call('POST', `/api/admin/setup/${type}`, { token: tokens.admin, json: body });

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Admin.create({ username: 'admin', name: 'College Admin', password, collegeId: COLLEGE, collegeName: 'Engineering College' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: COLLEGE });
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE', session: '2025-26' });
  await Student.create({ rollno: 'ST1', name: 'Student One', password, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A2', collegeId: COLLEGE });
  await Faculty.create({ facultyId: 'FT1', name: 'Faculty One', password, departmentId: 'CSE' });
  await ResultScheme.create({
    semesterId: SEM, passPercent: 40,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.student = await login('student', 'ST1');
  tokens.faculty = await login('faculty', 'FT1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('College & Academic Setup', () => {
  test('profile, school, department and approved programme carry the effective term', async () => {
    const profile = await call('PUT', '/api/admin/setup/college', {
      token: tokens.admin, json: { name: 'Engineering College', code: 'EC', affiliation: 'University', authority: 'College Admin' }
    });
    assert.equal(profile.status, 200, JSON.stringify(profile.data));
    assert.equal(profile.data.name, 'Engineering College');
    assert.equal((await CollegeProfile.findOne({ collegeId: COLLEGE }).lean()).code, 'EC');

    const school = await create('schools', { schoolId: 'ENG', name: 'School of Engineering', code: 'ENG' });
    assert.equal(school.status, 201, JSON.stringify(school.data));
    const programme = await create('programmes', {
      code: 'BTECH-CSE', name: 'B.Tech CSE', departmentId: 'CSE', schoolId: 'ENG',
      syllabusVersion: '2025', effectiveTerm: '2025-26', approvedBy: 'College Admin'
    });
    assert.equal(programme.status, 201, JSON.stringify(programme.data));
    assert.equal(programme.data.effectiveTerm, '2025-26');
    assert.ok(programme.data.approvedAt);
    ids.programme = programme.data._id;
    assert.equal((await AuditLog.countDocuments({ action: 'create-programmes' })), 1);

    const denied = await call('POST', '/api/admin/setup/programmes', { token: tokens.student, json: {} });
    assert.equal(denied.status, 403);
  });

  test('batch 2025-29 → semester 3 → section A → lab group A2 hierarchy is created', async () => {
    const batch = await create('batches', {
      batchId: '2025-29', startYear: 2025, endYear: 2029, departmentId: 'CSE', schoolId: 'ENG',
      programmeApprovalId: String(ids.programme), sections: ['A'], labGroups: ['A2']
    });
    assert.equal(batch.status, 201, JSON.stringify(batch.data));
    ids.batch = batch.data._id;
    const section = await create('sections', { code: 'A', name: 'Section A', batchId: '2025-29', departmentId: 'CSE' });
    assert.equal(section.status, 201, JSON.stringify(section.data));
    ids.section = section.data._id;
    const lab = await create('labGroups', { code: 'A2', name: 'Lab A2', batchId: '2025-29', departmentId: 'CSE' });
    assert.equal(lab.status, 201, JSON.stringify(lab.data));
    const room = await create('rooms', { roomNo: '204', name: 'DBMS Lab', type: 'Lab', capacity: 30 });
    assert.equal(room.status, 201, JSON.stringify(room.data));
    ids.usedRoom = room.data._id;
    await Timetable.create({
      semesterId: SEM, courseId: 'CSE', subjectId: 'DBMS-V1', day: 'MONDAY',
      time: '10:00 AM - 11:00 AM', roomno: '204', section: 'A', status: 'Approved', publishedAt: new Date()
    });
    const freeRoom = await create('rooms', { roomNo: '901', name: 'Store', type: 'Classroom' });
    ids.freeRoom = freeRoom.data._id;

    const list = await call('GET', '/api/admin/setup/sections?batchId=2025-29', { token: tokens.admin });
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].code, 'A');
  });

  test('subject catalogue stores approved code, credits, theory/lab type and syllabus version', async () => {
    await FacultySubject.create({ facultyId: 'FT1', subjectId: 'DBMS-V1', semesterId: SEM, courseId: 'CSE' });
    const subject = await create('subjects', {
      subjectId: 'DBMS-V1', name: 'Database Systems', credits: 4, type: 'Theory', semesterId: SEM,
      subjectCode: 'DBMS', syllabusVersion: '2025', effectiveTerm: '2025-26', approvedBy: 'College Admin',
      programmeApprovalId: String(ids.programme), batchId: '2025-29'
    });
    assert.equal(subject.status, 201, JSON.stringify(subject.data));
    ids.subject = subject.data._id;
    const catalogue = await call('GET', '/api/admin/setup/subjects', { token: tokens.admin });
    const row = catalogue.data.find((s) => s.subjectId === 'DBMS-V1');
    assert.equal(row.credits, 4);
    assert.equal(row.type, 'Theory');
    assert.equal(row.effectiveTerm, '2025-26');
    assert.equal(row.approvedBy, 'College Admin');
  });

  test('new marksheets, attendance and publications keep the batch/syllabus snapshot', async () => {
    const marks = await call('PUT', '/api/marks/DBMS-V1', {
      token: tokens.faculty,
      json: { entries: [{ rollno: 'ST1', scores: { internal: 24 }, absent: false }] }
    });
    assert.equal(marks.status, 200, JSON.stringify(marks.data));
    const sheet = await MarkSheet.findOne({ subjectId: 'DBMS-V1' }).lean();
    assert.equal(sheet.batchId, '2025-29');
    assert.equal(sheet.syllabusVersion, '2025');
    assert.equal(sheet.programmeApprovalId, String(ids.programme));

    const attendance = await call('POST', '/api/attendance', {
      token: tokens.faculty,
      json: { subjectId: 'DBMS-V1', attendanceDate: new Date().toISOString().slice(0, 10), presentRollnos: ['ST1'], section: 'A', labGroup: 'A2' }
    });
    assert.equal(attendance.status, 200, JSON.stringify(attendance.data));
    const record = await Attendance.findOne({ subjectId: 'DBMS-V1', rollno: 'ST1' }).lean();
    assert.equal(record.batchId, '2025-29');
    assert.equal(record.syllabusVersion, '2025');

    const published = await call('POST', `/api/exam-cell/results/finalize/${SEM}`, { token: tokens.admin, json: { reason: 'setup test' } });
    assert.equal(published.status, 200, JSON.stringify(published.data));
    const result = await ResultPublication.findOne({ semesterId: SEM }).lean();
    assert.equal(result.batchId, '2025-29');
    assert.equal(result.syllabusVersion, '2025');
  });

  test('snapshot resolves the batch to its approved programme, syllabus and records', async () => {
    const res = await call('GET', '/api/admin/setup/snapshot?batchId=2025-29', { token: tokens.admin });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.approval.code, 'BTECH-CSE');
    assert.equal(res.data.syllabusVersion, '2025');
    assert.equal(res.data.effectiveTerm, '2025-26');
    assert.ok(res.data.subjects.some((s) => s.subjectId === 'DBMS-V1'));
    assert.equal(res.data.records.markSheets, 1);
    assert.equal(res.data.records.attendance, 1);
    assert.equal(res.data.records.results, 1);
  });

  test('used section/subject are archived (not deleted); unused room can be deleted', async () => {
    const usedSection = await call('GET', '/api/admin/setup/sections', { token: tokens.admin });
    const section = usedSection.data.find((s) => s.code === 'A');
    assert.ok(section.usageCount > 0);
    const delSection = await call('DELETE', `/api/admin/setup/sections/${section._id}`, { token: tokens.admin });
    assert.equal(delSection.status, 409);
    const archived = await call('PUT', `/api/admin/setup/sections/${section._id}/archive`, { token: tokens.admin, json: { authority: 'College Admin' } });
    assert.equal(archived.status, 200);
    assert.equal(archived.data.status, 'Archived');
    assert.equal((await AcademicSection.findById(section._id).lean()).status, 'Archived');
    // historical student and timetable data untouched
    assert.equal((await Student.findOne({ rollno: 'ST1' }).lean()).section, 'A');

    const subjects = await call('GET', '/api/admin/setup/subjects', { token: tokens.admin });
    const subject = subjects.data.find((s) => s.subjectId === 'DBMS-V1');
    assert.ok(subject.usageCount > 0);
    assert.equal((await call('DELETE', `/api/admin/setup/subjects/${subject._id}`, { token: tokens.admin })).status, 409);
    assert.equal((await call('PUT', `/api/admin/setup/subjects/${subject._id}/archive`, { token: tokens.admin, json: {} })).data.status, 'Archived');
    assert.equal((await MarkSheet.countDocuments({ subjectId: 'DBMS-V1' })), 1, 'marks preserved');

    assert.equal((await call('DELETE', `/api/admin/setup/rooms/${ids.freeRoom}`, { token: tokens.admin })).status, 200);
    assert.equal((await call('DELETE', `/api/admin/setup/rooms/${ids.usedRoom}`, { token: tokens.admin })).status, 409);
    assert.equal((await AuditLog.countDocuments({ action: 'archive-subjects' })), 1);
  });

  test('revised syllabus is a new version with its own effective term and archives the old one', async () => {
    const revised = await create('subjects', {
      subjectId: 'DBMS-V2', name: 'Database Systems', credits: 4, type: 'Theory', semesterId: SEM,
      syllabusVersion: '2026', effectiveTerm: '2026-27', approvedBy: 'Dean',
      previousVersionId: String(ids.subject), batchId: '2025-29'
    });
    assert.equal(revised.status, 201, JSON.stringify(revised.data));
    assert.equal(revised.data.effectiveTerm, '2026-27');
    assert.equal((await Subject.findById(ids.subject).lean()).status, 'Archived');
    assert.equal((await Subject.findOne({ subjectId: 'DBMS-V2' }).lean()).status, 'Active');
    assert.equal(revised.data.previousVersionId, 'DBMS-V1');
    const snapshot = await call('GET', '/api/admin/setup/snapshot?batchId=2025-29', { token: tokens.admin });
    assert.ok(snapshot.data.subjects.some((s) => s.syllabusVersion === '2025'), 'old batch still sees its original syllabus');
  });
});

// Admin academic operations: class lists, rooms, approved subjects, approved
// allocation entry (Approved by vs Entered by), clash-checked timetable draft,
// HOD publish reflected on both portals, and the existing HOD/Dean shared flow.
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
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: AcademicRoom } = await import('../../src/models/AcademicRoom.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: SharedFacultyRequest } = await import('../../src/models/SharedFacultyRequest.js');
const { default: LabBooking } = await import('../../src/models/LabBooking.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_admin_acad_${Date.now()}`;
let server;
let base;
const tokens = {};
let draftId;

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
  await Admin.create({ username: 'admin', name: 'College Admin', password, collegeId: 'MAIN' });
  await Hod.create({ hodId: 'HD1', name: 'HOD CSE', password, departmentId: 'CSE', schoolId: 'ENG' });
  await Faculty.create({ facultyId: 'FT1', name: 'Prof. Khan', password, departmentId: 'CSE', schoolId: 'ENG' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', courseType: 'B.Tech' });
  await Semester.create({ semesterId: 'CSE-S3', name: 'Semester 3', courseId: 'CSE' });
  await Subject.create({
    subjectId: 'DBMS-V1', name: 'Database Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4,
    status: 'Active', syllabusVersion: '2026', effectiveTerm: '2026-27', approvedBy: 'Dean'
  });
  await Student.create(
    Array.from({ length: 10 }, (_, i) => ({
      rollno: `ST${i + 1}`, name: `Student ${i + 1}`, password, courseId: 'CSE', semesterId: 'CSE-S3',
      section: i < 5 ? 'A' : 'B', labGroup: i % 2 ? 'A2' : 'A1'
    }))
  );
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.hod = await login('hod', 'HD1');
  tokens.faculty = await login('faculty', 'FT1');
  tokens.student = await login('student', 'ST1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Admin academic operations', () => {
  test('class list, room maintenance and approved subject catalogue', async () => {
    const list = await call('GET', '/api/admin/academic/class-list?semesterId=CSE-S3&section=A&labGroup=A2', { token: tokens.admin });
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.equal(list.data.count, 2);
    assert.ok(list.data.students.every((s) => s.section === 'A' && s.labGroup === 'A2'));

    const room = await call('POST', '/api/admin/academic/rooms', {
      token: tokens.admin, json: { roomNo: '204', name: 'DBMS Lab', type: 'Lab', capacity: 30 }
    });
    assert.equal(room.status, 200, JSON.stringify(room.data));
    assert.equal((await AcademicRoom.countDocuments({ roomNo: '204' })), 1);

    const subjects = await call('GET', '/api/admin/academic/subjects', { token: tokens.admin });
    const row = subjects.data.find((s) => s.subjectId === 'DBMS-V1');
    assert.equal(row.credits, 4);
    assert.equal(row.type, 'Theory');
    assert.equal(row.syllabusVersion, '2026');
    assert.equal(row.effectiveTerm, '2026-27');
  });

  test('admin-approved allocation records Approved by and Entered by separately', async () => {
    const res = await call('POST', '/api/admin/academic/allocations', {
      token: tokens.admin,
      json: {
        facultyId: 'FT1', subjectId: 'DBMS-V1', semesterId: 'CSE-S3', section: 'A',
        approvedBy: 'Dean of Academics', authorityRef: 'APPT-2026-41'
      }
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.approvedBy, 'Dean of Academics');
    assert.equal(res.data.decisionBy, 'Dean of Academics');
    assert.equal(res.data.enteredBy, 'admin');
    assert.equal(res.data.status, 'Approved');
    const stored = await TeachingAllocation.findOne({ subjectId: 'DBMS-V1' }).lean();
    assert.equal(stored.approvedBy, 'Dean of Academics');
    assert.equal(stored.enteredBy, 'admin');
    const audit = await AuditLog.findOne({ action: 'admin-approved-allocation' }).lean();
    assert.equal(audit.decisionBy, 'Dean of Academics');
    assert.equal(audit.enteredBy, 'admin');
    assert.match(audit.comment, /Approved by Dean of Academics, entered by admin/);
  });

  test('timetable draft refuses teacher/room/section overlaps, HOD publishes one record', async () => {
    const first = await call('POST', '/api/admin/academic/timetable/draft', {
      token: tokens.admin,
      json: {
        semesterId: 'CSE-S3', courseId: 'CSE', subjectId: 'DBMS-V1', day: 'MONDAY',
        time: '10:00 AM - 11:00 AM', roomno: '204', section: 'A', classType: 'Lecture'
      }
    });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.status, 'Pending');
    assert.equal(first.data.publishedAt ?? null, null);
    draftId = first.data._id;

    // Same teacher + same room + same section at the same time.
    const clashRoom = await call('POST', '/api/admin/academic/timetable/draft', {
      token: tokens.admin,
      json: {
        semesterId: 'CSE-S3', courseId: 'CSE', subjectId: 'DBMS-V1', day: 'MONDAY',
        time: '10:30 AM - 11:30 AM', roomno: '204', section: 'A'
      }
    });
    assert.equal(clashRoom.status, 409, JSON.stringify(clashRoom.data));
    assert.match(clashRoom.data.message, /overlapping/i);

    const clashSection = await call('POST', '/api/admin/academic/timetable/draft', {
      token: tokens.admin,
      json: {
        semesterId: 'CSE-S3', courseId: 'CSE', subjectId: 'DBMS-V1', day: 'MONDAY',
        time: '10:15 AM - 11:15 AM', roomno: '999', section: 'A'
      }
    });
    assert.equal(clashSection.status, 409);

    // A different section in a different room is allowed (faculty still overlaps
    // only if the same approved allocation applies to it — here it does not).
    const published = await call('POST', `/api/hod/timetable/${draftId}/publish`, { token: tokens.hod });
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.equal(published.data.status, 'Approved');
    assert.ok(published.data.publishedAt);
    assert.equal((await Timetable.findById(draftId).lean()).publishedBy, 'HD1');

    const studentView = await call('GET', '/api/student/timetable', { token: tokens.student });
    assert.ok(studentView.data.sessions.some((s) => s.slotId === String(draftId) && s.room === '204'));

    const facultyView = await call('GET', '/api/timetable/faculty', { token: tokens.faculty });
    assert.ok(facultyView.data.some((s) => String(s._id) === String(draftId)));
    assert.equal((await Timetable.findById(draftId).lean()).publishedAt !== null, true);
  });

  test('shared faculty and lab requests stay in the existing HOD/Dean workflow', async () => {
    await SharedFacultyRequest.create({
      requestId: 'SHR-1', schoolId: 'ENG', fromDepartment: 'EC', toDepartment: 'CSE',
      subjectId: 'DBMS-V1', semesterId: 'CSE-S3', section: 'A', status: 'Pending Dean', pendingWith: 'Dean'
    });
    await LabBooking.create({
      schoolId: 'ENG', departmentId: 'EC', labName: 'Central Lab', day: 'TUESDAY',
      startTime: '02:00 PM', endTime: '03:00 PM', status: 'Pending', requestedBy: 'HD-EC'
    });
    const res = await call('GET', '/api/admin/academic/shared-requests', { token: tokens.admin });
    assert.equal(res.status, 200);
    assert.equal(res.data.faculty.length, 1);
    assert.equal(res.data.faculty[0].status, 'Pending Dean');
    assert.equal(res.data.labs[0].status, 'Pending');
    assert.match(res.data.note, /HOD \/ Dean workflow/);
    const denied = await call('GET', '/api/admin/academic/shared-requests', { token: tokens.student });
    assert.equal(denied.status, 403);
  });
});

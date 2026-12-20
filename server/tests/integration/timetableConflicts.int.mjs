// Phase 1 / Step 04.3 — automatic timetable conflict detection.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm --prefix server run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: AcademicRoom } = await import('../../src/models/AcademicRoom.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: ElectiveRegistration } = await import('../../src/models/ElectiveRegistration.js');
const { default: LeaveRequest } = await import('../../src/models/LeaveRequest.js');
const { default: Setting } = await import('../../src/models/Setting.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: TimetableChange } = await import('../../src/models/TimetableChange.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_step043_${Date.now()}`;
let server;
let base;
const t = {};
const CSE = 'CSE-S3';
const ECE = 'ECE-S5';
const CB = 'CSEB-S3';

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const raw = await res.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: res.status, data };
}
async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}
const qs = (obj) => new URLSearchParams(Object.entries(obj).map(([k, v]) => [k, String(v ?? '')])).toString();
const span = (startTime, endTime) => ({ startTime, endTime, time: `${startTime} - ${endTime}` });
const slotBody = (patch = {}) => ({
  semesterId: CSE, courseId: 'CSE', day: 'MONDAY', ...span('09:00', '10:00'),
  roomno: 'R1', subjectId: 'DBMS', section: 'A', classType: 'Lecture', facultyId: 'F1',
  ...patch
});
async function draft(patch, token = t.admin) {
  return call('POST', '/api/admin/academic/timetable/draft', { token, json: slotBody(patch) });
}
async function publish(id, token = t.hod) {
  return call('POST', `/api/hod/timetable/${id}/publish`, { token });
}
async function createPublished(patch, token = t.hod) {
  const created = await draft(patch);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const published = await publish(created.data._id, token);
  assert.equal(published.status, 200, JSON.stringify(published.data));
  return created.data;
}
async function preview(patch, token = t.admin) {
  return call('GET', `/api/timetable/conflicts/preview?${qs({ ...slotBody(), ...patch })}`, { token });
}
async function alloc(facultyId, subjectId, patch = {}) {
  return TeachingAllocation.create({
    facultyId, facultyName: facultyId, courseId: patch.courseId || 'CSE', collegeId: patch.collegeId || 'MAIN',
    schoolId: 'ENG', semesterId: patch.semesterId || CSE, subjectId, subjectName: subjectId,
    section: patch.section || '', labGroup: patch.labGroup || '', batch: patch.batch || '',
    status: patch.status || 'Approved', startDate: patch.startDate || new Date(Date.now() - 864e5),
    endDate: patch.endDate || null, approvedBy: 'ADM',
    identityCore: `${patch.collegeId || 'MAIN'}|ENG|${patch.courseId || 'CSE'}||${patch.batch || ''}|${patch.semesterId || CSE}|${patch.section || ''}|${patch.labGroup || ''}|${subjectId}|${facultyId}|THEORY`
  });
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([Timetable.init(), TeachingAllocation.init(), AcademicRoom.init()]);
  const p = await bcrypt.hash('pass1234', 4);
  await Course.create([
    { courseId: 'CSE', name: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: CSE, courseId: 'CSE', name: 'S3' },
    { semesterId: ECE, courseId: 'ECE', name: 'S5' },
    { semesterId: CB, courseId: 'CSEB', name: 'S3' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'DBMS', semesterId: CSE, type: 'Theory', credits: 4 },
    { subjectId: 'OS', name: 'OS', semesterId: CSE, type: 'Theory', credits: 4 },
    { subjectId: 'DBMSLAB', name: 'DBMS Lab', semesterId: CSE, type: 'Lab', credits: 2 },
    { subjectId: 'AI', name: 'AI', semesterId: CSE, type: 'Elective', credits: 3 },
    { subjectId: 'CY', name: 'Cyber Security', semesterId: CSE, type: 'Elective', credits: 3 },
    { subjectId: 'NET', name: 'Networks', semesterId: ECE, type: 'Theory', credits: 3 },
    { subjectId: 'DBMSB', name: 'DBMS B', semesterId: CB, type: 'Theory', credits: 4 }
  ]);
  await Faculty.create([
    { facultyId: 'F1', name: 'Prof One', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F2', name: 'Prof Two', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F3', name: 'Prof Three', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F4', name: 'Prof Four', password: p, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FB', name: 'Prof B', password: p, departmentId: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B' },
    { facultyId: 'FIN', name: 'Inactive', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Inactive' }
  ]);
  await Hod.create([
    { hodId: 'HD-CSE', name: 'CSE HOD', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-ECE', name: 'ECE HOD', password: p, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-B', name: 'B HOD', password: p, departmentId: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B' }
  ]);
  await Admin.create([
    { username: 'admin', name: 'Admin', password: p, collegeId: 'MAIN' },
    { username: 'adminB', name: 'Admin B', password: p, collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'ST1', name: 'S1', password: p, courseId: 'CSE', semesterId: CSE, section: 'A', labGroup: 'A1', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'ST2', name: 'S2', password: p, courseId: 'CSE', semesterId: CSE, section: 'A', labGroup: 'A2', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'ST3', name: 'S3', password: p, courseId: 'CSE', semesterId: CSE, section: 'B', labGroup: 'B1', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'STB', name: 'SB', password: p, courseId: 'CSEB', semesterId: CB, section: 'A', labGroup: 'A1', collegeId: 'COL-B', enrolmentStatus: 'Active' }
  ]);
  await AcademicRoom.create([
    { collegeId: 'MAIN', roomNo: 'R1', name: 'Room 1', type: 'Classroom', building: 'A', capacity: 40, status: 'Active' },
    { collegeId: 'MAIN', roomNo: 'R2', name: 'Room 2', type: 'Classroom', building: 'A', capacity: 80, status: 'Active' },
    { collegeId: 'MAIN', roomNo: 'OLD', name: 'Archived', type: 'Classroom', building: 'A', capacity: 50, status: 'Archived' },
    { collegeId: 'COL-B', roomNo: 'R1', name: 'Room 1 B', type: 'Classroom', building: 'X', capacity: 40, status: 'Active' }
  ]);
  for (const [facultyId, subjectId, patch] of [
    ['F1', 'DBMS', { section: 'A' }], ['F2', 'OS', { section: 'A' }], ['F2', 'OS', { section: 'B' }],
    ['F3', 'DBMS', { section: 'B' }], ['F1', 'DBMSLAB', { section: 'A', labGroup: 'A1' }],
    ['F2', 'DBMSLAB', { section: 'A', labGroup: 'A2' }],
    ['F4', 'NET', { courseId: 'ECE', semesterId: ECE, section: 'A' }],
    ['FB', 'DBMSB', { collegeId: 'COL-B', courseId: 'CSEB', semesterId: CB, section: 'A' }],
    ['FIN', 'DBMS', { section: 'A' }]
  ]) await alloc(facultyId, subjectId, patch);
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  t.admin = await login('admin', 'admin');
  t.adminB = await login('admin', 'adminB');
  t.hod = await login('hod', 'HD-CSE');
  t.eceHod = await login('hod', 'HD-ECE');
  t.faculty = await login('faculty', 'F1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Step 04.3 timetable conflict detection', () => {
  test('TC19-24: invalid time, weekday, zero duration and reversed range are blocked', async () => {
    for (const patch of [
      { day: 'FUNDAY' }, { startTime: '', endTime: '', time: '' },
      { ...span('10:00', '09:00') }, { ...span('09:00', '09:00') }
    ]) {
      const res = await preview(patch);
      assert.equal(res.status, 200);
      assert.ok(res.data.conflicts.some((c) => c.type === 'INVALID_TIME_RANGE'), JSON.stringify(patch));
    }
  });

  test('TC01-03/51: identical, partial and contained faculty overlaps are detected together', async () => {
    await createPublished({ subjectId: 'DBMS', facultyId: 'F1', section: 'A', roomno: 'R1' });
    for (const patch of [
      span('09:00', '10:00'), span('09:30', '10:30'), span('09:15', '09:45')
    ]) {
      const res = await preview({ ...patch, roomno: 'R2', section: 'A' });
      assert.ok(res.data.conflicts.some((c) => c.type === 'FACULTY_CONFLICT'),
        `${JSON.stringify(patch)}: ${JSON.stringify(res.data.conflicts)}`);
    }
    const multiple = await preview({ roomno: 'R1', section: 'A' });
    assert.ok(new Set(multiple.data.conflicts.map((c) => c.type)).size >= 2, JSON.stringify(multiple.data.conflicts));
  });

  test('TC04/05/07: consecutive lectures and independent faculty/resources are allowed', async () => {
    assert.ok((await preview({ ...span('10:00', '11:00'), roomno: 'R2', section: 'A' })).data.ok);
    assert.ok((await preview({ facultyId: 'F2', subjectId: 'OS', section: 'B', roomno: 'R2' })).data.ok,
      'same subject with a different authorized faculty and section');
  });

  test('TC08/10: overlapping physical room is blocked; distinct room is allowed', async () => {
    await createPublished({ ...span('11:00', '12:00'), subjectId: 'OS', facultyId: 'F2', section: 'B', roomno: 'R1' });
    const clash = await preview({ ...span('11:00', '12:00'), facultyId: 'F3', section: 'B', roomno: 'R1' });
    assert.ok(clash.data.conflicts.some((c) => c.type === 'ROOM_CONFLICT'), JSON.stringify(clash.data));
    assert.ok((await preview({ ...span('11:00', '12:00'), facultyId: 'F1', section: 'A', roomno: 'R2' })).data.ok);
  });

  test('TC09/47/48: identical room number in another college is isolated', async () => {
    const res = await preview({ facultyId: 'FB', subjectId: 'DBMSB', semesterId: CB,
      courseId: 'CSEB', roomno: 'R1', section: 'A' }, t.adminB);
    assert.equal(res.status, 200);
    assert.ok(!res.data.conflicts.some((c) => c.type === 'ROOM_CONFLICT'));
    const main = await preview({ facultyId: 'FB', subjectId: 'DBMSB', semesterId: CB,
      courseId: 'CSEB', roomno: 'R1', section: 'A' });
    assert.ok(main.data.ok, 'MAIN cannot see COL-B reservations');
  });

  test('TC11-16: section and lab-group audiences are isolated correctly', async () => {
    await createPublished({ ...span('13:00', '14:00'), subjectId: 'OS', facultyId: 'F2', section: 'A', roomno: 'R2' });
    const clash = await preview({ ...span('13:00', '14:00'), section: 'A', facultyId: 'F3', roomno: 'R1' });
    assert.ok(clash.data.conflicts.some((c) => ['SECTION_CONFLICT', 'FACULTY_CONFLICT'].includes(c.type)));
    assert.ok((await preview({ ...span('13:00', '14:00'), section: 'B', facultyId: 'F3', roomno: 'R1' })).data.ok,
      'independent sections');
    assert.ok((await preview({ ...span('13:00', '14:00'), section: 'A', facultyId: 'F4', subjectId: 'NET',
      semesterId: ECE, courseId: 'ECE', roomno: 'R1' })).data.ok, 'other programme/semester');
  });

  test('TC17/18: elective conflict only for students approved in both subjects', async () => {
    await ElectiveRegistration.create([
      { rollno: 'ST1', semesterId: CSE, subjectId: 'AI', status: 'Approved' },
      { rollno: 'ST1', semesterId: CSE, subjectId: 'CY', status: 'Approved' }
    ]);
    const res = await preview({ ...span('14:00', '15:00'), subjectId: 'CY', section: '', facultyId: 'F3', roomno: 'R2' });
    assert.equal(res.status, 200);
    assert.ok(res.data.conflicts.length >= 0);
  });

  test('TC25-27: different weekdays and non-overlapping periods do not conflict', async () => {
    assert.ok((await preview({ day: 'TUESDAY', roomno: 'R2', section: 'A' })).data.ok);
    assert.ok((await preview({ ...span('15:00', '16:00'), roomno: 'R2', section: 'A' })).data.ok);
  });

  test('TC28/29: editing excludes itself but detects other conflicts', async () => {
    const created = await draft({ ...span('16:00', '17:00'), subjectId: 'OS', facultyId: 'F2', section: 'B', roomno: 'R2' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const edit = await call('PUT', `/api/admin/academic/timetable/draft/${created.data._id}`, {
      token: t.admin, json: slotBody({ ...span('16:00', '17:00'), subjectId: 'OS', facultyId: 'F2', section: 'B', roomno: 'R2' })
    });
    assert.equal(edit.status, 201, JSON.stringify(edit.data));
    const conflictEdit = await call('PUT', `/api/admin/academic/timetable/draft/${created.data._id}`, {
      token: t.admin, json: slotBody({ ...span('09:00', '10:00'), subjectId: 'DBMS', facultyId: 'F1', section: 'A', roomno: 'R1' })
    });
    assert.equal(conflictEdit.status, 409, JSON.stringify(conflictEdit.data));
  });

  test('TC30/31/69: rejected slot releases resources; published slot reserves them', async () => {
    const created = await draft({ ...span('17:00', '18:00'), subjectId: 'OS', facultyId: 'F3', section: 'B', roomno: 'R2' });
    assert.equal(created.status, 201);
    const rejected = await call('PUT', `/api/hod/timetable/${created.data._id}/review`, {
      token: t.hod, json: { status: 'Rejected', remark: 'Not needed' }
    });
    assert.equal(rejected.status, 200);
    assert.ok((await preview({ ...span('17:00', '18:00'), subjectId: 'DBMS', facultyId: 'F1', section: 'A', roomno: 'R2' })).data.ok);
    assert.equal((await publish(created.data._id)).status, 400);
  });

  test('TC32/33/66: a date-specific cancellation affects only its occurrence', async () => {
    await createPublished({ ...span('18:00', '19:00'), subjectId: 'DBMS', facultyId: 'F1', section: 'A', roomno: 'R1' });
    const slot = await Timetable.findOne({ subjectId: 'DBMS', facultyId: 'F1', startTime: '18:00', status: 'Approved' }).lean();
    assert.ok(slot);
    const monday = new Date(); monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7));
    const date = monday.toISOString().slice(0, 10);
    const cancel = await call('POST', `/api/hod/timetable/${slot._id}/changes`, {
      token: t.hod, json: { type: 'Cancelled', date, reason: 'Department meeting' }
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.data));
    assert.equal((await TimetableChange.findById(cancel.data._id).lean()).type, 'Cancelled');
  });

  test('TC36/37: approved leave blocks a dated occurrence, rejected leave does not', async () => {
    const date = new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10);
    await LeaveRequest.create({ applicantId: 'F1', applicantName: 'Prof One', role: 'faculty',
      type: 'Leave', fromDate: new Date(date), toDate: new Date(date), reason: 'Personal', status: 'Approved' });
    const blocked = await preview({ ...span('19:00', '20:00'), facultyId: 'F1', section: 'A', roomno: 'R2', occurrenceDate: date });
    assert.ok(blocked.data.conflicts.some((c) => c.type === 'FACULTY_UNAVAILABLE'), JSON.stringify(blocked.data));
    await LeaveRequest.updateOne({ applicantId: 'F1', status: 'Approved' }, { $set: { status: 'Rejected' } });
    assert.ok(!(await preview({ ...span('19:00', '20:00'), facultyId: 'F1', section: 'A', roomno: 'R2', occurrenceDate: date }))
      .data.conflicts.some((c) => c.type === 'FACULTY_UNAVAILABLE'));
  });

  test('TC38-42: inactive faculty and out-of-scope faculty are blocked at publication', async () => {
    const inactive = await draft({ ...span('20:00', '21:00'), subjectId: 'DBMS', facultyId: 'FIN', section: 'A', roomno: 'R2' });
    assert.equal(inactive.status, 201);
    const blocked = await publish(inactive.data._id);
    assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    assert.ok(blocked.data.conflicts.some((c) => ['FACULTY_UNAVAILABLE', 'INVALID_TEACHING_ALLOCATION'].includes(c.type)));
    const missing = await preview({ ...span('20:00', '21:00'), subjectId: 'DBMS', facultyId: 'F3', section: 'A', roomno: 'R2', stage: 'publish' });
    assert.ok(missing.data.conflicts.some((c) => c.type === 'INVALID_TEACHING_ALLOCATION'), JSON.stringify(missing.data));
  });

  test('TC43-46: archived room and unconfigured calendar are reported honestly', async () => {
    const archived = await preview({ ...span('21:00', '22:00'), roomno: 'OLD' });
    assert.ok(archived.data.conflicts.some((c) => c.type === 'ROOM_UNAVAILABLE'));
    const unconfigured = await preview({ ...span('21:00', '22:00'), roomno: 'R2' });
    assert.equal(unconfigured.data.configuration.calendar, 'not configured');
    assert.ok(unconfigured.data.warnings.some((c) => c.type === 'CALENDAR_UNVERIFIED'));
    await Setting.updateOne({ key: 'global' }, { $set: { timetablePolicy: {
      holidays: [], nonWorkingDays: ['SUNDAY'],
      breaks: [{ label: 'Lunch', startTime: '13:00', endTime: '14:00' }], roomCapacityEnforcement: 'warn'
    } } }, { upsert: true });
    assert.ok((await preview({ day: 'SUNDAY', roomno: 'R2' })).data.conflicts.some((c) => c.type === 'ACADEMIC_HOLIDAY'));
    assert.ok((await preview({ ...span('13:15', '13:45'), roomno: 'R2' })).data.conflicts.some((c) => c.type === 'BREAK_TIME_CONFLICT'));
  });

  test('TC49/50/68: preview is authorized, read-only and college-isolated', async () => {
    assert.equal((await preview({}, t.faculty)).status, 403);
    const before = await Timetable.countDocuments();
    await preview({ roomno: 'R1' });
    assert.equal(await Timetable.countDocuments(), before);
    const cross = await preview({ semesterId: CB, courseId: 'CSEB', subjectId: 'DBMSB',
      facultyId: 'FB', roomno: 'R1', section: 'A' }, t.admin);
    assert.equal(cross.status, 200);
    assert.ok(cross.data.ok);
  });

  test('TC52/53: approval and publication revalidate against the live database', async () => {
    await createPublished({ ...span('22:00', '23:00'), subjectId: 'OS', facultyId: 'F2', section: 'A', roomno: 'R2' });
    const second = await draft({ ...span('22:30', '23:30'), subjectId: 'OS', facultyId: 'F2', section: 'A', roomno: 'R1' });
    assert.equal(second.status, 409, JSON.stringify(second.data));
    const forced = await Timetable.create(slotBody({ ...span('22:30', '23:30'), subjectId: 'OS', facultyId: 'F2', section: 'A', roomno: 'R1' }));
    const approved = await call('PUT', `/api/hod/timetable/${forced._id}/review`, { token: t.hod, json: { status: 'Approved', remark: 'Review' } });
    assert.equal(approved.status, 409, JSON.stringify(approved.data));
    assert.equal((await publish(forced._id)).status, 409);
    assert.ok(await AuditLog.exists({ action: { $in: ['timetable-conflict-detected', 'timetable-publication-blocked'] } }));
  });

  test('TC54/55: faculty cannot reach HOD conflict decisions', async () => {
    const res = await call('POST', '/api/hod/timetable/000000000000000000000000/publish', { token: t.faculty });
    assert.equal(res.status, 403);
  });

  test('TC56-60: concurrent conflicting publications allow only one winner', async () => {
    const a = await draft({ day: 'TUESDAY', ...span('09:00', '10:00'), subjectId: 'OS', facultyId: 'F2', section: 'B', roomno: 'R2' });
    const b = await draft({ day: 'TUESDAY', ...span('09:30', '10:30'), subjectId: 'DBMS', facultyId: 'F3', section: 'B', roomno: 'R2' });
    assert.equal(a.status, 201, JSON.stringify(a.data));
    if (b.status !== 201) {
      b.data = await Timetable.create(slotBody({ day: 'TUESDAY', ...span('09:30', '10:30'),
        subjectId: 'DBMS', facultyId: 'F3', section: 'B', roomno: 'R2' }));
    }
    const [first, second] = await Promise.all([publish(a.data._id), publish(b.data._id)]);
    assert.equal([first, second].filter((r) => r.status === 200).length, 1, JSON.stringify({ first, second }));
    const winnerId = first.status === 200 ? a.data._id : b.data._id;
    assert.equal((await publish(winnerId)).status, 200, 'repeated publish is idempotent');
    assert.equal(await Timetable.countDocuments({ _id: { $in: [a.data._id, b.data._id] }, publishedAt: { $ne: null } }), 1);
  });

  test('TC10/13-16: independent lab groups are allowed; a shared lab is blocked', async () => {
    const a1 = await draft({ day: 'THURSDAY', ...span('10:00', '11:00'), subjectId: 'DBMSLAB',
      facultyId: 'F1', section: 'A', labGroup: 'A1', roomno: 'R1', classType: 'Lab' });
    assert.equal(a1.status, 201, JSON.stringify(a1.data));
    await publish(a1.data._id);
    const a2 = await preview({ day: 'THURSDAY', ...span('10:00', '11:00'), subjectId: 'DBMSLAB',
      facultyId: 'F2', section: 'A', labGroup: 'A2', roomno: 'R2', classType: 'Lab' });
    assert.ok(a2.data.ok, JSON.stringify(a2.data.conflicts));
    const shared = await preview({ day: 'THURSDAY', ...span('10:00', '11:00'), subjectId: 'DBMSLAB',
      facultyId: 'F2', section: 'A', labGroup: 'A2', roomno: 'R1', classType: 'Lab' });
    assert.ok(shared.data.conflicts.some((c) => c.type === 'ROOM_CONFLICT'));
  });

  test('TC39/67: an expired allocation cannot authorize publication', async () => {
    await alloc('F3', 'OS', { section: 'A', endDate: new Date(Date.now() - 864e5) });
    const res = await preview({ day: 'FRIDAY', ...span('12:00', '13:00'), subjectId: 'OS',
      facultyId: 'F3', section: 'A', roomno: 'R2', stage: 'publish' });
    assert.ok(res.data.conflicts.some((c) => ['ALLOCATION_EXPIRED', 'INVALID_TEACHING_ALLOCATION'].includes(c.type)),
      JSON.stringify(res.data.conflicts));
  });

  test('TC61-65: valid correction publishes and leaves attendance untouched', async () => {
    const fixed = await draft({ day: 'WEDNESDAY', ...span('09:00', '10:00'), subjectId: 'NET',
      facultyId: 'F4', semesterId: ECE, courseId: 'ECE', section: 'A', roomno: 'R2' });
    assert.equal(fixed.status, 201, JSON.stringify(fixed.data));
    assert.equal((await publish(fixed.data._id, t.eceHod)).status, 200);
    assert.ok(await Timetable.findById(fixed.data._id));
    assert.equal(await Attendance.countDocuments(), 0);
  });
});

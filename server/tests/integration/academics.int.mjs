// Integration tests for the student dashboard and "My Academics":
// section / lab-group timetable, one-day changes, faculty from approved allocations,
// elective registration, and earlier-semester records after promotion.
// Needs MongoDB; uses its own throw-away database.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');
const { default: ResultPublication } = await import('../../src/models/ResultPublication.js');
const { DAY_KEYS, ymd } = await import('../../src/utils/schedule.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_academics_test_${Date.now()}`;
let server;
let base;
const tokens = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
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

// All weekly slots run on the day two days from now, so the week view always contains them.
const target = new Date();
target.setHours(0, 0, 0, 0);
target.setDate(target.getDate() + 2);
const DAY = DAY_KEYS[target.getDay()];
const TARGET = ymd(target);
const nextWeek = new Date(target);
nextWeek.setDate(target.getDate() + 7);
const published = { status: 'Approved', publishedAt: new Date() };
const slotIds = {};

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', courseType: 'B.Tech', schoolId: 'SOE' },
    { courseId: 'ECE', name: 'Electronics', courseType: 'B.Tech', schoolId: 'SOE' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S2', name: 'Semester 2', courseId: 'CSE' },
    { semesterId: 'CSE-S3', name: 'Semester 3', courseId: 'CSE' },
    { semesterId: 'CSE-S4', name: 'Semester 4', courseId: 'CSE' },
    { semesterId: 'CSE-S5', name: 'Semester 5', courseId: 'CSE' }
  ]);
  await Subject.create([
    { subjectId: 'CS201', name: 'Programming', semesterId: 'CSE-S2', credits: 4 },
    { subjectId: 'CS301', name: 'Data Structures', semesterId: 'CSE-S3', credits: 4, type: 'Theory' },
    { subjectId: 'CS302', name: 'Maths III', semesterId: 'CSE-S3', credits: 3, type: 'Theory' },
    { subjectId: 'CS311', name: 'DS Lab', semesterId: 'CSE-S3', credits: 2, type: 'Lab' },
    { subjectId: 'CS351', name: 'Cloud Computing', semesterId: 'CSE-S3', credits: 3, type: 'Elective', electiveGroup: 'Elective I' },
    { subjectId: 'CS352', name: 'Data Mining', semesterId: 'CSE-S3', credits: 3, type: 'Elective', electiveGroup: 'Elective I' },
    { subjectId: 'CS501', name: 'Compilers', semesterId: 'CSE-S5', credits: 4 }
  ]);
  await Student.create([
    { rollno: 'A001', name: 'Student A', password, courseId: 'CSE', semesterId: 'CSE-S3', section: 'A', labGroup: 'A2' },
    { rollno: 'B001', name: 'Student B', password, courseId: 'CSE', semesterId: 'CSE-S3', section: 'B', labGroup: 'B1' },
    { rollno: 'C001', name: 'Student C', password, courseId: 'CSE', semesterId: 'CSE-S5', section: 'A', labGroup: 'A1' }
  ]);
  await Faculty.create([
    { facultyId: 'F1', name: 'Prof Section A', password, departmentId: 'CSE' },
    { facultyId: 'F2', name: 'Prof Section B', password, departmentId: 'CSE' },
    { facultyId: 'F3', name: 'Lab A2 Faculty', password, departmentId: 'CSE' },
    { facultyId: 'F4', name: 'Lab A1 Faculty', password, departmentId: 'CSE' },
    { facultyId: 'F9', name: 'Substitute', password, departmentId: 'CSE' }
  ]);
  await Hod.create([
    { hodId: 'HCSE', name: 'HOD CSE', password, departmentId: 'CSE', schoolId: 'SOE' },
    { hodId: 'HECE', name: 'HOD ECE', password, departmentId: 'ECE', schoolId: 'SOE' }
  ]);
  await Admin.create({ username: 'admin', name: 'Admin', password });

  const slots = await Timetable.create([
    { semesterId: 'CSE-S3', courseId: 'CSE', day: DAY, time: '09:00 - 10:00', subjectId: 'CS301', section: 'A', roomno: 'R1', ...published },
    { semesterId: 'CSE-S3', courseId: 'CSE', day: DAY, time: '09:00 - 10:00', subjectId: 'CS301', section: 'B', roomno: 'R2', ...published },
    { semesterId: 'CSE-S3', courseId: 'CSE', day: DAY, time: '10:00 - 11:00', subjectId: 'CS302', roomno: 'Hall', ...published },
    { semesterId: 'CSE-S3', courseId: 'CSE', day: DAY, time: '11:00 - 13:00', subjectId: 'CS311', section: 'A', labGroup: 'A2', classType: 'Lab', roomno: 'Lab2', ...published },
    { semesterId: 'CSE-S3', courseId: 'CSE', day: DAY, time: '11:00 - 13:00', subjectId: 'CS311', section: 'A', labGroup: 'A1', classType: 'Lab', roomno: 'Lab1', ...published },
    { semesterId: 'CSE-S3', courseId: 'CSE', day: DAY, time: '14:00 - 15:00', subjectId: 'CS302', section: 'A', status: 'Pending' },
    { semesterId: 'CSE-S5', courseId: 'CSE', day: DAY, time: '09:00 - 10:00', subjectId: 'CS501', status: 'Pending' }
  ]);
  [slotIds.lectureA, slotIds.lectureB, slotIds.common, slotIds.labA2] = slots.map((s) => String(s._id));

  await TeachingAllocation.create([
    { facultyId: 'F1', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'CS301', section: 'A', status: 'Approved' },
    { facultyId: 'F2', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'CS301', section: 'B', status: 'Approved' },
    { facultyId: 'F3', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'CS311', section: 'A', labGroup: 'A2', status: 'Approved' },
    { facultyId: 'F4', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'CS311', section: 'A', labGroup: 'A1', status: 'Approved' },
    { facultyId: 'F9', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'CS302', status: 'Proposed' }
  ]);
  await FeeStructure.create({
    courseId: 'CSE', semesterId: 'CSE-S3', heads: [{ name: 'Tuition', amount: 50000 }],
    dueDate: new Date(Date.now() + 10 * 864e5)
  });
  await ResultPublication.create({
    semesterId: 'CSE-S2', scope: 'final', publishedAt: new Date(),
    rows: [
      { rollno: 'A001', name: 'Student A', subjectId: 'CS201', subjectName: 'Programming', marks: 78, max: 100, percentage: 78, grade: 'A', passed: true },
      { rollno: 'B001', name: 'Student B', subjectId: 'CS201', subjectName: 'Programming', marks: 30, max: 100, percentage: 30, grade: 'F', passed: false }
    ]
  });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.a = await login('student', 'A001');
  tokens.b = await login('student', 'B001');
  tokens.c = await login('student', 'C001');
  tokens.hodCse = await login('hod', 'HCSE');
  tokens.hodEce = await login('hod', 'HECE');
  tokens.admin = await login('admin', 'admin');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

const sessionsOn = (data, date) => data.sessions.filter((s) => s.date === date);

describe('timetable by section and lab group', () => {
  test('Section A / A2 sees common lectures, section A classes and only the A2 practical', async () => {
    const res = await call('GET', '/api/student/timetable?days=7', { token: tokens.a });
    assert.equal(res.status, 200);
    assert.equal(res.data.published, true);
    const ids = res.data.weekly.map((s) => s.slotId).sort();
    assert.deepEqual(ids, [slotIds.lectureA, slotIds.common, slotIds.labA2].sort());
    const lab = res.data.weekly.find((s) => s.slotId === slotIds.labA2);
    assert.equal(lab.room, 'Lab2');
    assert.deepEqual(lab.faculty, ['Lab A2 Faculty']);
    const lecture = res.data.weekly.find((s) => s.slotId === slotIds.lectureA);
    assert.deepEqual(lecture.faculty, ['Prof Section A']);
    assert.equal(sessionsOn(res.data, TARGET).length, 3);
  });

  test('a pending timetable is reported as pending, not as "no classes"', async () => {
    const res = await call('GET', '/api/student/timetable', { token: tokens.c });
    assert.equal(res.status, 200);
    assert.equal(res.data.published, false);
    assert.equal(res.data.pending, true);
    assert.equal(res.data.sessions.length, 0);
  });

  test('the general timetable list only gives a student their published classes', async () => {
    const res = await call('GET', '/api/timetable?semesterId=CSE-S5', { token: tokens.a });
    assert.equal(res.status, 200);
    assert.ok(res.data.length > 0);
    assert.ok(res.data.every((s) => s.semesterId === 'CSE-S3' && s.publishedAt));
  });
});

describe('one-day timetable changes', () => {
  test('a date on the wrong weekday is refused', async () => {
    const wrong = new Date(target);
    wrong.setDate(target.getDate() + 1);
    const res = await call('POST', `/api/hod/timetable/${slotIds.lectureA}/changes`, {
      token: tokens.hodCse, json: { date: ymd(wrong), type: 'Cancelled', reason: 'Faculty on leave' }
    });
    assert.equal(res.status, 400);
  });

  test('another department HOD cannot change the class', async () => {
    const res = await call('POST', `/api/hod/timetable/${slotIds.lectureA}/changes`, {
      token: tokens.hodEce, json: { date: TARGET, type: 'Cancelled', reason: 'x'.repeat(5) }
    });
    assert.equal(res.status, 404);
  });

  test('cancellation, room change + substitute and rescheduling reach the student', async () => {
    let res = await call('POST', `/api/hod/timetable/${slotIds.lectureA}/changes`, {
      token: tokens.hodCse, json: { date: TARGET, type: 'Cancelled', reason: 'Faculty on leave' }
    });
    assert.equal(res.status, 201);
    res = await call('POST', `/api/hod/timetable/${slotIds.common}/changes`, {
      token: tokens.hodCse, json: { date: TARGET, type: 'Changed', roomno: 'R9', substituteFacultyId: 'F9', reason: 'Hall booked' }
    });
    assert.equal(res.status, 201);
    res = await call('POST', `/api/hod/timetable/${slotIds.labA2}/changes`, {
      token: tokens.hodCse,
      json: { date: TARGET, type: 'Rescheduled', newDate: ymd(nextWeek), newStartTime: '15:00', newEndTime: '17:00', reason: 'Lab maintenance' }
    });
    assert.equal(res.status, 201);

    const tt = await call('GET', `/api/student/timetable?from=${TARGET}&days=8`, { token: tokens.a });
    const day = sessionsOn(tt.data, TARGET);
    assert.equal(day.find((s) => s.slotId === slotIds.lectureA).status, 'Cancelled');
    const common = day.find((s) => s.slotId === slotIds.common);
    assert.equal(common.status, 'Changed');
    assert.equal(common.room, 'R9');
    assert.equal(common.originalRoom, 'Hall');
    assert.deepEqual(common.faculty, ['Substitute']);
    assert.equal(day.find((s) => s.slotId === slotIds.labA2).status, 'Rescheduled');
    const moved = sessionsOn(tt.data, ymd(nextWeek)).find((s) => s.status === 'Moved');
    assert.ok(moved, 'rescheduled lab appears on the new date');
    assert.equal(moved.time, '15:00 - 17:00');

    // Section B is not affected by the section A cancellation.
    const ttB = await call('GET', `/api/student/timetable?from=${TARGET}&days=1`, { token: tokens.b });
    assert.equal(ttB.data.sessions.find((s) => s.slotId === slotIds.lectureB).status, 'Scheduled');
  });

  test('changes are listed for the department and can be undone', async () => {
    const list = await call('GET', '/api/hod/timetable-changes', { token: tokens.hodCse });
    assert.equal(list.status, 200);
    assert.equal(list.data.length, 3);
    const other = await call('GET', '/api/hod/timetable-changes', { token: tokens.hodEce });
    assert.equal(other.data.length, 0);
    const cancel = list.data.find((c) => c.type === 'Cancelled');
    const denied = await call('DELETE', `/api/hod/timetable-changes/${cancel._id}`, { token: tokens.hodEce });
    assert.equal(denied.status, 404);
    const res = await call('DELETE', `/api/hod/timetable-changes/${cancel._id}`, { token: tokens.hodCse });
    assert.equal(res.status, 200);
    const tt = await call('GET', `/api/student/timetable?from=${TARGET}&days=1`, { token: tokens.a });
    assert.equal(tt.data.sessions.find((s) => s.slotId === slotIds.lectureA).status, 'Scheduled');
  });
});

describe('subjects and electives', () => {
  test('subjects show core subjects with faculty from the approved allocation only', async () => {
    const res = await call('GET', '/api/student/subjects', { token: tokens.a });
    assert.equal(res.status, 200);
    const ids = res.data.subjects.map((s) => s.subjectId).sort();
    assert.deepEqual(ids, ['CS301', 'CS302', 'CS311']);
    const ds = res.data.subjects.find((s) => s.subjectId === 'CS301');
    assert.deepEqual(ds.faculty.map((f) => f.name), ['Prof Section A']);
    const lab = res.data.subjects.find((s) => s.subjectId === 'CS311');
    assert.deepEqual(lab.faculty.map((f) => f.name), ['Lab A2 Faculty']);
    // A proposed (not approved) allocation is not shown.
    const maths = res.data.subjects.find((s) => s.subjectId === 'CS302');
    assert.equal(maths.faculty.length, 0);
    assert.equal(res.data.semester.current, true);
  });

  test('section B gets its own faculty for the same subject', async () => {
    const res = await call('GET', '/api/student/subjects', { token: tokens.b });
    const ds = res.data.subjects.find((s) => s.subjectId === 'CS301');
    assert.deepEqual(ds.faculty.map((f) => f.name), ['Prof Section B']);
  });

  test('subjects mark the timetable as pending when nothing is published', async () => {
    const res = await call('GET', '/api/student/subjects', { token: tokens.c });
    assert.equal(res.data.timetablePublished, false);
    assert.equal(res.data.subjects[0].timetablePending, true);
  });

  test('electives cannot be chosen while selection is closed', async () => {
    const res = await call('POST', '/api/student/electives', { token: tokens.a, json: { subjectId: 'CS351' } });
    assert.equal(res.status, 403);
  });

  test('only the department HOD can open the window', async () => {
    const deadline = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
    const denied = await call('PUT', '/api/hod/electives/window', { token: tokens.hodEce, json: { semesterId: 'CSE-S3', open: true, deadline } });
    assert.equal(denied.status, 404);
    const res = await call('PUT', '/api/hod/electives/window', { token: tokens.hodCse, json: { semesterId: 'CSE-S3', open: true, deadline } });
    assert.equal(res.status, 200);
    const view = await call('GET', '/api/student/electives', { token: tokens.a });
    assert.equal(view.data.open, true);
    assert.equal(view.data.groups[0].name, 'Elective I');
    assert.equal(view.data.groups[0].subjects.length, 2);
  });

  test('a pending choice is not in the subject list; switching replaces it', async () => {
    let res = await call('POST', '/api/student/electives', { token: tokens.a, json: { subjectId: 'CS351' } });
    assert.equal(res.status, 201);
    res = await call('POST', '/api/student/electives', { token: tokens.a, json: { subjectId: 'CS352' } });
    assert.equal(res.status, 201);
    const view = await call('GET', '/api/student/electives', { token: tokens.a });
    const regs = view.data.groups[0].subjects.filter((s) => s.registration);
    assert.equal(regs.length, 1);
    assert.equal(regs[0].subjectId, 'CS352');
    const subjects = await call('GET', '/api/student/subjects', { token: tokens.a });
    assert.ok(!subjects.data.subjects.some((s) => s.subjectId === 'CS352'));
    const offered = await call('POST', '/api/student/electives', { token: tokens.a, json: { subjectId: 'CS501' } });
    assert.equal(offered.status, 404);
  });

  test('approval adds the elective to the subject list and locks the group', async () => {
    const list = await call('GET', '/api/hod/electives?status=Pending', { token: tokens.hodCse });
    assert.equal(list.status, 200);
    const reg = list.data.rows.find((r) => r.rollno === 'A001');
    const otherDept = await call('PUT', `/api/hod/electives/${reg._id}/review`, { token: tokens.hodEce, json: { status: 'Approved' } });
    assert.equal(otherDept.status, 404);
    const noReason = await call('PUT', `/api/hod/electives/${reg._id}/review`, { token: tokens.hodCse, json: { status: 'Rejected' } });
    assert.equal(noReason.status, 400);
    const res = await call('PUT', `/api/hod/electives/${reg._id}/review`, { token: tokens.hodCse, json: { status: 'Approved' } });
    assert.equal(res.status, 200);
    const subjects = await call('GET', '/api/student/subjects', { token: tokens.a });
    assert.ok(subjects.data.subjects.some((s) => s.subjectId === 'CS352'));
    const again = await call('POST', '/api/student/electives', { token: tokens.a, json: { subjectId: 'CS351' } });
    assert.equal(again.status, 409);
    const requests = await call('GET', '/api/student/requests', { token: tokens.a });
    assert.ok(requests.data.some((r) => r.kind === 'elective' && r.status === 'approved'));
  });

  test('nothing can be chosen after the deadline', async () => {
    const past = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    await call('PUT', '/api/hod/electives/window', { token: tokens.hodCse, json: { semesterId: 'CSE-S3', open: true, deadline: past } });
    const res = await call('POST', '/api/student/electives', { token: tokens.b, json: { subjectId: 'CS351' } });
    assert.equal(res.status, 403);
  });
});

describe('dashboard', () => {
  test('every widget loads and links to the right record', async () => {
    const res = await call('GET', '/api/dashboard/student', { token: tokens.a });
    assert.equal(res.status, 200);
    for (const key of ['schedule', 'attendance', 'assignments', 'exams', 'fees', 'admit', 'result', 'requests', 'announcements', 'events']) {
      assert.equal(res.data[key].ok, true, `${key} widget`);
    }
    assert.equal(res.data.schedule.published, true);
    assert.ok(res.data.schedule.next, 'next class is shown');
    assert.ok(res.data.schedule.next.subjectName);
    assert.equal(res.data.fees.balance, 50000);
    assert.equal(res.data.fees.semesterId, 'CSE-S3');
    assert.equal(res.data.result.latest.semesterId, 'CSE-S2');
    assert.equal(res.data.result.latest.passed, true);
    assert.equal(res.data.student.section, 'A');
  });

  test('a student with an unpublished timetable is told so', async () => {
    const res = await call('GET', '/api/dashboard/student', { token: tokens.c });
    assert.equal(res.data.schedule.published, false);
    assert.equal(res.data.schedule.pending, true);
    assert.equal(res.data.schedule.next, null);
    assert.equal(res.data.result.latest, null);
    assert.equal(res.data.fees.configured, false);
  });
});

describe('earlier semesters after promotion', () => {
  test('results include every published semester for the owner only', async () => {
    const res = await call('GET', '/api/results/me', { token: tokens.a });
    assert.equal(res.status, 200);
    assert.equal(res.data.results.length, 1);
    const sem = res.data.results[0];
    assert.equal(sem.semesterId, 'CSE-S2');
    assert.equal(sem.subjects.length, 1);
    assert.equal(sem.subjects[0].total, 78);
    assert.ok(Array.isArray(sem.subjects[0].parts));
    assert.equal(sem.subjects[0].pass, true);
  });

  test('promotion keeps the earlier section and subjects reachable', async () => {
    const res = await call('POST', '/api/students/promote', {
      token: tokens.admin, json: { fromSemesterId: 'CSE-S3', toSemesterId: 'CSE-S4', section: 'A' }
    });
    assert.equal(res.status, 200);
    const doc = await Student.findOne({ rollno: 'A001' }).lean();
    assert.equal(doc.semesterId, 'CSE-S4');
    assert.equal(doc.semesterHistory.at(-1).semesterId, 'CSE-S3');
    assert.equal(doc.semesterHistory.at(-1).labGroup, 'A2');

    const now = await call('GET', '/api/student/subjects', { token: tokens.a });
    assert.equal(now.data.semester.semesterId, 'CSE-S4');
    assert.ok(now.data.semesters.some((s) => s.semesterId === 'CSE-S3'));
    assert.ok(now.data.semesters.some((s) => s.semesterId === 'CSE-S2'));

    const old = await call('GET', '/api/student/subjects?semesterId=CSE-S3', { token: tokens.a });
    assert.equal(old.status, 200);
    assert.equal(old.data.semester.current, false);
    assert.equal(old.data.semester.labGroup, 'A2');
    assert.ok(old.data.subjects.some((s) => s.subjectId === 'CS352'), 'approved elective stays in the old record');
    const lab = old.data.subjects.find((s) => s.subjectId === 'CS311');
    assert.deepEqual(lab.faculty.map((f) => f.name), ['Lab A2 Faculty']);
  });

  test('a semester the student was never in is refused', async () => {
    const res = await call('GET', '/api/student/subjects?semesterId=CSE-S5', { token: tokens.a });
    assert.equal(res.status, 404);
  });

  test('fees can be opened for an earlier semester, and unknown semesters fall back to current', async () => {
    const old = await call('GET', '/api/fees/me?semesterId=CSE-S3', { token: tokens.a });
    assert.equal(old.status, 200);
    assert.equal(old.data.selectedSemesterId, 'CSE-S3');
    assert.equal(old.data.summary.total, 50000);
    const other = await call('GET', '/api/fees/me?semesterId=CSE-S5', { token: tokens.a });
    assert.equal(other.data.selectedSemesterId, 'CSE-S4');
  });
});

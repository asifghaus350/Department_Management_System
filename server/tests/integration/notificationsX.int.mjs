// Third student portal audit, notifications group:
//   X2  result revisions notify only the students whose result changed
//   X5  withdrawing a timetable change tells the students
//   X7  a decided request tells the requester
//   X10 an edited timetable change is announced again
//   X11 an elective class change reaches only its registered students
//   X12 new assignment, marks published and fee set/changed reach the students
// Isolated database: dms_notifx_<pid>_<timestamp>.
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
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const Timetable = await model('Timetable');
const TeachingAllocation = await model('TeachingAllocation');
const ElectiveRegistration = await model('ElectiveRegistration');
const LeaveRequest = await model('LeaveRequest');
const Notification = await model('Notification');
const { notifyResultChanges } = await import('../../src/services/resultPublication.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_notifx_${process.pid}_${Date.now()}`;
const SEM = 'CSE-S3';
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
let server;
let base;
const tokens = {};
const slots = {};

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function nextDate(dayName) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + ((DAYS.indexOf(dayName) - date.getDay() + 7) % 7) + 14);
  return ymd(date);
}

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

const notes = async (filter) => (await Notification.find(filter).sort({ _id: 1 }).lean());
const recipientsOf = async (filter) => (await notes(filter)).map((n) => n.recipient).sort();
const published = { status: 'Approved', publishedAt: new Date() };
const DAY = 'MONDAY';

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Admin.create({ username: 'admin', name: 'Admin', password, collegeId: 'MAIN' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', collegeId: 'MAIN' });
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE' });
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, courseId: 'CSE', type: 'Theory' },
    { subjectId: 'ML', name: 'Machine Learning', semesterId: SEM, courseId: 'CSE', type: 'Elective' }
  ]);
  const student = (rollno, section) => ({
    rollno, name: rollno, password, courseId: 'CSE', semesterId: SEM, section, labGroup: '',
    session: '2025-29', enrolmentStatus: 'Active', collegeId: 'MAIN'
  });
  await Student.create([student('NX-A1', 'A'), student('NX-A2', 'A'), student('NX-B1', 'B')]);
  await ElectiveRegistration.create({ rollno: 'NX-A1', subjectId: 'ML', semesterId: SEM, status: 'Approved' });
  await Faculty.create({ facultyId: 'FN', name: 'Prof N', password, departmentId: 'CSE', collegeId: 'MAIN' });
  await TeachingAllocation.create({
    facultyId: 'FN', subjectId: 'DBMS', semesterId: SEM, courseId: 'CSE', batch: '2025-29', section: 'A', status: 'Approved'
  });
  const [lecture, elective] = await Timetable.create([
    { semesterId: SEM, courseId: 'CSE', day: DAY, time: '09:00 - 10:00', subjectId: 'DBMS', section: 'A', roomno: 'R1', ...published },
    { semesterId: SEM, courseId: 'CSE', day: DAY, time: '11:00 - 12:00', subjectId: 'ML', roomno: 'R2', ...published }
  ]);
  slots.lecture = String(lecture._id);
  slots.elective = String(elective._id);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.fn = await login('faculty', 'FN');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X5 / X10 / X11 timetable change notifications', () => {
  const date = nextDate(DAY);

  test('X10: an edited change is announced again with its new text; X5: withdrawing it tells the students', async () => {
    const first = await call('POST', `/api/admin/timetable/${slots.lecture}/changes`, {
      token: tokens.admin, json: { date, type: 'Cancelled', reason: 'Faculty on leave' }
    });
    assert.equal(first.status, 201, first.text);
    const changeId = String(first.data._id);
    const byChange = { recordId: changeId, category: 'class-reschedule' };
    assert.deepEqual(await recipientsOf({ ...byChange, title: /^Timetable change/ }), ['NX-A1', 'NX-A2'], 'section A only');

    // Same save again: nothing new.
    await call('POST', `/api/admin/timetable/${slots.lecture}/changes`, {
      token: tokens.admin, json: { date, type: 'Cancelled', reason: 'Faculty on leave' }
    });
    assert.equal((await notes({ ...byChange, title: /^Timetable change/ })).length, 2);

    // Edited reason: the new text reaches the same students.
    const edited = await call('POST', `/api/admin/timetable/${slots.lecture}/changes`, {
      token: tokens.admin, json: { date, type: 'Cancelled', reason: 'Department seminar instead' }
    });
    assert.equal(edited.status, 201, edited.text);
    assert.equal(String(edited.data._id), changeId);
    const latest = await notes({ ...byChange, title: /^Timetable change/, message: /Department seminar/ });
    assert.deepEqual(latest.map((n) => n.recipient).sort(), ['NX-A1', 'NX-A2']);

    const removed = await call('DELETE', `/api/admin/timetable-changes/${changeId}`, { token: tokens.admin });
    assert.equal(removed.status, 200, removed.text);
    const restored = await notes({ ...byChange, title: 'Class restored: Database Systems' });
    assert.deepEqual(restored.map((n) => n.recipient).sort(), ['NX-A1', 'NX-A2']);
    assert.match(restored[0].message, /has been withdrawn/);
    assert.equal(restored[0].link, '/student/timetable');
  });

  test('X11: an elective class change reaches only students registered for it', async () => {
    const res = await call('POST', `/api/admin/timetable/${slots.elective}/changes`, {
      token: tokens.admin, json: { date, type: 'Cancelled', reason: 'Guest lecture' }
    });
    assert.equal(res.status, 201, res.text);
    assert.deepEqual(await recipientsOf({ recordId: String(res.data._id), category: 'class-reschedule' }), ['NX-A1']);
  });
});

describe('X7 decided requests tell the requester', () => {
  test('a reviewed leave request notifies the student with a link to the request', async () => {
    const leave = await LeaveRequest.create({
      applicantId: 'NX-A2', applicantName: 'NX-A2', role: 'student', departmentId: 'CSE', collegeId: 'MAIN',
      type: 'Leave', fromDate: new Date('2027-01-10'), toDate: new Date('2027-01-11'), reason: 'Family function'
    });
    const res = await call('PUT', `/api/leave-requests/${leave._id}/review`, {
      token: tokens.admin, json: { status: 'Approved', remark: 'Ok' }
    });
    assert.equal(res.status, 200, res.text);
    const [note] = await notes({ recipient: 'NX-A2', recordId: String(leave._id) });
    assert.ok(note, 'student told');
    assert.equal(note.title, 'Leave request approved');
    assert.equal(note.category, 'request');
    assert.equal(note.audience, 'student');
    assert.equal(note.link, `/student/requests?ref=LV-${leave._id}`);
  });
});

describe('X12 coursework and fee notifications', () => {
  test('a new assignment and its published marks reach the recipients once', async () => {
    const created = await call('POST', '/api/assignments', {
      token: tokens.fn,
      json: { subjectId: 'DBMS', section: 'A', assignmentName: 'ER diagrams', dueDate: new Date(Date.now() + 7 * 864e5).toISOString() }
    });
    assert.equal(created.status, 201, created.text);
    const id = String(created.data._id);
    assert.deepEqual(await recipientsOf({ recordId: id, title: 'New assignment: ER diagrams' }), ['NX-A1', 'NX-A2']);

    for (let i = 0; i < 2; i += 1) {
      const res = await call('PUT', `/api/assignments/master/${id}/publish`, { token: tokens.fn, json: { published: true } });
      assert.equal(res.status, 200, res.text);
    }
    assert.deepEqual(await recipientsOf({ recordId: id, title: 'Marks published: ER diagrams' }), ['NX-A1', 'NX-A2'], 'once each');
  });

  test('a fee is announced when set and when its amount changes, not on a repeat save', async () => {
    const fee = (amount) => ({ semesterId: SEM, courseId: 'CSE', dueDate: '2027-08-31', heads: [{ name: 'Tuition', category: 'Tuition', amount }] });
    const created = await call('POST', '/api/fees/structures', { token: tokens.admin, json: fee(1000) });
    assert.equal(created.status, 201, created.text);
    const id = String(created.data._id);
    assert.deepEqual(await recipientsOf({ recordId: id, title: 'Fee published' }), ['NX-A1', 'NX-A2', 'NX-B1']);

    assert.equal((await call('PUT', `/api/fees/structures/${id}`, { token: tokens.admin, json: fee(1000) })).status, 200);
    assert.equal((await notes({ recordId: id, title: 'Fee updated' })).length, 0, 'no change, no notice');

    assert.equal((await call('PUT', `/api/fees/structures/${id}`, { token: tokens.admin, json: fee(1200) })).status, 200);
    const updated = await notes({ recordId: id, title: 'Fee updated' });
    assert.equal(updated.length, 3);
    assert.match(updated[0].message, /1,200/);
    assert.equal(updated[0].category, 'fee-verification');
  });
});

describe('X2 result revisions', () => {
  const row = (rollno, subjectId, total, extra = {}) => ({ rollno, subjectId, total, status: 'Published', ...extra });
  const pub = (version, rows, extra = {}) => ({ semesterId: 'RES-S1', scope: 'final', published: true, version, rows, ...extra });

  test('first publication tells every student; a revision tells only the changed ones', async () => {
    const v1 = pub(1, [row('R1', 'A', 50), row('R2', 'A', 60), row('R3', 'A', 0, { status: 'Withheld' })]);
    assert.deepEqual((await notifyResultChanges(null, v1)).sort(), ['R1', 'R2'], 'a withheld-only student sees nothing yet');
    assert.equal((await notes({ recipient: 'R1', title: 'Result published' })).length, 1);

    const v2 = pub(2, [row('R1', 'A', 50), row('R2', 'A', 65), row('R3', 'A', 0, { status: 'Withheld' })]);
    assert.deepEqual(await notifyResultChanges(v1, v2), ['R2']);
    const [revised] = await notes({ recipient: 'R2', title: 'Result revised' });
    assert.ok(revised);
    assert.equal(revised.link, '/student/results?semesterId=RES-S1');
    assert.equal(revised.category, 'result');

    // The withheld result is released: first time this student sees it.
    const v3 = pub(3, [row('R1', 'A', 50), row('R2', 'A', 65), row('R3', 'A', 40)]);
    assert.deepEqual(await notifyResultChanges(v2, v3), ['R3']);
    assert.ok(await Notification.exists({ recipient: 'R3', title: 'Result published' }));
  });

  test('rows only carried forward, or the same version again, send nothing', async () => {
    const v1 = pub(1, [row('C1', 'A', 50)]);
    const v2 = pub(2, [row('C1', 'A', 50, { carriedFromVersion: 1 }), row('C2', 'A', 70)]);
    assert.deepEqual(await notifyResultChanges(v1, v2), ['C2']);
    assert.deepEqual(await notifyResultChanges(v2, { ...v2 }), []);
  });

  test('an internal result says so', async () => {
    const internal = { semesterId: 'RES-S2', scope: 'internal', published: true, version: 1, rows: [{ rollno: 'I1', subjectId: 'A', internal: 18 }] };
    assert.deepEqual(await notifyResultChanges(null, internal), ['I1']);
    assert.ok(await Notification.exists({ recipient: 'I1', title: 'Internal result published' }));
  });
});

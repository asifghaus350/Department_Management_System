// Student portal cross-college regressions C1–C7 (Student_Portal_Issue_List.md).
// Notices, events, library, hostel, transport, placements and academic
// sessions had no collegeId, so every college saw (and could act on) every
// other college's records. Each model now carries collegeId; records written
// before the field existed have none and count as MAIN.
// Isolated database: dms_stucol_<pid>_<timestamp>.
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
const Course = await model('Course');
const Semester = await model('Semester');
const Announcement = await model('Announcement');
const Event = await model('Event');
const Book = await model('Book');
const BookIssue = await model('BookIssue');
const HostelRoom = await model('HostelRoom');
const Bus = await model('Bus');
const TransportPass = await model('TransportPass');
const PlacementDrive = await model('PlacementDrive');
const AcademicSession = await model('AcademicSession');
const Setting = await model('Setting');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stucol_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};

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

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${res.text}`);
  return res.data.token;
}

// Insert a record exactly as it existed before collegeId: the field is absent.
async function legacy(Model, doc) {
  const { insertedId } = await Model.collection.insertOne({ ...doc, createdAt: new Date(), updatedAt: new Date() });
  return String(insertedId);
}

const inDays = (days) => new Date(Date.now() + days * 86400000);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([TransportPass.init(), Bus.init(), HostelRoom.init(), PlacementDrive.init(), AcademicSession.init()]);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', services: { library: true, placements: true, projects: true, certificates: true, hostel: true, transport: true } });
  await Course.create([
    { courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'CSEB-S3', name: 'B S3', courseId: 'CSEB' }
  ]);
  await Admin.create([
    { username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'S1', name: 'Student', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'SB', name: 'Student B', password, courseId: 'CSEB', schoolId: 'ENGB', semesterId: 'CSEB-S3', section: 'A', collegeId: 'COL-B', enrolmentStatus: 'Active' }
  ]);

  ids.noticeMain = String((await Announcement.create({ title: 'N-MAIN', content: 'main', collegeId: 'MAIN' }))._id);
  ids.noticeLegacy = await legacy(Announcement, { title: 'N-LEGACY', content: 'old', audienceScope: 'all', published: true });
  ids.noticeB = String((await Announcement.create({ title: 'N-B', content: 'b', collegeId: 'COL-B' }))._id);

  ids.eventMain = String((await Event.create({ title: 'E-MAIN', date: inDays(5), collegeId: 'MAIN' }))._id);
  await legacy(Event, { title: 'E-LEGACY', date: inDays(6), audience: 'all', departmentId: '' });
  ids.eventB = String((await Event.create({ title: 'E-B', date: inDays(7), collegeId: 'COL-B' }))._id);

  ids.bookMain = String((await Book.create({ title: 'BK-MAIN', copies: 2, available: 2, collegeId: 'MAIN' }))._id);
  ids.bookLegacy = await legacy(Book, { title: 'BK-LEGACY', copies: 1, available: 1 });
  ids.bookB = String((await Book.create({ title: 'BK-B', copies: 2, available: 2, collegeId: 'COL-B' }))._id);

  await HostelRoom.create([
    { roomNo: 'R-MAIN', capacity: 2, collegeId: 'MAIN' },
    { roomNo: 'R-B', capacity: 2, collegeId: 'COL-B' }
  ]);
  await Bus.create([
    { busNo: 'BUS-M', routeName: 'Main loop', fee: 4000, status: 'Active', collegeId: 'MAIN' },
    { busNo: 'BUS-B', routeName: 'B loop', fee: 3000, status: 'Active', collegeId: 'COL-B' }
  ]);
  const drive = (driveId, collegeId) => ({ driveId, company: `Co ${driveId}`, role: 'Engineer', applicationDeadline: inDays(10), status: 'Published', collegeId });
  ids.driveMain = String((await PlacementDrive.create(drive('D-MAIN', 'MAIN')))._id);
  await PlacementDrive.create(drive('D-B', 'COL-B'));
  ids.sessionMain = String((await AcademicSession.create({ sessionId: 'AS-MAIN', label: '2026-27 Main', isCurrent: true, collegeId: 'MAIN' }))._id);
  ids.sessionB = String((await AcademicSession.create({ sessionId: 'AS-B', label: '2026-27 B', collegeId: 'COL-B' }))._id);

  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.adminB = await login('admin', 'ADMB');
  tokens.student = await login('student', 'S1');
  tokens.studentB = await login('student', 'SB');
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const titles = (rows) => rows.map((r) => r.title).sort();

describe('C1 notices', () => {
  test('students read only their own college notices; legacy notices are MAIN', async () => {
    assert.deepEqual(titles((await call('GET', '/api/announcements', { token: tokens.student })).data), ['N-LEGACY', 'N-MAIN']);
    assert.deepEqual(titles((await call('GET', '/api/announcements', { token: tokens.studentB })).data), ['N-B']);
    assert.equal((await call('GET', `/api/announcements/${ids.noticeB}`, { token: tokens.student })).status, 404);
    assert.equal((await call('GET', `/api/announcements/${ids.noticeMain}`, { token: tokens.studentB })).status, 404);
    const dash = await call('GET', '/api/dashboard/student', { token: tokens.studentB });
    assert.equal(dash.status, 200, dash.text);
    assert.deepEqual(titles(dash.data.announcements.items), ['N-B']);
  });

  test('admins manage only their own college notices', async () => {
    assert.deepEqual(titles((await call('GET', '/api/announcements/all', { token: tokens.adminB })).data), ['N-B']);
    assert.equal((await call('PUT', `/api/announcements/${ids.noticeMain}`, { token: tokens.adminB, json: { content: 'hijack' } })).status, 404);
    assert.equal((await call('DELETE', `/api/announcements/${ids.noticeLegacy}`, { token: tokens.adminB })).status, 404);
    assert.equal((await Announcement.findById(ids.noticeMain).lean()).content, 'main');
    // MAIN still owns records saved before the field existed.
    const legacyEdit = await call('PUT', `/api/announcements/${ids.noticeLegacy}`, { token: tokens.admin, json: { content: 'old, edited' } });
    assert.equal(legacyEdit.status, 200, legacyEdit.text);
    const created = await call('POST', '/api/announcements', { token: tokens.adminB, json: { title: 'N-B2', content: 'new', collegeId: 'MAIN' } });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.collegeId, 'COL-B', 'college comes from the login, not the body');
    assert.ok(!titles((await call('GET', '/api/announcements', { token: tokens.student })).data).includes('N-B2'));
  });
});

describe('C2 events', () => {
  test('lists and dashboard show only own college events', async () => {
    assert.deepEqual(titles((await call('GET', '/api/events', { token: tokens.student })).data), ['E-LEGACY', 'E-MAIN']);
    assert.deepEqual(titles((await call('GET', '/api/events', { token: tokens.studentB })).data), ['E-B']);
    const dash = await call('GET', '/api/dashboard/student', { token: tokens.student });
    assert.deepEqual(titles(dash.data.events.items), ['E-LEGACY', 'E-MAIN']);
  });

  test('another college cannot edit or delete; new events take the admin\'s college', async () => {
    assert.equal((await call('PUT', `/api/events/${ids.eventMain}`, { token: tokens.adminB, json: { title: 'X' } })).status, 404);
    assert.equal((await call('DELETE', `/api/events/${ids.eventMain}`, { token: tokens.adminB })).status, 404);
    assert.equal((await call('PUT', `/api/events/not-an-id`, { token: tokens.admin, json: { title: 'X' } })).status, 404);
    assert.ok(await Event.exists({ title: 'E-MAIN' }));
    const created = await call('POST', '/api/events', { token: tokens.adminB, json: { title: 'E-B2', date: inDays(9).toISOString() } });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.collegeId, 'COL-B');
    const moved = await call('PUT', `/api/events/${created.data._id}`, { token: tokens.adminB, json: { collegeId: 'MAIN' } });
    assert.equal(moved.data.collegeId, 'COL-B', 'an edit cannot move an event to another college');
  });
});

describe('C3 library', () => {
  test('books and stats are per college', async () => {
    assert.deepEqual(titles((await call('GET', '/api/library/books', { token: tokens.student })).data), ['BK-LEGACY', 'BK-MAIN']);
    assert.deepEqual(titles((await call('GET', '/api/library/books', { token: tokens.studentB })).data), ['BK-B']);
    assert.equal((await call('GET', '/api/library/stats', { token: tokens.adminB })).data.titles, 1);
    assert.equal((await call('PUT', `/api/library/books/${ids.bookMain}`, { token: tokens.adminB, json: { copies: 0 } })).status, 404);
    assert.equal((await call('PUT', `/api/library/books/${ids.bookLegacy}`, { token: tokens.admin, json: { author: 'Kept' } })).status, 200);
  });

  test('issue and return stay inside one college', async () => {
    const issue = (token, bookId, memberId) => call('POST', '/api/library/issue', { token, json: { bookId, memberId, memberRole: 'student' } });
    assert.equal((await issue(tokens.adminB, ids.bookMain, 'SB')).status, 404, 'other college book');
    assert.equal((await issue(tokens.adminB, ids.bookB, 'S1')).status, 404, 'other college member');
    const ok = await issue(tokens.adminB, ids.bookB, 'SB');
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.data.collegeId, 'COL-B');
    const mainIssues = await call('GET', '/api/library/issues', { token: tokens.admin });
    assert.ok(!mainIssues.data.rows.some((r) => r.title === 'BK-B'));
    assert.equal((await call('POST', `/api/library/return/${ok.data._id}`, { token: tokens.admin })).status, 404);
    assert.equal((await BookIssue.findById(ok.data._id).lean()).status, 'Issued');
    assert.equal((await call('POST', `/api/library/return/${ok.data._id}`, { token: tokens.adminB })).status, 200);
  });
});

describe('C4 hostel', () => {
  test('rooms, allocation and complaints are per college', async () => {
    assert.deepEqual((await call('GET', '/api/hostel/rooms', { token: tokens.student })).data.map((r) => r.roomNo), ['R-MAIN']);
    assert.deepEqual((await call('GET', '/api/hostel/rooms', { token: tokens.studentB })).data.map((r) => r.roomNo), ['R-B']);
    const allocate = (token, roomNo, rollno) => call('POST', '/api/hostel/allocate', { token, json: { roomNo, rollno } });
    assert.equal((await allocate(tokens.adminB, 'R-MAIN', 'SB')).status, 404, 'other college room');
    assert.equal((await allocate(tokens.adminB, 'R-B', 'S1')).status, 404, 'other college student');
    const ok = await allocate(tokens.adminB, 'R-B', 'SB');
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.data.collegeId, 'COL-B');
    assert.equal((await call('POST', `/api/hostel/deallocate/${ok.data._id}`, { token: tokens.admin })).status, 404);
    assert.ok(!(await call('GET', '/api/hostel/allocations', { token: tokens.admin })).data.some((a) => a.rollno === 'SB'));

    const complaint = await call('POST', '/api/hostel/complaints', { token: tokens.studentB, json: { roomNo: 'R-B', description: 'Fan broken' } });
    assert.equal(complaint.status, 201, complaint.text);
    assert.equal(complaint.data.collegeId, 'COL-B');
    assert.ok(!(await call('GET', '/api/hostel/complaints', { token: tokens.admin })).data.some((c) => c.rollno === 'SB'));
    assert.equal((await call('PUT', `/api/hostel/complaints/${complaint.data._id}`, { token: tokens.admin, json: { status: 'Resolved' } })).status, 404);
    assert.equal((await call('PUT', `/api/hostel/complaints/${complaint.data._id}`, { token: tokens.adminB, json: { status: 'Resolved' } })).status, 200);
    assert.equal((await call('GET', '/api/hostel/stats', { token: tokens.admin })).data.active, 0);
  });
});

describe('C5 transport', () => {
  test('a member can only book a bus of their own college; office acts only on its own passes', async () => {
    assert.deepEqual((await call('GET', '/api/transport/buses', { token: tokens.student })).data.map((b) => b.busNo), ['BUS-M']);
    const end = inDays(60).toISOString();
    const foreign = await call('POST', '/api/transport/passes', { token: tokens.student, json: { busNo: 'BUS-B', endDate: end } });
    assert.equal(foreign.status, 404, foreign.text);
    const pass = await call('POST', '/api/transport/passes', { token: tokens.studentB, json: { busNo: 'BUS-B', endDate: end } });
    assert.equal(pass.status, 201, pass.text);
    assert.equal(pass.data.collegeId, 'COL-B');
    assert.ok(!(await call('GET', '/api/transport/passes', { token: tokens.admin })).data.some((p) => p.memberId === 'SB'));
    assert.equal((await call('PUT', `/api/transport/passes/${pass.data._id}`, { token: tokens.admin, json: { status: 'Active' } })).status, 404);
    assert.equal((await TransportPass.findById(pass.data._id).lean()).status, 'Pending');
    assert.equal((await call('GET', '/api/transport/stats', { token: tokens.admin })).data.pending, 0);
    assert.equal((await call('GET', '/api/transport/stats', { token: tokens.adminB })).data.pending, 1);
    const approve = await call('PUT', `/api/transport/passes/${pass.data._id}`, { token: tokens.adminB, json: { status: 'Active' } });
    assert.equal(approve.status, 200, approve.text);
  });
});

describe('C6 placements', () => {
  test('students see and apply only to their own college drives', async () => {
    const mine = await call('GET', '/api/student/placements', { token: tokens.student });
    assert.equal(mine.status, 200, mine.text);
    assert.deepEqual(mine.data.rows.map((d) => d.driveId), ['D-MAIN']);
    assert.equal((await call('POST', '/api/student/placements/D-B/apply', { token: tokens.student })).status, 404);
    const applied = await call('POST', '/api/student/placements/D-B/apply', { token: tokens.studentB });
    assert.equal(applied.status, 201, applied.text);
    assert.equal(applied.data.collegeId, 'COL-B');
    const mainApps = await call('GET', '/api/admin/placements/applications', { token: tokens.admin });
    assert.ok(!mainApps.data.some((a) => a.rollno === 'SB'));
    const decide = await call('PUT', `/api/admin/placements/applications/${applied.data._id}/status`, { token: tokens.admin, json: { status: 'Selected' } });
    assert.equal(decide.status, 404, decide.text);
  });

  test('admins list and edit only their own drives; drive ids cannot be taken over', async () => {
    assert.deepEqual((await call('GET', '/api/admin/placements', { token: tokens.adminB })).data.map((d) => d.driveId), ['D-B']);
    const body = { company: 'Hijack', role: 'X', applicationDeadline: inDays(5).toISOString(), status: 'Published' };
    const takeover = await call('POST', '/api/admin/placements', { token: tokens.adminB, json: { ...body, driveId: 'D-MAIN' } });
    assert.equal(takeover.status, 409, takeover.text);
    const edit = await call('PUT', `/api/admin/placements/${ids.driveMain}`, { token: tokens.adminB, json: { ...body, driveId: 'D-MAIN' } });
    assert.equal(edit.status, 404, edit.text);
    assert.equal((await PlacementDrive.findById(ids.driveMain).lean()).company, 'Co D-MAIN');
    const created = await call('POST', '/api/admin/placements', { token: tokens.adminB, json: { ...body, company: 'B Co', driveId: 'D-B2' } });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.collegeId, 'COL-B');
  });
});

describe('C7 academic sessions', () => {
  test('sessions and counts are per college', async () => {
    const main = await call('GET', '/api/academic-sessions', { token: tokens.student });
    assert.equal(main.status, 200, main.text);
    assert.deepEqual(main.data.rows.map((r) => r.sessionId), ['AS-MAIN']);
    assert.equal(main.data.meta.students, 1, 'only MAIN students counted');
    const b = await call('GET', '/api/academic-sessions', { token: tokens.studentB });
    assert.deepEqual(b.data.rows.map((r) => r.sessionId), ['AS-B']);
    assert.equal(b.data.meta.students, 1);
  });

  test('marking a session current or editing it stays inside the college', async () => {
    assert.equal((await call('PUT', `/api/academic-sessions/${ids.sessionMain}`, { token: tokens.adminB, json: { label: 'X' } })).status, 404);
    assert.equal((await call('DELETE', `/api/academic-sessions/${ids.sessionMain}`, { token: tokens.adminB })).status, 404);
    const current = await call('PUT', `/api/academic-sessions/${ids.sessionB}`, { token: tokens.adminB, json: { isCurrent: true } });
    assert.equal(current.status, 200, current.text);
    assert.equal((await AcademicSession.findById(ids.sessionMain).lean()).isCurrent, true, 'MAIN current session untouched');
    const created = await call('POST', '/api/academic-sessions', { token: tokens.adminB, json: { sessionId: 'AS-B2', label: 'Next', isCurrent: true } });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.collegeId, 'COL-B');
    assert.equal((await AcademicSession.findById(ids.sessionMain).lean()).isCurrent, true);
    assert.equal((await AcademicSession.findById(ids.sessionB).lean()).isCurrent, false);
  });
});

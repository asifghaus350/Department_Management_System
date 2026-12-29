// Student portal Low issues from the second audit (Student_Portal_Issue_List.md,
// section "Second audit"). Client-only items (deep links, bell, login return,
// Events order, page error states) are covered by the client build and the
// client test runner, not here.
//  LB1  Library search with ( or * answered 500 (invalid regex).
//  LB2  A non-text profile field answered 500 (database cast error).
//  LB3  A DOB correction of 2005-02-30 was stored as 2005-03-02.
//  LB4  Offline payment claims had no limit and accepted impossible dates.
//  LB5  Any student could raise a hostel complaint for any typed room.
//  LB6  A Pending bus pass past its end date blocked new applications forever.
//  LB7  Identical admit-card corrections could be raised again and again.
//  LB8  A rejected revaluation never told the student.
//  LB9  Refused uploads were left on disk.
//  LB10 Fee and elective notifications had no link to open.
// Isolated database: dms_stulow_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { uploadDir } = await import('../../src/config/upload.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const ExamCell = await model('ExamCell');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const Book = await model('Book');
const FeeStructure = await model('FeeStructure');
const FeePayment = await model('FeePayment');
const HostelRoom = await model('HostelRoom');
const HostelAllocation = await model('HostelAllocation');
const HostelComplaint = await model('HostelComplaint');
const Bus = await model('Bus');
const TransportPass = await model('TransportPass');
const ExamSession = await model('ExamSession');
const RevaluationRequest = await model('RevaluationRequest');
const ElectiveRegistration = await model('ElectiveRegistration');
const Notification = await model('Notification');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stulow_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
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

const inDays = (days) => new Date(Date.now() + days * 86400000);
const ymd = (d) => d.toISOString().slice(0, 10);
const uploads = () => new Set(fs.existsSync(uploadDir) ? fs.readdirSync(uploadDir) : []);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', services: { library: true, certificates: true, hostel: true, transport: true } });
  await Course.create({ courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' });
  await Semester.create({ semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' });
  await Subject.create({ subjectId: 'DBMS', name: 'DBMS', courseId: 'CSE', semesterId: 'CSE-S3' });
  await Admin.create({ username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' });
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Cell', password, collegeId: 'MAIN' });
  const stu = (rollno, extra = {}) => ({ rollno, name: `Student ${rollno}`, password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active', ...extra });
  await Student.create([stu('S1'), stu('S2'), stu('NOFEE', { semesterId: 'CSE-S5' })]);
  await FeeStructure.create({ courseId: 'CSE', semesterId: 'CSE-S3', heads: [{ name: 'Tuition', amount: 10000 }], dueDate: inDays(30) });
  await Book.create({ title: 'Intro (2nd edition)', author: 'A. Writer', isbn: 'ISBN-1', copies: 1, collegeId: 'MAIN' }).catch(() => {});
  await HostelRoom.create({ roomNo: 'H-101', block: 'A', capacity: 2, collegeId: 'MAIN' });
  await HostelAllocation.create({ rollno: 'S1', roomNo: 'H-101', hostelName: 'Boys', status: 'Active', collegeId: 'MAIN' });
  await Bus.create({ busNo: 'B1', routeName: 'City', fee: 500, status: 'Active', collegeId: 'MAIN' });
  await ExamSession.create({ sessionId: 'EX-S3', name: 'S3 End term', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE', status: 'Published' });

  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.s1 = await login('student', 'S1');
  tokens.s2 = await login('student', 'S2');
  tokens.nofee = await login('student', 'NOFEE');
  tokens.admin = await login('admin', 'ADM');
  tokens.ec = await login('examCell', 'EC1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('LB1 library search', () => {
  test('regex characters are searched literally, never 500', async () => {
    for (const q of ['(', '*', '[', 'a+?', '\\']) {
      const res = await call('GET', `/api/library/books?search=${encodeURIComponent(q)}`, { token: tokens.s1 });
      assert.equal(res.status, 200, `search ${q}: ${res.text}`);
    }
    const hit = await call('GET', `/api/library/books?search=${encodeURIComponent('(2nd')}`, { token: tokens.s1 });
    assert.deepEqual(hit.data.map((b) => b.title), ['Intro (2nd edition)']);
  });
});

describe('LB2 profile update', () => {
  test('a non-text field is a 400, and a text field still saves', async () => {
    const bad = await call('PUT', '/api/profile', { token: tokens.s1, json: { address: { a: 1 } } });
    assert.equal(bad.status, 400, bad.text);
    const list = await call('PUT', '/api/profile', { token: tokens.s1, json: { address: ['x'] } });
    assert.equal(list.status, 400, list.text);
    const ok = await call('PUT', '/api/profile', { token: tokens.s1, json: { address: '12 Main Road' } });
    assert.equal(ok.status, 200, ok.text);
  });
});

describe('LB3 DOB correction', () => {
  const raise = (value) => {
    const form = new FormData();
    form.set('field', 'dob');
    form.set('value', value);
    form.set('reason', 'As per birth certificate');
    form.append('documents', new Blob(['%PDF-1.4 proof'], { type: 'application/pdf' }), 'proof.pdf');
    return call('POST', '/api/profile-requests', { token: tokens.s2, form });
  };
  test('an impossible date is refused instead of rolling over', async () => {
    const bad = await raise('2005-02-30');
    assert.equal(bad.status, 400, bad.text);
    const ok = await raise('2004-02-29');
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.data.requestedValue, '2004-02-29');
  });
});

describe('LB4 offline payment claim', () => {
  const claim = (token, extra) => call('POST', '/api/fees/offline-claims', {
    token, json: { amount: 1000, mode: 'UPI', reference: `UTR-${Math.random().toString(36).slice(2, 10)}`, paidOn: ymd(inDays(-1)), ...extra }
  });
  test('no fee due, more than the balance, or an impossible date is refused', async () => {
    assert.equal((await claim(tokens.nofee)).status, 400, 'no fee structure');
    const tooMuch = await claim(tokens.s1, { amount: 99999999999 });
    assert.equal(tooMuch.status, 400, tooMuch.text);
    assert.match(tooMuch.data.message, /balance/);
    assert.equal((await claim(tokens.s1, { paidOn: '2026-02-30' })).status, 400);
    assert.equal(await FeePayment.countDocuments({ rollno: { $in: ['S1', 'NOFEE'] } }), 0, 'nothing stored');
  });
  test('a claim within the balance is accepted', async () => {
    const ok = await claim(tokens.s1, { amount: 4000 });
    assert.equal(ok.status, 201, ok.text);
  });
});

describe('LB5 hostel complaint', () => {
  test('a student without a room is refused; a resident gets the allotted room', async () => {
    const none = await call('POST', '/api/hostel/complaints', { token: tokens.s2, json: { type: 'Plumbing', description: 'Tap leaking' } });
    assert.equal(none.status, 403, none.text);
    assert.equal(none.data.code, 'NO_HOSTEL_ROOM');
    const ok = await call('POST', '/api/hostel/complaints', { token: tokens.s1, json: { roomNo: 'Z-999', type: 'Plumbing', description: 'Tap leaking' } });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.data.roomNo, 'H-101', 'typed room number is ignored');
    assert.equal(await HostelComplaint.countDocuments({ rollno: 'S2' }), 0);
  });
});

describe('LB6 stale pending bus pass', () => {
  test('an undecided pass past its end date expires and no longer blocks', async () => {
    await TransportPass.create({ collegeId: 'MAIN', memberId: 'S2', memberName: 'Student S2', memberRole: 'student', busNo: 'B1', routeName: 'City', startDate: inDays(-60), endDate: inDays(-1), status: 'Pending' });
    const res = await call('POST', '/api/transport/passes', { token: tokens.s2, json: { busNo: 'B1', endDate: ymd(inDays(90)) } });
    assert.equal(res.status, 201, res.text);
    const old = await TransportPass.findOne({ memberId: 'S2', endDate: { $lt: new Date() } }).lean();
    assert.equal(old.status, 'Expired');
    // A current pending request still blocks a second one.
    const again = await call('POST', '/api/transport/passes', { token: tokens.s2, json: { busNo: 'B1', endDate: ymd(inDays(90)) } });
    assert.equal(again.status, 409);
    assert.equal(again.data.code, 'DUPLICATE_PASS');
  });
});

describe('LB7 and LB9 admit-card corrections', () => {
  const raise = (fields, file) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    if (file) form.append('document', new Blob(['%PDF-1.4 proof'], { type: 'application/pdf' }), 'proof.pdf');
    return call('POST', '/api/student/exams/admit-correction', { token: tokens.s1, form });
  };
  const valid = { sessionId: 'EX-S3', field: 'Name', currentValue: 'Student S1', requestedValue: 'Student One', reason: 'Spelling is wrong' };

  test('a refused request does not leave its uploaded file on disk', async () => {
    const before = uploads();
    const bad = await raise({ ...valid, field: 'Haircut' }, true);
    assert.equal(bad.status, 400, bad.text);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual([...uploads()].filter((f) => !before.has(f)), [], 'no new file left behind');
  });

  test('a second identical pending correction is a 409; a successful one keeps its file', async () => {
    const before = uploads();
    const first = await raise(valid, true);
    assert.equal(first.status, 201, first.text);
    const added = [...uploads()].filter((f) => !before.has(f));
    assert.equal(added.length, 1, 'accepted upload is kept');
    const second = await raise(valid);
    assert.equal(second.status, 409, second.text);
    assert.equal(second.data.code, 'DUPLICATE_CORRECTION');
    const otherField = await raise({ ...valid, field: 'Photo', requestedValue: 'new photo' });
    assert.notEqual(otherField.status, 409, 'a different field is a separate request');
    fs.unlinkSync(`${uploadDir}/${added[0]}`);
  });
});

describe('LB8 revaluation rejection', () => {
  test('the student is notified when a revaluation is rejected', async () => {
    const req = await RevaluationRequest.create({ rollno: 'S1', subjectId: 'DBMS', sessionId: 'EX-S3', reason: 'Recount please', status: 'Pending' });
    const res = await call('PUT', `/api/student/results/revaluation-requests/${req._id}/review`, {
      token: tokens.ec, json: { status: 'Rejected', remark: 'Totals verified' }
    });
    assert.equal(res.status, 200, res.text);
    const note = await Notification.findOne({ recipient: 'S1', title: 'Revaluation request not accepted' }).lean();
    assert.ok(note, 'rejection notification sent');
    assert.match(note.message, /Totals verified/);
    assert.equal(note.link, '/student/results');
  });
});

describe('LB10 notification links', () => {
  test('fee reminders and elective decisions link to the page that shows them', async () => {
    const remind = await call('POST', '/api/fees/remind', { token: tokens.admin, json: {} });
    assert.equal(remind.status, 200, remind.text);
    const reminder = await Notification.findOne({ recipient: 'S1', title: 'Fee payment reminder' }).lean();
    assert.equal(reminder?.link, '/student/fees');

    const reg = await ElectiveRegistration.create({ rollno: 'S1', semesterId: 'CSE-S3', subjectId: 'DBMS', electiveGroup: 'G1', status: 'Pending' });
    const decided = await call('PUT', `/api/admin/electives/${reg._id}/review`, { token: tokens.admin, json: { status: 'Approved' } });
    assert.equal(decided.status, 200, decided.text);
    const note = await Notification.findOne({ recipient: 'S1', title: 'Elective approved' }).lean();
    assert.equal(note?.link, '/student/subjects#electives');
  });
});

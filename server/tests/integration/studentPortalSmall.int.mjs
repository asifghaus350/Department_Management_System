// Student portal small issues L2–L7 and N1–N2 (Student_Portal_Issue_List.md).
// L1 and L8 are client-only (link parameters, nav icon, unused import) and
// are checked by the client build, not here.
//  L2  Submitting an assignment whose master record is missing returned 500
//      after the submission was saved, and deleted the uploaded file.
//  L3  My Requests sent short references (LV-ABC123, PCR-…) that the thread
//      API could not resolve, so replies to those requests failed.
//  L4  Admit-card corrections accepted any active session.
//  L5  Students could not withdraw leave, profile or certificate requests.
//  L6  Invalid hostel complaint input returned a raw database message.
//  L7  Withdraw/resubmit on someone else's correction answered 403 (reveals
//      that the record exists); now 404. ATT15 was updated by decision.
//  N1  Material published at upload time never notified anyone.
//  N2  Staff certificate list / review / print were not limited to a college.
// Isolated database: dms_stusmall_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { uploadDir } = await import('../../src/config/upload.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Hod = await model('Hod');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Setting = await model('Setting');
const HodPermission = await model('HodPermission');
const Assignment = await model('Assignment');
const LeaveRequest = await model('LeaveRequest');
const CertificateRequest = await model('CertificateRequest');
const ProfileChangeRequest = await model('ProfileChangeRequest');
const ExamSession = await model('ExamSession');
const AttendanceCorrection = await model('AttendanceCorrection');
const SupportRequest = await model('SupportRequest');
const Notification = await model('Notification');
const HostelAllocation = await model('HostelAllocation');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stusmall_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};
const uploaded = [];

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

const inDays = (days) => new Date(Date.now() + days * 86400000);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', services: { certificates: true, hostel: true } });
  await Course.create([{ courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' }]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'CSE-S5', name: 'S5', courseId: 'CSE' }
  ]);
  await Admin.create([
    { username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await Course.create([{ courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }]);
  await Semester.create([{ semesterId: 'CSEB-S3', name: 'B S3', courseId: 'CSEB' }]);
  await Hod.create({ hodId: 'HD-CSE', name: 'Hod CSE', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' });
  await HodPermission.create({ departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true });
  const stu = (rollno) => ({ rollno, name: `Student ${rollno}`, password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' });
  const [s1] = await Student.create([
    stu('S1'), stu('S2'),
    { ...stu('SB'), courseId: 'CSEB', schoolId: 'ENGB', semesterId: 'CSEB-S3', collegeId: 'COL-B' }
  ]);
  ids.s1 = s1._id;

  // L2: a legacy assignment row with no master (facultyAssignmentId).
  ids.assignment = String((await Assignment.create({ rollno: 'S1', assignmentName: 'Legacy essay', subjectId: 'SUB1', dueDate: inDays(5), completionStatus: 'Incomplete' }))._id);

  // L3/L5 requests
  ids.leave = String((await LeaveRequest.create({ applicantId: 'S1', applicantName: 'Student S1', role: 'student', departmentId: 'CSE', type: 'Leave', fromDate: inDays(2), toDate: inDays(3), reason: 'Fever' }))._id);
  ids.leaveDecided = String((await LeaveRequest.create({ applicantId: 'S1', applicantName: 'Student S1', role: 'student', departmentId: 'CSE', type: 'Leave', fromDate: inDays(-9), toDate: inDays(-8), reason: 'Old', status: 'Approved' }))._id);
  ids.cert = String((await CertificateRequest.create({ rollno: 'S1', studentName: 'Student S1', courseId: 'CSE', semesterId: 'CSE-S3', type: 'Bonafide' }))._id);
  // A profile correction saved before references existed (no `reference`).
  const { insertedId } = await ProfileChangeRequest.collection.insertOne({
    userId: ids.s1, role: 'student', identifier: 'S1', name: 'Student S1', departmentId: 'CSE', schoolId: 'ENG',
    field: 'name', currentValue: 'Student S1', requestedValue: 'Student One', status: 'pending', createdAt: new Date(), updatedAt: new Date()
  });
  ids.profile = String(insertedId);

  // L4 sessions
  await ExamSession.create([
    { sessionId: 'EX-S3', name: 'S3 End term', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE', status: 'Published' },
    { sessionId: 'EX-S5', name: 'S5 End term', academicYear: '2026-27', semesterId: 'CSE-S5', courseId: 'CSE', status: 'Published' },
    { sessionId: 'EX-S3-DRAFT', name: 'S3 draft', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE', status: 'Draft' }
  ]);

  // A returned attendance correction (thread reply in L3)
  ids.correction = String((await AttendanceCorrection.create({
    facultyId: 'F1', rollno: 'S1', subjectId: 'SUB1', attendanceDate: inDays(-3), oldStatus: 'Absent', newStatus: 'Present',
    reason: 'Was present', raisedBy: 'student', status: 'Returned', stage: 'Faculty', collegeId: 'MAIN'
  }))._id);

  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.hod = await login('hod', 'HD-CSE');
  tokens.student = await login('student', 'S1');
  tokens.student2 = await login('student', 'S2');
  tokens.adminB = await login('admin', 'ADMB');
  tokens.studentB = await login('student', 'SB');
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  for (const file of uploaded) fs.rmSync(path.join(uploadDir, path.basename(file)), { force: true });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('L2 assignment submit without a master record', () => {
  test('submit succeeds and the uploaded file is kept', async () => {
    const form = new FormData();
    form.set('answer', 'My essay');
    form.set('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'essay.pdf');
    const res = await fetch(`${base}/api/assignments/${ids.assignment}/submit`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.student}` }, body: form });
    const text = await res.text();
    const row = await Assignment.findById(ids.assignment).lean();
    if (row.submissionFile) uploaded.push(row.submissionFile);
    assert.equal(res.status, 200, text);
    assert.equal(row.submissionStatus, 'Submitted');
    assert.ok(row.submissionFile, 'file recorded');
    assert.ok(fs.existsSync(path.join(uploadDir, path.basename(row.submissionFile))), 'the saved submission file must still exist');
  });
});

describe('L3 replies from My Requests reach the right thread', () => {
  test('every request row carries a threadRef the thread API accepts', async () => {
    const rows = (await call('GET', '/api/student/requests', { token: tokens.student })).data;
    const byKind = (kind, id) => rows.find((r) => r.kind === kind && String(r.id) === id);
    for (const [kind, id] of [['leave', ids.leave], ['certificate', ids.cert], ['profile', ids.profile], ['attendance', ids.correction]]) {
      const r = byKind(kind, id);
      assert.ok(r, `${kind} row missing`);
      const reply = await call('POST', `/api/requests/${kind}/${encodeURIComponent(r.threadRef)}/reply`, { token: tokens.student, json: { message: `about ${kind}` } });
      assert.equal(reply.status, 201, `${kind} ${r.threadRef}: ${reply.text}`);
    }
    const again = (await call('GET', '/api/student/requests', { token: tokens.student })).data;
    assert.equal(again.find((r) => r.kind === 'profile').thread.length, 1, 'thread shows on the row');
    const other = await call('POST', `/api/requests/profile/${encodeURIComponent(`PCR-${ids.profile}`)}/reply`, { token: tokens.student2, json: { message: 'x' } });
    assert.equal(other.status, 404);
  });
});

describe('L4 admit-card correction session', () => {
  const raise = (sessionId) => call('POST', '/api/student/exams/admit-correction', {
    token: tokens.student, json: { sessionId, field: 'Name', currentValue: 'Student S1', requestedValue: 'Student One', reason: 'Spelling is wrong' }
  });

  test('only a published session of the student\'s own semester is accepted', async () => {
    assert.equal((await raise('EX-S5')).status, 404, 'other semester');
    assert.equal((await raise('EX-S3-DRAFT')).status, 404, 'draft');
    assert.equal((await raise('NOPE')).status, 404);
    const ok = await raise('EX-S3');
    assert.equal(ok.status, 201, ok.text);
  });
});

describe('L5 students withdraw their own pending requests', () => {
  test('leave, profile and certificate requests can be withdrawn once', async () => {
    for (const url of [`/api/leave-requests/${ids.leave}/withdraw`, `/api/profile-requests/${ids.profile}/withdraw`, `/api/certificates/${ids.cert}/withdraw`]) {
      assert.equal((await call('POST', url, { token: tokens.student2 })).status, 404, `other student: ${url}`);
      const ok = await call('POST', url, { token: tokens.student });
      assert.equal(ok.status, 200, `${url}: ${ok.text}`);
      assert.match(ok.data.status, /^withdrawn$/i);
      assert.equal((await call('POST', url, { token: tokens.student })).status, 409, `twice: ${url}`);
    }
    assert.equal((await call('POST', `/api/leave-requests/${ids.leaveDecided}/withdraw`, { token: tokens.student })).status, 409, 'decided');
    const rows = (await call('GET', '/api/student/requests', { token: tokens.student })).data;
    assert.equal(rows.find((r) => r.kind === 'leave' && String(r.id) === ids.leave).state, 'decided');
  });

  test('reviewers cannot decide a withdrawn request', async () => {
    const leave = await call('PUT', `/api/leave-requests/${ids.leave}/review`, { token: tokens.hod, json: { status: 'Approved' } });
    assert.equal(leave.status, 409, leave.text);
    const cert = await call('PUT', `/api/certificates/${ids.cert}/review`, { token: tokens.hod, json: { status: 'Issued' } });
    assert.equal(cert.status, 409, cert.text);
    const profile = await call('PUT', `/api/profile-requests/${ids.profile}/review`, { token: tokens.admin, json: { status: 'approved', reviewNote: 'ok' } });
    assert.equal(profile.status, 409, profile.text);
    assert.equal((await LeaveRequest.findById(ids.leave).lean()).status, 'Withdrawn');
    assert.equal((await CertificateRequest.findById(ids.cert).lean()).status, 'Withdrawn');
  });

  test('a support-desk decision does not overwrite a withdrawn profile request', async () => {
    // Forwarded to the Department Office, so the CSE HOD is the decider and the
    // decision really reaches the source-update step.
    const row = await SupportRequest.create({
      reference: 'SR-L5', kind: 'profile', sourceRef: ids.profile, rollno: 'S1',
      title: 'Name correction', status: 'Forwarded', currentOwner: 'Department Office', collegeId: 'MAIN'
    });
    const decide = await call('POST', `/api/support/${row._id}/decide`, { token: tokens.hod, json: { decision: 'Approved', response: 'Done' } });
    assert.equal(decide.status, 200, decide.text);
    assert.equal((await ProfileChangeRequest.findById(ids.profile).lean()).status, 'withdrawn');
  });
});

describe('L6 hostel complaint input', () => {
  test('invalid type or empty description gets a plain message', async () => {
    const bad = await call('POST', '/api/hostel/complaints', { token: tokens.student, json: { type: 'Haunted', description: 'Noises' } });
    assert.equal(bad.status, 400);
    assert.match(bad.data.message, /Choose a complaint type/);
    assert.doesNotMatch(bad.text, /enum|path|validator/i);
    const empty = await call('POST', '/api/hostel/complaints', { token: tokens.student, json: { type: 'Other', description: '   ' } });
    assert.equal(empty.status, 400);
    // Only residents can complain (second audit, LB5), so the student gets a room first.
    await HostelAllocation.create({ rollno: 'S1', roomNo: 'H-1', hostelName: 'Main', status: 'Active', collegeId: 'MAIN' });
    const ok = await call('POST', '/api/hostel/complaints', { token: tokens.student, json: { type: 'Plumbing', description: 'Tap leaking' } });
    assert.equal(ok.status, 201, ok.text);
  });
});

describe('L7 someone else\'s attendance correction', () => {
  test('withdraw and resubmit answer 404, not 403, and change nothing', async () => {
    const withdraw = await call('POST', `/api/student/corrections/${ids.correction}/withdraw`, { token: tokens.student2, json: { reason: 'x' } });
    assert.equal(withdraw.status, 404, withdraw.text);
    const resubmit = await call('POST', `/api/student/corrections/${ids.correction}/resubmit`, { token: tokens.student2, json: { reason: 'Here is proof' } });
    assert.equal(resubmit.status, 404, resubmit.text);
    assert.doesNotMatch(resubmit.text, /requester/);
    assert.equal((await AttendanceCorrection.findById(ids.correction).lean()).status, 'Returned');
  });
});

describe('N1 material published at upload notifies students', () => {
  test('institution material published straight away notifies the college\'s students once', async () => {
    const form = new FormData();
    form.set('title', 'Exam rules');
    form.set('kind', 'Link');
    form.set('linkUrl', 'https://example.org/rules');
    form.set('audienceScope', 'institution');
    const res = await fetch(`${base}/api/materials`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}` }, body: form });
    const text = await res.text();
    assert.equal(res.status, 201, text);
    const created = JSON.parse(text);
    const recipients = (await Notification.distinct('recipient', { recordId: String(created._id) })).sort();
    assert.deepEqual(recipients, ['S1', 'S2'], 'MAIN students only, each told once');
    assert.equal(await Notification.countDocuments({ recordId: String(created._id) }), 2);
    // Publishing again does not notify a second time.
    const again = await call('PUT', `/api/materials/${created._id}/publish`, { token: tokens.admin, json: { published: true, audienceScope: 'institution' } });
    assert.equal(again.status, 200, again.text);
    assert.equal(await Notification.countDocuments({ recordId: String(created._id) }), 2);
  });
});

describe('N2 certificate requests stay inside one college', () => {
  test('new requests take the student\'s college; staff see and act only on their own', async () => {
    const mine = await call('POST', '/api/certificates', { token: tokens.studentB, json: { type: 'Bonafide', purpose: 'Bank' } });
    assert.equal(mine.status, 201, mine.text);
    assert.equal(mine.data.collegeId, 'COL-B');
    const legacy = await CertificateRequest.collection.insertOne({ rollno: 'S2', studentName: 'Student S2', courseId: 'CSE', type: 'Character Certificate', status: 'Pending', createdAt: new Date() });

    const mainList = await call('GET', '/api/certificates', { token: tokens.admin });
    assert.ok(!mainList.data.some((r) => r.rollno === 'SB'), 'college B request leaked to MAIN');
    assert.ok(mainList.data.some((r) => String(r._id) === String(legacy.insertedId)), 'a request saved before the field existed stays with MAIN');
    const bList = await call('GET', '/api/certificates', { token: tokens.adminB });
    assert.deepEqual(bList.data.map((r) => r.rollno), ['SB']);

    const review = await call('PUT', `/api/certificates/${mine.data._id}/review`, { token: tokens.admin, json: { status: 'Approved' } });
    assert.equal(review.status, 404, review.text);
    assert.equal((await CertificateRequest.findById(mine.data._id).lean()).status, 'Pending');
    assert.equal((await call('PUT', `/api/certificates/${legacy.insertedId}/review`, { token: tokens.adminB, json: { status: 'Approved' } })).status, 404);
    const ok = await call('PUT', `/api/certificates/${mine.data._id}/review`, { token: tokens.adminB, json: { status: 'Approved' } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await call('GET', `/api/certificates/${mine.data._id}/print`, { token: tokens.admin })).status, 404);
    assert.equal((await call('GET', `/api/certificates/${mine.data._id}/print`, { token: tokens.studentB })).status, 200);
  });
});

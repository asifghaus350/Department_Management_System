// Student portal third audit, backend items B1–B23 (Student_Portal_Issue_List.md,
// section "Third audit"). One test per fixed behaviour; B13 (acting role
// profile) and B14 (same-millisecond references) are not covered here.
// Isolated database: dms_stub3_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';
delete process.env.VERIFICATION_PROVIDER;

const { default: app } = await import('../../src/app.js');
const { endOfAcademicDay } = await import('../../src/utils/academicTime.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const ExamSession = await model('ExamSession');
const FeeStructure = await model('FeeStructure');
const FeePayment = await model('FeePayment');
const FeeComplaint = await model('FeeComplaint');
const ResultPublication = await model('ResultPublication');
const RevaluationRequest = await model('RevaluationRequest');
const PlacementDrive = await model('PlacementDrive');
const ProfileChangeRequest = await model('ProfileChangeRequest');
const SupportRequest = await model('SupportRequest');
const CertificateRequest = await model('CertificateRequest');
const ElectiveRegistration = await model('ElectiveRegistration');
const Assignment = await model('Assignment');
const Project = await model('Project');
const ProjectSubmission = await model('ProjectSubmission');
const Bus = await model('Bus');
const PasswordResetRequest = await model('PasswordResetRequest');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stub3_${process.pid}_${Date.now()}`;
let server;
let base;
const t = {};
const DAY = 86400000;
const ymd = (d) => d.toISOString().slice(0, 10);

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

async function login(usertype, username, password = 'pass1234') {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${res.text}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([ProfileChangeRequest.init(), CertificateRequest.init(), ElectiveRegistration.init()]);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({
    key: 'global',
    services: { library: true, placements: true, certificates: true, projects: true, transport: true },
    academicTimezone: 'Asia/Kolkata'
  });
  await Course.create([
    { courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE', electiveSelectionOpen: true },
    { semesterId: 'CSE-S2', name: 'S2', courseId: 'CSE' },
    { semesterId: 'CSE-S4', name: 'S4', courseId: 'CSE' },
    { semesterId: 'CSEB-S3', name: 'B S3', courseId: 'CSEB' }
  ]);
  await Subject.create([
    { subjectId: 'OLD1', name: 'Old subject', semesterId: 'CSE-S2', type: 'Theory' },
    { subjectId: 'EA', name: 'Elective A', semesterId: 'CSE-S3', type: 'Elective', electiveGroup: 'G' },
    { subjectId: 'EB', name: 'Elective B', semesterId: 'CSE-S3', type: 'Elective', electiveGroup: 'G' }
  ]);
  await ExamSession.create({ sessionId: 'EX-S2', name: 'S2 End term', academicYear: '2025-26', semesterId: 'CSE-S2', courseId: 'CSE', status: 'Published' });
  await Admin.create([
    { username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'S1', name: 'Student One', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'ST', name: 'Leaving Student', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S4', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active', semesterHistory: [{ semesterId: 'CSE-S2' }] },
    { rollno: 'SD', name: 'Detained Student', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Detained' },
    { rollno: 'SS', name: 'Soon Suspended', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'SB', name: 'Student B', password, courseId: 'CSEB', schoolId: 'ENGB', semesterId: 'CSEB-S3', section: 'A', collegeId: 'COL-B', enrolmentStatus: 'Active' }
  ]);
  // A MAIN student saved before collegeId existed (no field at all).
  await Student.collection.insertOne({ rollno: 'SN', name: 'Legacy Student', password, courseId: 'CSE', semesterId: 'CSE-S3', enrolmentStatus: 'Active' });
  await FeeStructure.create([
    { courseId: 'CSE', semesterId: 'CSE-S3', heads: [{ name: 'Tuition', amount: 10000 }], dueDate: new Date(Date.now() + 30 * DAY) },
    { courseId: 'CSE', semesterId: 'CSE-S2', heads: [{ name: 'Tuition', amount: 1000 }], dueDate: new Date('2026-01-31') }
  ]);
  // Published S2 result with no session id (B7 percentage, B11 duplicates).
  await ResultPublication.create({
    semesterId: 'CSE-S2', scope: 'internal', published: true, publishedAt: new Date('2026-06-01'),
    rows: [{ rollno: 'S1', subjectId: 'OLD1', totalMarks: 75, maxMarks: 100, percentage: 75, passed: true }]
  });
  await Bus.create({ busNo: 'B1', routeName: 'City loop', fee: 5000, status: 'Active', collegeId: 'MAIN' });

  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  t.admin = await login('admin', 'ADM');
  t.adminB = await login('admin', 'ADMB');
  t.s1 = await login('student', 'S1');
  t.st = await login('student', 'ST');
  t.sd = await login('student', 'SD');
  t.ss = await login('student', 'SS');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('B1 + B2 password reset requests', () => {
  test('a public request reveals nothing and is filed once per account', async () => {
    const res = await call('POST', '/api/auth/reset-request', { json: { username: 'S1', usertype: 'student', reason: 'Forgot it' } });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.request, undefined, 'the stored request is not echoed');
    assert.doesNotMatch(res.text, /Student One/);
    const unknown = await call('POST', '/api/auth/reset-request', { json: { username: 'NOPE', usertype: 'student' } });
    assert.equal(unknown.status, 201);
    assert.equal(unknown.data.message, res.data.message, 'same answer whether or not the account exists');
    assert.equal((await call('POST', '/api/auth/reset-request', { json: { username: 'S1', usertype: 'student' } })).status, 201);
    assert.equal(await PasswordResetRequest.countDocuments({ username: 'S1', status: 'Pending' }), 1);
    assert.equal((await call('POST', '/api/auth/reset-request', { json: { username: { $ne: '' }, usertype: 'student' } })).status, 400);
    assert.equal((await call('POST', '/api/auth/reset-request', { json: { username: 'S1', usertype: 'constructor' } })).status, 400);
  });

  test('another college\'s admin can neither see nor use the request', async () => {
    const adminReq = await call('POST', '/api/auth/reset-request', { json: { username: 'ADM', usertype: 'admin' } });
    assert.equal(adminReq.status, 201);
    const listB = await call('GET', '/api/auth/reset-requests', { token: t.adminB });
    assert.equal(listB.status, 200, listB.text);
    assert.ok(!listB.data.some((r) => ['S1', 'ADM'].includes(r.username)), 'college B sees no MAIN request');
    const request = await PasswordResetRequest.findOne({ username: 'ADM' }).lean();
    const takeover = await call('PUT', `/api/auth/reset-requests/${request._id}/reset`, { token: t.adminB, json: { newPassword: 'hijacked1' } });
    assert.equal(takeover.status, 404, takeover.text);
    assert.equal((await call('POST', '/api/auth/login', { json: { usertype: 'admin', username: 'ADM', password: 'hijacked1' } })).status, 401);

    const listMain = await call('GET', '/api/auth/reset-requests', { token: t.admin });
    const s1Req = listMain.data.find((r) => r.username === 'S1');
    assert.ok(s1Req, 'MAIN admin sees the request');
    const reset = await call('PUT', `/api/auth/reset-requests/${s1Req._id}/reset`, { token: t.admin, json: { newPassword: 'newpass1' } });
    assert.equal(reset.status, 200, reset.text);
    t.s1 = await login('student', 'S1', 'newpass1');
    assert.equal((await call('PUT', `/api/auth/reset-requests/${s1Req._id}/reset`, { token: t.admin, json: { newPassword: 'again123' } })).status, 409);
  });
});

describe('B3 + B12 login and password input', () => {
  test('operator objects and non-text values are refused, not evaluated', async () => {
    for (const json of [
      { usertype: 'student', username: { $ne: '' }, password: 'pass1234' },
      { usertype: 'student', username: { $regex: '^S' }, password: 'pass1234' },
      { usertype: 'student', username: 'ST', password: 12345678 },
      { usertype: '__proto__', username: 'ST', password: 'pass1234' }
    ]) {
      const res = await call('POST', '/api/auth/login', { json });
      assert.equal(res.status, 400, `${JSON.stringify(json)} → ${res.text}`);
      assert.equal(res.data.token, undefined);
    }
  });

  test('change-password and other bad input answer 400, not 500', async () => {
    assert.equal((await call('POST', '/api/auth/change-password', { token: t.st, json: { currentPassword: 'pass1234', newPassword: 12345 } })).status, 400);
    assert.equal((await call('POST', '/api/auth/change-password', { token: t.st, json: { currentPassword: { $ne: '' }, newPassword: 'abcdef' } })).status, 400);
    assert.equal((await call('GET', '/api/attendance?from=abc', { token: t.st })).status, 400);
    assert.equal((await call('POST', '/api/certificates', { token: t.st, json: { type: 'constructor' } })).status, 400);
  });
});

describe('B4 profile correction review', () => {
  const pcr = async (reference) => ProfileChangeRequest.create({
    reference, collegeId: 'MAIN', userId: (await Student.findOne({ rollno: 'ST' }))._id, role: 'student', identifier: 'ST',
    name: 'Leaving Student', departmentId: 'CSE', schoolId: 'ENG', field: 'name', currentValue: 'Leaving Student', requestedValue: `Renamed ${reference}`, reason: 'Spelling', status: 'pending'
  });

  test('a request withdrawn by the student is not applied', async () => {
    const req = await pcr('PCR-B4A');
    assert.equal((await call('POST', `/api/profile-requests/${req._id}/withdraw`, { token: t.st })).status, 200);
    const review = await call('PUT', `/api/profile-requests/${req._id}/review`, { token: t.admin, json: { status: 'approved', reviewNote: 'ok' } });
    assert.equal(review.status, 409, review.text);
    assert.equal((await Student.findOne({ rollno: 'ST' }).lean()).name, 'Leaving Student');
    assert.equal((await ProfileChangeRequest.findById(req._id).lean()).status, 'withdrawn');
  });

  test('two simultaneous reviews decide once', async () => {
    const req = await pcr('PCR-B4B');
    const both = await Promise.all([
      call('PUT', `/api/profile-requests/${req._id}/review`, { token: t.admin, json: { status: 'approved', reviewNote: 'ok' } }),
      call('PUT', `/api/profile-requests/${req._id}/review`, { token: t.admin, json: { status: 'rejected', reviewNote: 'no way' } })
    ]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    const final = await ProfileChangeRequest.findById(req._id).lean();
    const name = (await Student.findOne({ rollno: 'ST' }).lean()).name;
    assert.equal(name === 'Renamed PCR-B4B', final.status === 'approved', 'the account matches the single decision');
    if (final.status === 'approved') await Student.updateOne({ rollno: 'ST' }, { $set: { name: 'Leaving Student' } });
  });
});

describe('B5 support rows follow the source decision', () => {
  test('a fee complaint rejected by Accounts closes the student\'s support row', async () => {
    const fc = await FeeComplaint.create({ reference: 'FC-B5', collegeId: 'MAIN', rollno: 'S1', semesterId: 'CSE-S3', type: 'Incorrect fee amount', description: 'Charged twice', status: 'Open' });
    const first = await call('GET', '/api/support/mine', { token: t.s1 });
    assert.equal(first.data.find((r) => r.sourceRef === 'FC-B5')?.status, 'Open');
    assert.equal((await call('PUT', `/api/fees/complaints/${fc._id}`, { token: t.admin, json: { status: 'Rejected', response: 'Charge is correct' } })).status, 200);
    const after = await call('GET', '/api/support/mine', { token: t.s1 });
    const row = after.data.find((r) => r.sourceRef === 'FC-B5');
    assert.equal(row.status, 'Rejected');
    assert.equal(row.finalResponse, 'Charge is correct');
    assert.equal(row.open, false);
    assert.equal((await SupportRequest.findOne({ sourceRef: 'FC-B5' }).lean()).decision, 'Rejected');
  });
});

describe('B6 no-dues check covers earlier semesters', () => {
  test('unpaid fee of an earlier semester blocks a Transfer Certificate', async () => {
    const res = await call('POST', '/api/certificates', { token: t.st, json: { type: 'Transfer Certificate', purpose: 'Leaving' } });
    assert.equal(res.status, 400, res.text);
    assert.equal(res.data.code, 'NOT_ELIGIBLE');
    assert.match(res.data.message, /CSE-S2/);
  });
});

describe('B7 placement percentage from published results', () => {
  test('a student with a 75% published result passes a 60% drive', async () => {
    await PlacementDrive.create({ driveId: 'DR-60', company: 'Acme', role: 'SDE', status: 'Published', collegeId: 'MAIN', applicationDeadline: new Date(Date.now() + 10 * DAY), eligibility: { minPercentage: 60 } });
    const list = await call('GET', '/api/student/placements', { token: t.s1 });
    assert.equal(list.status, 200, list.text);
    assert.equal(list.data.student.percentage, 75);
    assert.ok(list.data.rows.some((r) => r.driveId === 'DR-60'));
    assert.equal((await call('POST', '/api/student/placements/DR-60/apply', { token: t.s1, json: {} })).status, 201);
    const none = await call('GET', '/api/student/placements', { token: t.st });
    assert.ok(!none.data.rows.some((r) => r.driveId === 'DR-60'), 'no published result: not eligible');
  });
});

describe('B8 graded assignment', () => {
  test('graded work cannot be replaced', async () => {
    const row = await Assignment.create({ rollno: 'S1', collegeId: 'MAIN', assignmentName: 'Essay', subjectId: 'EA', dueDate: new Date(Date.now() + 5 * DAY), submissionStatus: 'Submitted', marks: 8, gradedAt: new Date() });
    const res = await call('POST', `/api/assignments/${row._id}/submit`, { token: t.s1, json: { answer: 'new text' } });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.data.code, 'ALREADY_GRADED');
  });
});

describe('B9 + B16 offline payment claims', () => {
  test('a MAIN student without collegeId reaches the Accounts queue', async () => {
    await FeePayment.create({ rollno: 'SN', semesterId: 'CSE-S3', amount: 500, mode: 'UPI', source: 'offline', status: 'Pending', reference: 'UTR-SN-1' });
    const queue = await call('GET', '/api/fees/verification', { token: t.admin });
    assert.equal(queue.status, 200, queue.text);
    assert.ok(queue.data.some((p) => p.rollno === 'SN'));
  });

  test('pending claims together cannot exceed the balance', async () => {
    const claim = (amount, reference) => call('POST', '/api/fees/offline-claims', { token: t.s1, json: { amount, mode: 'UPI', reference, paidOn: ymd(new Date(Date.now() - DAY)) } });
    assert.equal((await claim(6000, 'UTR-B16-1')).status, 201);
    const second = await claim(5000, 'UTR-B16-2');
    assert.equal(second.status, 400, second.text);
    assert.equal(second.data.code, 'CLAIMS_EXCEED_BALANCE');
    assert.equal((await claim(4000, 'UTR-B16-3')).status, 201, 'up to the rest of the balance is fine');
  });
});

describe('B10 + B15 simultaneous requests', () => {
  test('two electives of one group picked at once leave one pending choice', async () => {
    const both = await Promise.all([
      call('POST', '/api/student/electives', { token: t.s1, json: { subjectId: 'EA' } }),
      call('POST', '/api/student/electives', { token: t.s1, json: { subjectId: 'EB' } })
    ]);
    assert.ok(both.every((r) => r.status < 500), both.map((r) => r.text).join(' | '));
    assert.equal(await ElectiveRegistration.countDocuments({ rollno: 'S1', electiveGroup: 'G', status: 'Pending' }), 1);
  });

  test('two identical certificate requests at once create one', async () => {
    const both = await Promise.all([1, 2].map(() => call('POST', '/api/certificates', { token: t.s1, json: { type: 'Bonafide', purpose: 'Bank' } })));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], both.map((r) => r.text).join(' | '));
    assert.equal(await CertificateRequest.countDocuments({ rollno: 'S1', type: 'Bonafide', status: 'Pending' }), 1);
  });
});

describe('B11 revaluation duplicates', () => {
  test('one request per published result, whatever session id is sent', async () => {
    const first = await call('POST', '/api/student/results/revaluation-request', { token: t.s1, json: { subjectId: 'OLD1', sessionId: 'CSE-S2', reason: 'Recount please' } });
    assert.equal(first.status, 201, first.text);
    const again = await call('POST', '/api/student/results/revaluation-request', { token: t.s1, json: { subjectId: 'OLD1', sessionId: 'EX-S2', reason: 'Recount please' } });
    assert.equal(again.status, 409, again.text);
    assert.equal(await RevaluationRequest.countDocuments({ rollno: 'S1', subjectId: 'OLD1' }), 1);
    const bad = await call('POST', '/api/student/results/revaluation-request', { token: t.s1, json: { subjectId: 'OLD1', sessionId: 'CSE-S2', reason: 'x', components: ['everything'] } });
    assert.equal(bad.status, 400);
  });
});

describe('B17 legacy admit card', () => {
  test('a detained student gets no admit card', async () => {
    const res = await call('GET', '/api/admit/me', { token: t.sd });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.eligible, false);
    assert.deepEqual(res.data.exams, []);
    assert.match(res.data.reasons.join(' '), /detained/i);
  });
});

describe('B18 deadlines end with the college day', () => {
  test('end of a date deadline in Asia/Kolkata', () => {
    assert.equal(new Date(endOfAcademicDay('2027-01-10T00:00:00.000Z', 'Asia/Kolkata')).toISOString(), '2027-01-10T18:29:59.999Z');
    assert.equal(new Date(endOfAcademicDay('2027-01-10T20:00:00.000Z', 'Asia/Kolkata')).toISOString(), '2027-01-11T18:29:59.999Z');
  });
});

describe('B19 project submissions', () => {
  test('empty, late, reviewed and completed cases', async () => {
    await Project.create({ projectId: 'PRJ-B19', title: 'Thesis', team: ['S1'], guideId: 'F1', collegeId: 'MAIN', status: 'Active',
      milestones: [{ title: 'M1', dueDate: new Date('2026-01-01') }, { title: 'M2' }] });
    const send = (json) => call('POST', '/api/student/projects/PRJ-B19/submissions', { token: t.s1, json });
    assert.equal((await send({ milestoneTitle: 'M1' })).status, 400, 'nothing attached');
    const late = await send({ milestoneTitle: 'M1', note: 'Chapter 1' });
    assert.equal(late.status, 201, late.text);
    assert.equal(late.data.late, true);
    await ProjectSubmission.updateOne({ _id: late.data._id }, { $set: { status: 'Reviewed' } });
    const reviewed = await send({ milestoneTitle: 'M1', note: 'Chapter 1 again' });
    assert.equal(reviewed.status, 409);
    assert.equal(reviewed.data.code, 'MILESTONE_REVIEWED');
    await Project.updateOne({ projectId: 'PRJ-B19' }, { $set: { status: 'Completed' } });
    const done = await send({ milestoneTitle: 'M2', note: 'Final' });
    assert.equal(done.status, 409);
    assert.equal(done.data.code, 'PROJECT_COMPLETED');
  });
});

describe('B20 bus pass dates', () => {
  test('impossible dates and over-long passes are refused', async () => {
    const apply = (json) => call('POST', '/api/transport/passes', { token: t.s1, json: { busNo: 'B1', ...json } });
    assert.equal((await apply({ endDate: '2027-02-30' })).status, 400);
    assert.equal((await apply({ startDate: ymd(new Date(Date.now() - 90 * DAY)), endDate: ymd(new Date(Date.now() + 30 * DAY)) })).status, 400);
    assert.equal((await apply({ endDate: ymd(new Date(Date.now() + 400 * DAY)) })).status, 400);
    const ok = await apply({ endDate: ymd(new Date(Date.now() + 90 * DAY)) });
    assert.equal(ok.status, 201, ok.text);
  });
});

describe('B21 verification code attempts', () => {
  test('parallel wrong guesses get exactly the allowed number of tries', async () => {
    const start = await call('POST', '/api/profile/verify/start', { token: t.s1, json: { field: 'phone', value: '9876543210' } });
    assert.equal(start.status, 200, start.text);
    const wrong = start.data.devCode === '000000' ? '111111' : '000000';
    const tries = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/api/profile/verify/confirm', { token: t.s1, json: { field: 'phone', code: wrong } })));
    const counts = tries.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] || 0) + 1 }), {});
    assert.equal(counts[400], 5, JSON.stringify(counts));
    assert.equal(counts[429], 5, JSON.stringify(counts));
    const late = await call('POST', '/api/profile/verify/confirm', { token: t.s1, json: { field: 'phone', code: start.data.devCode } });
    assert.equal(late.status, 429, 'the exhausted code stays rate-limited even with the right code');
  });
});

describe('B22 file access is checked live', () => {
  test('a suspended account loses file access immediately', async () => {
    const active = await fetch(`${base}/uploads/nothing-here.pdf?token=${t.ss}`);
    assert.equal(active.status, 404);
    await Student.updateOne({ rollno: 'SS' }, { $set: { accountStatus: 'Suspended' } });
    const suspended = await fetch(`${base}/uploads/nothing-here.pdf?token=${t.ss}`);
    assert.equal(suspended.status, 401);
  });
});

describe('B23 length limits', () => {
  test('very long free text is refused', async () => {
    const long = 'x'.repeat(1001);
    assert.equal((await call('POST', '/api/leave-requests', { token: t.s1, json: { type: 'Leave', fromDate: '2027-03-05', toDate: '2027-03-06', reason: long } })).status, 400);
    assert.equal((await call('POST', '/api/certificates', { token: t.st, json: { type: 'Character Certificate', purpose: long } })).status, 400);
  });
});

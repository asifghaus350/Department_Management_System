// Student portal medium issues M1–M5 (Student_Portal_Issue_List.md).
//  M1  Every student saw the roll numbers of hostel room occupants.
//  M2  Department-targeted notifications/events reached the department's
//      students even when meant for staff; "mark read" on them then 404'd.
//  M3  Any faculty (any college) could read and reply on a student's request
//      thread; staff never saw the student's reply in their bell.
//  M4  My Requests missed transport, hostel, placement, project and offline
//      payment requests, and showed Returned / Under Review as decided.
//  M5  Certificate requests skipped the service switch, eligibility and
//      duplicate checks.
// (M6 is covered by the S8 tests in studentPortalSecurity.int.mjs.)
// Isolated database: dms_stumed_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Hod = await model('Hod');
const Dean = await model('Dean');
const Faculty = await model('Faculty');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Setting = await model('Setting');
const HodPermission = await model('HodPermission');
const DeanPermission = await model('DeanPermission');
const HostelRoom = await model('HostelRoom');
const HostelComplaint = await model('HostelComplaint');
const Notification = await model('Notification');
const Event = await model('Event');
const CertificateRequest = await model('CertificateRequest');
const FeeComplaint = await model('FeeComplaint');
const FeeStructure = await model('FeeStructure');
const FeePayment = await model('FeePayment');
const BookIssue = await model('BookIssue');
const TransportPass = await model('TransportPass');
const PlacementApplication = await model('PlacementApplication');
const PlacementDrive = await model('PlacementDrive');
const ProjectSubmission = await model('ProjectSubmission');
const RevaluationRequest = await model('RevaluationRequest');
const AttendanceCorrection = await model('AttendanceCorrection');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stumed_${process.pid}_${Date.now()}`;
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

const inDays = (days) => new Date(Date.now() + days * 86400000);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', services: { library: true, placements: true, projects: true, certificates: true, hostel: true, transport: true } });
  await Course.create([
    { courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'EC', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'BBA', name: 'BBA', schoolId: 'MGT', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'CSE-S8', name: 'S8', courseId: 'CSE' },
    { semesterId: 'ECE-S3', name: 'ECE S3', courseId: 'ECE' }
  ]);
  // CSE-S3 has a fee nobody has paid; CSE-S8 has no fee set.
  await FeeStructure.create({ courseId: 'CSE', semesterId: 'CSE-S3', heads: [{ name: 'Tuition', category: 'Tuition', amount: 5000 }], dueDate: inDays(30) });
  await Admin.create([
    { username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await Hod.create([
    { hodId: 'HD-CSE', name: 'Hod CSE', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-ECE', name: 'Hod ECE', password, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' }
  ]);
  await Dean.create([
    { deanId: 'DN-ENG', name: 'Dean ENG', password, schoolId: 'ENG', collegeId: 'MAIN' },
    { deanId: 'DN-MGT', name: 'Dean MGT', password, schoolId: 'MGT', collegeId: 'MAIN' }
  ]);
  await HodPermission.create([
    { departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'ECE', view: true, assign: true, approve: true, publish: true, export: true }
  ]);
  await DeanPermission.create([
    { schoolId: 'ENG', view: true, review: true, approve: true, export: true },
    { schoolId: 'MGT', view: true, review: true, approve: true, export: true }
  ]);
  await Faculty.create([{ facultyId: 'F1', name: 'Prof', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' }]);
  const stu = (rollno, courseId, semesterId, extra = {}) => ({
    rollno, name: `Student ${rollno}`, password, courseId, schoolId: courseId === 'ECE' || courseId === 'CSE' ? 'ENG' : 'ENGB',
    semesterId, section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active', ...extra
  });
  await Student.create([
    stu('S1', 'CSE', 'CSE-S3'),
    stu('S2', 'CSE', 'CSE-S8'),
    stu('SE', 'ECE', 'ECE-S3'),
    stu('SG', 'CSE', 'CSE-S8', { enrolmentStatus: 'Graduated' })
  ]);

  await HostelRoom.create({ roomNo: 'R1', capacity: 3, occupants: ['S2', 'SE'] });

  await Notification.create([
    { title: 'N-STAFF-CSE', message: 'faculty meeting', audience: 'faculty', departmentId: 'CSE' },
    { title: 'N-STU-ECE', message: 'ECE students', audience: 'student', departmentId: 'ECE' },
    { title: 'N-STU-ALL', message: 'all students', audience: 'student', departmentId: '' }
  ]);
  ids.staffNotice = String((await Notification.findOne({ title: 'N-STAFF-CSE' }).lean())._id);
  await Event.create([
    { title: 'E-STAFF-CSE', date: inDays(4), audience: 'faculty', departmentId: 'CSE' },
    { title: 'E-ALL-ECE', date: inDays(5), audience: 'all', departmentId: 'ECE' },
    { title: 'E-ALL', date: inDays(6), audience: 'all', departmentId: '' }
  ]);

  ids.cert = String((await CertificateRequest.create({ rollno: 'S1', studentName: 'Student S1', courseId: 'CSE', semesterId: 'CSE-S3', type: 'Character Certificate' }))._id);
  await FeeComplaint.create({ reference: 'FC-S1', rollno: 'S1', type: 'Incorrect fee amount', description: 'Charged twice', status: 'Open' });

  // My Requests sources
  await TransportPass.create({ memberId: 'S1', memberName: 'Student S1', memberRole: 'student', busNo: 'BUS1', routeName: 'Loop', endDate: inDays(60), fee: 3000, status: 'Pending' });
  await HostelComplaint.create({ rollno: 'S1', description: 'Tap leaking', type: 'Plumbing' });
  await PlacementDrive.create({ driveId: 'D1', company: 'Acme', role: 'Engineer', applicationDeadline: inDays(10), status: 'Published' });
  await PlacementApplication.create({ driveId: 'D1', rollno: 'S1', studentName: 'Student S1', status: 'Shortlisted' });
  await ProjectSubmission.create({ projectId: 'P1', milestoneTitle: 'Synopsis', team: ['S1'], submittedBy: 'S1', status: 'Submitted' });
  await FeePayment.create({ rollno: 'S1', semesterId: 'CSE-S3', amount: 1000, mode: 'Cash', source: 'offline', status: 'Pending', attemptRef: 'PAY-OFF1', recordedBy: 'S1' });
  await RevaluationRequest.create({ rollno: 'S1', subjectId: 'SUB1', sessionId: 'EX1', reason: 'Recount', status: 'Under Review' });
  await AttendanceCorrection.create({
    facultyId: 'F1', rollno: 'S1', subjectId: 'SUB1', attendanceDate: inDays(-3), oldStatus: 'Absent', newStatus: 'Present',
    reason: 'Was present', raisedBy: 'student', status: 'Returned', stage: 'Faculty', returnReason: 'Attach proof'
  });

  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.adminB = await login('admin', 'ADMB');
  tokens.hod = await login('hod', 'HD-CSE');
  tokens.hodEce = await login('hod', 'HD-ECE');
  tokens.dean = await login('dean', 'DN-ENG');
  tokens.deanMgt = await login('dean', 'DN-MGT');
  tokens.faculty = await login('faculty', 'F1');
  tokens.student = await login('student', 'S1');
  tokens.student2 = await login('student', 'S2');
  tokens.studentEce = await login('student', 'SE');
  tokens.graduate = await login('student', 'SG');
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('M1 hostel occupants', () => {
  test('students see free beds but not who occupies a room; staff still see occupants', async () => {
    const res = await call('GET', '/api/hostel/rooms', { token: tokens.student });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data[0].occupants, undefined);
    assert.doesNotMatch(res.text, /"S2"|"SE"/);
    assert.equal(res.data[0].occupied, 2);
    assert.equal(res.data[0].available, 1);
    const staff = await call('GET', '/api/hostel/rooms', { token: tokens.admin });
    assert.deepEqual(staff.data[0].occupants, ['S2', 'SE']);
  });
});

describe('M2 department-targeted notifications and events keep their audience', () => {
  const titles = (res) => res.data.map((r) => r.title).sort();

  test('notifications', async () => {
    assert.deepEqual(titles(await call('GET', '/api/notifications', { token: tokens.student })), ['N-STU-ALL']);
    assert.deepEqual(titles(await call('GET', '/api/notifications', { token: tokens.studentEce })), ['N-STU-ALL', 'N-STU-ECE']);
    assert.deepEqual(titles(await call('GET', '/api/notifications', { token: tokens.faculty })), ['N-STAFF-CSE']);
    assert.equal((await call('PUT', `/api/notifications/${ids.staffNotice}/read`, { token: tokens.student })).status, 404);
    assert.equal((await call('PUT', `/api/notifications/${ids.staffNotice}/read`, { token: tokens.faculty })).status, 200);
  });

  test('events', async () => {
    assert.deepEqual(titles(await call('GET', '/api/events', { token: tokens.student })), ['E-ALL']);
    assert.deepEqual(titles(await call('GET', '/api/events', { token: tokens.studentEce })), ['E-ALL', 'E-ALL-ECE']);
    assert.deepEqual(titles(await call('GET', '/api/events', { token: tokens.faculty })), ['E-ALL', 'E-STAFF-CSE']);
  });
});

describe('M3 request threads: only the owner and in-scope reviewers', () => {
  const thread = (kind, ref) => `/api/requests/${kind}/${encodeURIComponent(ref)}`;

  test('owner opens the thread; other students, faculty and out-of-scope staff cannot', async () => {
    const cert = `CR-${ids.cert}`;
    const first = await call('POST', `${thread('certificate', cert)}/reply`, { token: tokens.student, json: { message: 'Need it urgently' } });
    assert.equal(first.status, 201, first.text);
    for (const who of ['student2', 'faculty', 'hodEce', 'deanMgt', 'adminB']) {
      const read = await call('GET', `${thread('certificate', cert)}/thread`, { token: tokens[who] });
      assert.equal(read.status, 404, `${who} read: ${read.text}`);
      const write = await call('POST', `${thread('certificate', cert)}/reply`, { token: tokens[who], json: { message: 'x' } });
      assert.equal(write.status, 404, `${who} reply: ${write.text}`);
    }
    for (const who of ['hod', 'dean', 'admin']) {
      assert.equal((await call('GET', `${thread('certificate', cert)}/thread`, { token: tokens[who] })).status, 200, who);
    }
    // Fee complaints are for the accounts office / admin, not HOD. The thread
    // exists first, so the 404 below is a refusal, not a missing thread.
    assert.equal((await call('POST', `${thread('fee', 'FC-S1')}/reply`, { token: tokens.student, json: { message: 'Any update?' } })).status, 201);
    assert.equal((await call('GET', `${thread('fee', 'FC-S1')}/thread`, { token: tokens.hod })).status, 404);
    assert.equal((await call('GET', `${thread('fee', 'FC-S1')}/thread`, { token: tokens.admin })).status, 200);
  });

  test('each side is notified in its own bell', async () => {
    const cert = `CR-${ids.cert}`;
    const reply = await call('POST', `${thread('certificate', cert)}/reply`, { token: tokens.hod, json: { message: 'What is the purpose?' } });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.data.messages.at(-1).role, 'hod');
    const studentBell = await call('GET', '/api/notifications', { token: tokens.student });
    assert.ok(studentBell.data.some((n) => n.recordId === cert && n.title === 'New reply on your request'));

    const back = await call('POST', `${thread('certificate', cert)}/reply`, { token: tokens.student, json: { message: 'Passport' } });
    assert.equal(back.status, 201, back.text);
    const hodBell = await call('GET', '/api/notifications', { token: tokens.hod });
    assert.ok(hodBell.data.some((n) => n.recordId === cert && n.title === 'The requester replied'), 'HOD must see the student reply');
    const stored = await Notification.findOne({ recordId: cert, recipient: 'HD-CSE' }).lean();
    assert.equal(stored.audience, 'hod');
  });
});

describe('M4 My Requests covers every request and shows where it stands', () => {
  test('missing sources are listed and statuses map to open / returned / decided', async () => {
    const res = await call('GET', '/api/student/requests', { token: tokens.student });
    assert.equal(res.status, 200, res.text);
    const byKind = Object.fromEntries(res.data.map((r) => [r.kind, r]));
    for (const kind of ['transport', 'hostel', 'placement', 'project', 'payment']) {
      assert.ok(byKind[kind], `${kind} missing from My Requests`);
      assert.equal(byKind[kind].state, 'open', `${kind} should be open`);
      assert.ok(byKind[kind].nextRole, `${kind} needs a next role`);
    }
    assert.equal(byKind.revaluation.status, 'under review');
    assert.equal(byKind.revaluation.state, 'open', 'Under Review is not decided');
    assert.equal(byKind.attendance.status, 'returned');
    assert.equal(byKind.attendance.state, 'returned', 'Returned is not decided');
    assert.ok(!res.data.some((r) => r.kind === 'payment' && r.reference !== 'PAY-OFF1'));
  });

  test('another student sees none of them', async () => {
    const res = await call('GET', '/api/student/requests', { token: tokens.student2 });
    assert.deepEqual(res.data, []);
  });
});

describe('M5 certificate request checks', () => {
  const request = (token, type) => call('POST', '/api/certificates', { token, json: { type, purpose: 'Test' } });

  test('eligibility is checked on the server and reported in the options', async () => {
    const tc = await request(tokens.student, 'Transfer Certificate');
    assert.equal(tc.status, 400, tc.text);
    assert.equal(tc.data.code, 'NOT_ELIGIBLE');
    assert.match(tc.data.message, /fee dues/);
    const migration = await request(tokens.student, 'Migration Certificate');
    assert.equal(migration.status, 400);
    assert.match(migration.data.message, /final semester/);
    const alumniBonafide = await request(tokens.graduate, 'Bonafide');
    assert.equal(alumniBonafide.status, 400, 'a graduate is not enrolled');
    await BookIssue.create({ bookId: new mongoose.Types.ObjectId(), title: 'DBMS', memberId: 'S2', memberRole: 'student', dueDate: inDays(5) });
    const books = await request(tokens.student2, 'Transfer Certificate');
    assert.equal(books.status, 400);
    assert.match(books.data.message, /library books/);
    const options = await call('GET', '/api/student/certificates/options', { token: tokens.student });
    const opt = Object.fromEntries(options.data.map((o) => [o.type, o]));
    assert.equal(opt.Bonafide.eligible, true);
    assert.equal(opt['Transfer Certificate'].eligible, false);
    assert.ok(opt['Transfer Certificate'].reasons.length);
    assert.equal(await CertificateRequest.countDocuments({ rollno: { $in: ['S1', 'S2', 'SG'] }, type: { $ne: 'Character Certificate' } }), 0);
  });

  test('duplicates are refused; one-time certificates cannot be requested again', async () => {
    assert.equal((await request(tokens.student, 'Bonafide')).status, 201);
    const dup = await request(tokens.student, 'Bonafide');
    assert.equal(dup.status, 409, dup.text);
    assert.equal(dup.data.code, 'DUPLICATE_REQUEST');
    const first = await request(tokens.graduate, 'Migration Certificate');
    assert.equal(first.status, 201, first.text);
    await CertificateRequest.updateOne({ _id: first.data._id }, { $set: { status: 'Issued' } });
    const again = await request(tokens.graduate, 'Migration Certificate');
    assert.equal(again.status, 409, again.text);
    assert.equal(again.data.code, 'ALREADY_ISSUED');
  });

  test('the service switch is enforced on create', async () => {
    await Setting.updateOne({ key: 'global' }, { $set: { 'services.certificates': false } });
    try {
      const res = await request(tokens.studentEce, 'Character Certificate');
      assert.equal(res.status, 403, res.text);
      assert.equal(await CertificateRequest.countDocuments({ rollno: 'SE' }), 0);
    } finally {
      await Setting.updateOne({ key: 'global' }, { $set: { 'services.certificates': true } });
    }
  });
});

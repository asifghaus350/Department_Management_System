// Student portal security regressions (Student_Portal_Issue_List.md).
//  S1  /api/authority/audit and /api/authority/handover had no role guard: any
//      student (or faculty) read the whole college's governance audit log and
//      handover history. HOD/Dean narrowing also never ran because nothing set
//      req.authority on these routes, so HOD/Dean saw the whole college.
//  S2  Student "Support Requests" opened the admin page; the student's own
//      requests were tracked only after an admin sync; the admin queue, sync,
//      assign and forward ignored college.
//  S3  Student "Download Help" opened the admin page; students never saw their
//      complaints; session/semester were free text; complaints were missing
//      from My Requests; Exam Cell saw and decided every college's complaints.
//  S4  Transport pass: the applicant set the fee, the pass was Active at once,
//      and duplicates were allowed.
//  S6  Feedback: students saw every college's faculty and could rate anyone,
//      for any subject.
//  S7  "Institution" study material was visible and downloadable in every
//      college, and its notifications went to every college's students.
//  S8  /api/exams?sessionId= showed any session's papers (drafts, other
//      programmes, other colleges); the dashboard showed unpublished papers.
// Isolated database: dms_stusec_<pid>_<timestamp>.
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
const HodPermission = await model('HodPermission');
const DeanPermission = await model('DeanPermission');
const AuditLog = await model('AuditLog');
const AuthorityHandover = await model('AuthorityHandover');
const ExamCell = await model('ExamCell');
const ExamSession = await model('ExamSession');
const FeeComplaint = await model('FeeComplaint');
const AdmitCardCorrection = await model('AdmitCardCorrection');
const SupportRequest = await model('SupportRequest');
const DocumentComplaint = await model('DocumentComplaint');
const Bus = await model('Bus');
const TransportPass = await model('TransportPass');
const Subject = await model('Subject');
const TeachingAllocation = await model('TeachingAllocation');
const FacultySubject = await model('FacultySubject');
const Feedback = await model('Feedback');
const StudyMaterial = await model('StudyMaterial');
const Notification = await model('Notification');
const Exam = await model('Exam');
const { canAccessFile } = await import('../../src/controllers/fileController.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stusec_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};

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

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await AuthorityHandover.init();
  await TransportPass.init();
  // The college runs a transport desk: the service is switched on (it is off
  // by default, and a disabled service refuses pass requests, MA1).
  await (await model('Setting')).create({ key: 'global', services: { transport: true } });
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create([
    { courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'EC', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'BBA', name: 'BBA', schoolId: 'MGT', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'CSE-S2', name: 'S2', courseId: 'CSE' },
    { semesterId: 'ECE-S3', name: 'ECE S3', courseId: 'ECE' },
    { semesterId: 'CSEB-S3', name: 'B S3', courseId: 'CSEB' }
  ]);
  await ExamSession.create([
    { sessionId: 'EX-CSE3', name: 'CSE S3 End term', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE', status: 'Published' },
    { sessionId: 'EX-CSE3-DRAFT', name: 'CSE S3 draft', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE', status: 'Draft' },
    { sessionId: 'EX-ECE3', name: 'ECE S3 End term', academicYear: '2026-27', semesterId: 'ECE-S3', courseId: 'ECE', status: 'Published', schedulePublished: true },
    { sessionId: 'EX-B3', name: 'B End term', academicYear: '2026-27', semesterId: 'CSEB-S3', courseId: 'CSEB', status: 'Published', schedulePublished: true }
  ]);
  await ExamCell.create([
    { examCellId: 'EC-MAIN', name: 'Main Exam Cell', password, collegeId: 'MAIN' },
    { examCellId: 'EC-B', name: 'B Exam Cell', password, collegeId: 'COL-B' }
  ]);
  await Admin.create([
    { username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await Hod.create([{ hodId: 'HD-CSE', name: 'Hod CSE', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' }]);
  await Dean.create([{ deanId: 'DN-ENG', name: 'Dean ENG', password, schoolId: 'ENG', collegeId: 'MAIN' }]);
  const fac = (facultyId, departmentId, collegeId = 'MAIN') => ({ facultyId, name: `Prof ${facultyId}`, password, departmentId, schoolId: 'ENG', collegeId, accountStatus: 'Active' });
  await Faculty.create([
    { facultyId: 'F1', name: 'Prof', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' },
    fac('F2', 'ECE'), fac('F3', 'CSE'), fac('F4', 'CSE'), fac('F5', 'CSE'), fac('FL', 'CSE'), fac('FB', 'CSEB', 'COL-B')
  ]);
  await Subject.create([
    { subjectId: 'SUB-C3', name: 'Algorithms', semesterId: 'CSE-S3' },
    { subjectId: 'SUB-C3X', name: 'Networks', semesterId: 'CSE-S3' },
    { subjectId: 'SUB-E3', name: 'Signals', semesterId: 'ECE-S3' },
    { subjectId: 'SUB-B3', name: 'B Algorithms', semesterId: 'CSEB-S3' }
  ]);
  const alloc = (facultyId, subjectId, semesterId, extra = {}) => ({
    facultyId, subjectId, semesterId, courseId: semesterId.split('-')[0], collegeId: 'MAIN', section: 'A', status: 'Approved', ...extra
  });
  await TeachingAllocation.create([
    alloc('F1', 'SUB-C3', 'CSE-S3'),                                   // teaches S1/S2
    alloc('F2', 'SUB-E3', 'ECE-S3'),                                   // other programme
    alloc('F3', 'SUB-C3', 'CSE-S3', { status: 'Pending' }),            // not approved
    alloc('F4', 'SUB-C3X', 'CSE-S3', { section: 'B' }),                // other section
    alloc('F5', 'SUB-C3X', 'CSE-S3', { endDate: new Date('2020-01-01') }), // expired
    alloc('FB', 'SUB-C3', 'CSE-S3', { collegeId: 'COL-B' }),           // other college
    alloc('FB', 'SUB-B3', 'CSEB-S3', { courseId: 'CSEB', collegeId: 'COL-B' })
  ]);
  await FacultySubject.create([{ facultyId: 'FL', subjectId: 'SUB-C3X', semesterId: 'CSE-S3' }]); // legacy grant
  const inDays = (days) => new Date(Date.now() + days * 86400000);
  await Exam.create([
    { subjectId: 'SUB-C3', subjectName: 'Algorithms', date: inDays(20), sessionId: 'EX-CSE3', paperCode: 'P-PUB' },
    { subjectId: 'SUB-C3X', subjectName: 'Networks', date: inDays(21), sessionId: 'EX-CSE3-DRAFT', paperCode: 'P-DRAFT' },
    { subjectId: 'SUB-C3', subjectName: 'Algorithms', date: inDays(22), paperCode: 'P-LEGACY' },
    { subjectId: 'SUB-E3', subjectName: 'Signals', date: inDays(23), sessionId: 'EX-ECE3', paperCode: 'P-ECE' },
    { subjectId: 'SUB-B3', subjectName: 'B Algorithms', date: inDays(24), sessionId: 'EX-B3', paperCode: 'P-B' }
  ]);
  const material = (title, collegeId, fileUrl) => ({
    title, facultyId: 'ADM', kind: 'File', fileUrl, collegeId, published: true,
    audience: { scopeType: 'institution', sections: [], labGroups: [], rollnos: [], courseIds: [] }
  });
  await StudyMaterial.create([
    material('Main college handbook', 'MAIN', '/uploads/main-handbook.pdf'),
    material('College B handbook', 'COL-B', '/uploads/b-handbook.pdf')
  ]);
  await Student.create([
    { rollno: 'S1', name: 'Student', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'S2', name: 'Student Two', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'SB', name: 'Student B', password, courseId: 'CSEB', schoolId: 'ENGB', semesterId: 'CSEB-S3', section: 'A', collegeId: 'COL-B', enrolmentStatus: 'Active' }
  ]);
  await FeeComplaint.create([
    { reference: 'FC-S1', rollno: 'S1', type: 'Incorrect fee amount', description: 'Fee shown twice', status: 'Open' },
    { reference: 'FC-S2', rollno: 'S2', type: 'Incorrect fee amount', description: 'Other student fee', status: 'Open' },
    { reference: 'FC-SB', rollno: 'SB', type: 'Incorrect fee amount', description: 'College B fee', status: 'Open' }
  ]);
  await Bus.create([
    { busNo: 'B1', routeName: 'City loop', fee: 5000, status: 'Active' },
    { busNo: 'B2', routeName: 'Old route', fee: 3000, status: 'Inactive' }
  ]);
  await AdmitCardCorrection.create([
    { reference: 'AC-S1', rollno: 'S1', sessionId: 'EX-CSE3', field: 'Name', currentValue: 'Studnt', requestedValue: 'Student', status: 'Pending' }
  ]);
  await HodPermission.create([{ departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true }]);
  await DeanPermission.create([{ schoolId: 'ENG', view: true, review: true, approve: true, export: true }]);

  const audit = (reference, collegeId, schoolId, departmentId) => ({
    reference, collegeId, schoolId, departmentId, actor: 'X', role: 'admin', action: 'audit-probe',
    comment: `private ${reference}`, previousValues: { secret: reference }
  });
  await AuditLog.create([
    audit('AUD-CSE', 'MAIN', 'ENG', 'CSE'),
    audit('AUD-ECE', 'MAIN', 'ENG', 'ECE'),
    audit('AUD-MGT', 'MAIN', 'MGT', 'BBA'),
    audit('AUD-COLB', 'COL-B', 'ENGB', 'CSEB')
  ]);
  const handover = (key, collegeId, schoolId, departmentId) => ({ handoverKey: key, actingReference: key, collegeId, schoolId, departmentId, reason: 'probe' });
  await AuthorityHandover.create([
    handover('HO-CSE', 'MAIN', 'ENG', 'CSE'),
    handover('HO-ECE', 'MAIN', 'ENG', 'ECE'),
    handover('HO-MGT', 'MAIN', 'MGT', 'BBA'),
    handover('HO-COLB', 'COL-B', 'ENGB', 'CSEB')
  ]);

  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.adminB = await login('admin', 'ADMB');
  tokens.hod = await login('hod', 'HD-CSE');
  tokens.dean = await login('dean', 'DN-ENG');
  tokens.faculty = await login('faculty', 'F1');
  tokens.student = await login('student', 'S1');
  tokens.student2 = await login('student', 'S2');
  tokens.studentB = await login('student', 'SB');
  tokens.examMain = await login('examCell', 'EC-MAIN');
  tokens.examB = await login('examCell', 'EC-B');
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const auditRefs = (res) => res.data.filter((r) => r.action === 'audit-probe').map((r) => r.reference).sort();
const handoverRefs = (res) => res.data.map((r) => r.handoverKey).sort();

describe('S1 governance audit and handover history', () => {
  for (const who of ['student', 'faculty']) {
    test(`${who} is refused both histories`, async () => {
      const audit = await call('GET', '/api/authority/audit', { token: tokens[who] });
      assert.equal(audit.status, 403, audit.text);
      assert.doesNotMatch(audit.text, /AUD-|private/);
      const handover = await call('GET', '/api/authority/handover', { token: tokens[who] });
      assert.equal(handover.status, 403, handover.text);
      assert.doesNotMatch(handover.text, /HO-/);
    });
  }

  test('unauthenticated request is rejected', async () => {
    assert.equal((await call('GET', '/api/authority/audit')).status, 401);
  });

  test('admin sees own college only', async () => {
    const audit = await call('GET', '/api/authority/audit', { token: tokens.admin });
    assert.equal(audit.status, 200, audit.text);
    assert.deepEqual(auditRefs(audit), ['AUD-CSE', 'AUD-ECE', 'AUD-MGT']);
    const handover = await call('GET', '/api/authority/handover', { token: tokens.admin });
    assert.deepEqual(handoverRefs(handover), ['HO-CSE', 'HO-ECE', 'HO-MGT']);
    const other = await call('GET', '/api/authority/audit', { token: tokens.adminB });
    assert.deepEqual(auditRefs(other), ['AUD-COLB']);
  });

  test('HOD sees only own department', async () => {
    const audit = await call('GET', '/api/authority/audit', { token: tokens.hod });
    assert.equal(audit.status, 200, audit.text);
    assert.deepEqual(auditRefs(audit), ['AUD-CSE']);
    const handover = await call('GET', '/api/authority/handover', { token: tokens.hod });
    assert.equal(handover.status, 200, handover.text);
    assert.deepEqual(handoverRefs(handover), ['HO-CSE']);
  });

  test('Dean sees only own school', async () => {
    const audit = await call('GET', '/api/authority/audit', { token: tokens.dean });
    assert.equal(audit.status, 200, audit.text);
    assert.deepEqual(auditRefs(audit), ['AUD-CSE', 'AUD-ECE']);
    const handover = await call('GET', '/api/authority/handover', { token: tokens.dean });
    assert.deepEqual(handoverRefs(handover), ['HO-CSE', 'HO-ECE']);
  });
});

describe('S2 student support requests', () => {
  test('student sees own open requests tracked without an admin sync', async () => {
    assert.equal(await SupportRequest.countDocuments(), 0, 'nothing tracked yet');
    const res = await call('GET', '/api/support/mine', { token: tokens.student });
    assert.equal(res.status, 200, res.text);
    const refs = res.data.map((r) => r.sourceRef).sort();
    assert.deepEqual(refs, ['AC-S1', 'FC-S1']);
    assert.ok(res.data.every((r) => r.rollno === 'S1' && r.collegeId === 'MAIN'));
    assert.ok(res.data.every((r) => r.open === true && r.currentOwner));
    assert.equal(await SupportRequest.countDocuments({ rollno: { $ne: 'S1' } }), 0, 'only the caller is tracked');
    const again = await call('GET', '/api/support/mine', { token: tokens.student });
    assert.equal(again.data.length, 2, 'tracking is idempotent');
  });

  test('another college student is tracked under their own college', async () => {
    const res = await call('GET', '/api/support/mine', { token: tokens.studentB });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.data.map((r) => [r.sourceRef, r.collegeId]), [['FC-SB', 'COL-B']]);
  });

  test('student cannot use the admin queue', async () => {
    assert.equal((await call('GET', '/api/support/queue', { token: tokens.student })).status, 403);
    assert.equal((await call('POST', '/api/support/sync', { token: tokens.student })).status, 403);
  });

  test('admin sync and queue stay inside the admin college', async () => {
    const sync = await call('POST', '/api/support/sync', { token: tokens.admin });
    assert.equal(sync.status, 200, sync.text);
    const main = await call('GET', '/api/support/queue', { token: tokens.admin });
    assert.deepEqual(main.data.map((r) => r.sourceRef).sort(), ['AC-S1', 'FC-S1', 'FC-S2']);
    assert.ok(main.data.every((r) => r.collegeId === 'MAIN'));
    const other = await call('GET', '/api/support/queue', { token: tokens.adminB });
    assert.deepEqual(other.data.map((r) => r.sourceRef), ['FC-SB']);
  });

  test('admin cannot assign or forward another college request', async () => {
    const mainRow = await SupportRequest.findOne({ sourceRef: 'FC-S1' }).lean();
    const assign = await call('POST', `/api/support/${mainRow._id}/assign`, { token: tokens.adminB, json: { owner: 'Accounts' } });
    assert.equal(assign.status, 404, assign.text);
    const forward = await call('POST', `/api/support/${mainRow._id}/forward`, { token: tokens.adminB, json: { toOwner: 'Accounts' } });
    assert.equal(forward.status, 404, forward.text);
    assert.equal((await SupportRequest.findById(mainRow._id).lean()).status, 'Open');
    const own = await call('POST', `/api/support/${mainRow._id}/forward`, { token: tokens.admin, json: { toOwner: 'Accounts', note: 'Check ledger' } });
    assert.equal(own.status, 200, own.text);
    const mine = await call('GET', '/api/support/mine', { token: tokens.student });
    const row = mine.data.find((r) => r.sourceRef === 'FC-S1');
    assert.equal(row.displayStatus, 'Pending with Accounts');
    assert.ok(row.history.some((h) => h.action === 'Forwarded'));
  });
});

describe('S3 student document download complaints', () => {
  test('options list only own programme semesters and published sessions', async () => {
    const res = await call('GET', '/api/student/document-complaints/options', { token: tokens.student });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.currentSemesterId, 'CSE-S3');
    assert.deepEqual(res.data.semesters.map((s) => s.semesterId).sort(), ['CSE-S2', 'CSE-S3']);
    assert.deepEqual(res.data.sessions.map((s) => s.sessionId), ['EX-CSE3']);
  });

  test('invalid semester or session is rejected', async () => {
    const post = (json) => call('POST', '/api/student/document-complaints', { token: tokens.student, json });
    const base = { kind: 'admitCard', description: 'Download button gives a blank page' };
    assert.equal((await post({ ...base, semesterId: 'ECE-S3', sessionId: 'EX-ECE3' })).status, 400, 'other programme');
    assert.equal((await post({ ...base, semesterId: 'CSEB-S3', sessionId: 'EX-B3' })).status, 400, 'other college');
    assert.equal((await post({ ...base, semesterId: 'CSE-S3', sessionId: 'EX-CSE3-DRAFT' })).status, 400, 'draft session');
    assert.equal((await post({ ...base, semesterId: 'CSE-S3' })).status, 400, 'admit card needs a session');
    assert.equal((await post({ ...base, semesterId: 'CSE-S2', sessionId: 'EX-CSE3' })).status, 400, 'session of another semester');
    assert.equal(await DocumentComplaint.countDocuments(), 0);
  });

  test('valid complaint gets a reference, college and duplicate protection', async () => {
    const json = { kind: 'admitCard', semesterId: 'CSE-S3', sessionId: 'EX-CSE3', description: 'Download button gives a blank page' };
    const res = await call('POST', '/api/student/document-complaints', { token: tokens.student, json });
    assert.equal(res.status, 201, res.text);
    assert.match(res.data.referenceNo, /^DOC-/);
    assert.equal(res.data.collegeId, 'MAIN');
    const dup = await call('POST', '/api/student/document-complaints', { token: tokens.student, json });
    assert.equal(dup.status, 409, dup.text);
    assert.equal(dup.data.code, 'DUPLICATE_COMPLAINT');
    const b = await call('POST', '/api/student/document-complaints', {
      token: tokens.studentB, json: { kind: 'result', semesterId: 'CSEB-S3', description: 'Result PDF is empty for me' }
    });
    assert.equal(b.status, 201, b.text);
    assert.equal(b.data.collegeId, 'COL-B');
  });

  test('student sees own complaints only, and they appear in My Requests', async () => {
    const own = await call('GET', '/api/document-complaints', { token: tokens.student });
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(own.data.map((r) => r.rollno), ['S1']);
    const other = await call('GET', '/api/document-complaints', { token: tokens.student2 });
    assert.deepEqual(other.data, []);
    const requests = await call('GET', '/api/student/requests', { token: tokens.student });
    assert.equal(requests.status, 200, requests.text);
    const row = requests.data.find((r) => r.kind === 'document');
    assert.ok(row, 'document complaint listed in My Requests');
    assert.equal(row.status, 'pending');
    assert.equal(row.nextRole, 'Exam Cell');
  });

  test('Exam Cell sees and decides only its own college complaints', async () => {
    const main = await call('GET', '/api/document-complaints', { token: tokens.examMain });
    assert.deepEqual(main.data.map((r) => r.rollno), ['S1']);
    const other = await call('GET', '/api/document-complaints', { token: tokens.examB });
    assert.deepEqual(other.data.map((r) => r.rollno), ['SB']);
    const mainDoc = await DocumentComplaint.findOne({ rollno: 'S1' }).lean();
    const cross = await call('PUT', `/api/document-complaints/${mainDoc._id}/decide`, { token: tokens.examB, json: { status: 'Resolved', response: 'x' } });
    assert.equal(cross.status, 404, cross.text);
    assert.equal((await DocumentComplaint.findById(mainDoc._id).lean()).status, 'Open');
    const ok = await call('PUT', `/api/document-complaints/${mainDoc._id}/decide`, {
      token: tokens.examMain, json: { status: 'Resolved', response: 'Link reissued', verificationStatus: 'Verified' }
    });
    assert.equal(ok.status, 200, ok.text);
    const after = await call('GET', '/api/document-complaints', { token: tokens.student });
    assert.equal(after.data[0].status, 'Resolved');
    assert.equal(after.data[0].response, 'Link reissued');
  });

  test('faculty cannot list document complaints', async () => {
    assert.equal((await call('GET', '/api/document-complaints', { token: tokens.faculty })).status, 403);
  });
});

describe('S4 transport pass requests', () => {
  const future = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const apply = (token, json) => call('POST', '/api/transport/passes', { token, json });

  test('fee comes from the bus and the pass waits for approval', async () => {
    const res = await apply(tokens.student, { busNo: 'B1', endDate: future(90), fee: 0 });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.fee, 5000, 'applicant fee ignored');
    assert.equal(res.data.status, 'Pending');
  });

  test('duplicate, inactive bus and past dates are refused', async () => {
    const dup = await apply(tokens.student, { busNo: 'B1', endDate: future(60) });
    assert.equal(dup.status, 409, dup.text);
    assert.equal(dup.data.code, 'DUPLICATE_PASS');
    assert.equal((await apply(tokens.student2, { busNo: 'B2', endDate: future(60) })).status, 400, 'inactive bus');
    assert.equal((await apply(tokens.student2, { busNo: 'B1', endDate: '2020-01-01' })).status, 400, 'past date');
    assert.equal(await TransportPass.countDocuments({ memberId: 'S2' }), 0);
  });

  test('concurrent requests create exactly one pending pass', async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => apply(tokens.student2, { busNo: 'B1', endDate: future(30) })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409]);
    assert.equal(await TransportPass.countDocuments({ memberId: 'S2', status: 'Pending' }), 1);
  });

  test('student cannot approve; office approves and transitions are enforced', async () => {
    const pass = await TransportPass.findOne({ memberId: 'S1' }).lean();
    const self = await call('PUT', `/api/transport/passes/${pass._id}`, { token: tokens.student, json: { status: 'Active' } });
    assert.equal(self.status, 403, self.text);
    const skip = await call('PUT', `/api/transport/passes/${pass._id}`, { token: tokens.admin, json: { status: 'Expired' } });
    assert.equal(skip.status, 409, skip.text);
    const ok = await call('PUT', `/api/transport/passes/${pass._id}`, { token: tokens.admin, json: { status: 'Active' } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.data.status, 'Active');
    assert.equal(ok.data.decidedBy, 'ADM');
    const back = await call('PUT', `/api/transport/passes/${pass._id}`, { token: tokens.admin, json: { status: 'Pending' } });
    assert.equal(back.status, 409, back.text);
    const negative = await call('PUT', `/api/transport/passes/${pass._id}`, { token: tokens.admin, json: { fee: -5 } });
    assert.equal(negative.status, 400, negative.text);
    const again = await apply(tokens.student, { busNo: 'B1', endDate: future(120) });
    assert.equal(again.status, 409, 'an active pass blocks a new request');
  });

  test('a rejected request can be made again', async () => {
    const pass = await TransportPass.findOne({ memberId: 'S2', status: 'Pending' }).lean();
    const rejected = await call('PUT', `/api/transport/passes/${pass._id}`, { token: tokens.admin, json: { status: 'Rejected', remark: 'Route full' } });
    assert.equal(rejected.status, 200, rejected.text);
    const mine = await call('GET', '/api/transport/passes', { token: tokens.student2 });
    assert.equal(mine.data[0].remark, 'Route full');
    const reapply = await apply(tokens.student2, { busNo: 'B1', endDate: future(30) });
    assert.equal(reapply.status, 201, reapply.text);
  });
});

describe('S6 feedback only for the student\'s own teachers', () => {
  const rate = (token, json) => call('POST', '/api/feedback', {
    token, json: { teaching: 4, clarity: 4, punctuality: 5, communication: 4, ...json }
  });

  test('faculty list shows only approved, current teachers of the student, in the student\'s college', async () => {
    const res = await call('GET', '/api/feedback/faculty-list', { token: tokens.student });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.data.map((f) => f.facultyId).sort(), ['F1', 'FL']);
    assert.deepEqual(res.data.find((f) => f.facultyId === 'F1').subjects.map((x) => x.subjectId), ['SUB-C3']);
    const b = await call('GET', '/api/feedback/faculty-list', { token: tokens.studentB });
    assert.deepEqual(b.data.map((f) => f.facultyId), ['FB']);
    assert.deepEqual(b.data[0].subjects.map((x) => x.subjectId), ['SUB-B3'], 'college B subjects only');
  });

  test('student cannot rate faculty who do not teach them', async () => {
    for (const facultyId of ['F2', 'F3', 'F4', 'F5', 'FB', 'NOPE']) {
      const res = await rate(tokens.student, { facultyId });
      assert.equal(res.status, 403, `${facultyId}: ${res.text}`);
      assert.equal(res.data.code, 'NOT_YOUR_TEACHER');
    }
    assert.equal((await rate(tokens.studentB, { facultyId: 'F1' })).status, 403, 'other college');
    assert.equal(await Feedback.countDocuments({}), 0);
  });

  test('subject must be one the faculty teaches the student; own teacher can be rated', async () => {
    const wrong = await rate(tokens.student, { facultyId: 'F1', subjectId: 'SUB-C3X' });
    assert.equal(wrong.status, 400, wrong.text);
    assert.equal(wrong.data.code, 'SUBJECT_MISMATCH');
    const ok = await rate(tokens.student, { facultyId: 'F1', subjectId: 'SUB-C3' });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.data.facultyName, 'Prof');
    const general = await rate(tokens.student, { facultyId: 'FL' });
    assert.equal(general.status, 201, general.text);
    assert.equal(await Feedback.countDocuments({}), 2);
  });
});

describe('S7 institution study material stays in its college', () => {
  test('list shows only own college institution material', async () => {
    const main = await call('GET', '/api/materials', { token: tokens.student });
    assert.equal(main.status, 200, main.text);
    const mainTitles = main.data.map((m) => m.title);
    assert.ok(mainTitles.includes('Main college handbook'));
    assert.ok(!mainTitles.includes('College B handbook'), 'college B material leaked to MAIN');
    const b = await call('GET', '/api/materials', { token: tokens.studentB });
    const bTitles = b.data.map((m) => m.title);
    assert.ok(bTitles.includes('College B handbook'));
    assert.ok(!bTitles.includes('Main college handbook'), 'MAIN material leaked to college B');
  });

  test('file download follows the same college rule', async () => {
    const sb = { role: 'student', identifier: 'SB', collegeId: 'COL-B' };
    const s1 = { role: 'student', identifier: 'S1', collegeId: 'MAIN' };
    assert.equal(await canAccessFile(sb, '/uploads/main-handbook.pdf'), false);
    assert.equal(await canAccessFile(s1, '/uploads/b-handbook.pdf'), false);
    assert.equal(await canAccessFile(sb, '/uploads/b-handbook.pdf'), true);
    assert.equal(await canAccessFile(s1, '/uploads/main-handbook.pdf'), true);
  });

  test('institution material reaches only its own college when published', async () => {
    // Created as a draft, then published: publishing is the step that resolves
    // and notifies the audience.
    const form = new FormData();
    form.set('title', 'B college calendar');
    form.set('kind', 'Link');
    form.set('linkUrl', 'https://example.org/calendar');
    form.set('audienceScope', 'institution');
    form.set('published', 'false');
    const res = await fetch(`${base}/api/materials`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.adminB}` }, body: form });
    const text = await res.text();
    assert.equal(res.status, 201, text);
    const created = JSON.parse(text);
    assert.equal(created.collegeId, 'COL-B');
    assert.equal(created.eligibleCount, 1, 'only college B students are eligible');
    const published = await call('PUT', `/api/materials/${created._id}/publish`, {
      token: tokens.adminB, json: { published: true, audienceScope: 'institution' }
    });
    assert.equal(published.status, 200, published.text);
    assert.equal(published.data.eligibleCount, 1);
    const recipients = await Notification.distinct('recipient', { recordId: String(created._id) });
    assert.deepEqual(recipients, ['SB']);
    const main = await call('GET', '/api/materials', { token: tokens.student });
    assert.ok(!main.data.some((m) => m.title === 'B college calendar'));
    const b = await call('GET', '/api/materials', { token: tokens.studentB });
    assert.ok(b.data.some((m) => m.title === 'B college calendar'));
  });
});

describe('S8 exam date sheet shows only published papers of the student\'s own sessions', () => {
  const codes = (res) => res.data.map((e) => e.paperCode).sort();
  const exams = (token, query = '') => call('GET', `/api/exams${query}`, { token });

  test('unpublished, draft, other-programme and other-college sessions are hidden', async () => {
    const own = await exams(tokens.student);
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(codes(own), ['P-LEGACY'], 'date sheet of EX-CSE3 is not published yet');
    for (const sessionId of ['EX-CSE3', 'EX-CSE3-DRAFT', 'EX-ECE3', 'EX-B3', 'NOPE']) {
      const res = await exams(tokens.student, `?sessionId=${sessionId}`);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.data, [], `${sessionId} must not be visible`);
    }
    const dash = await call('GET', '/api/dashboard/student', { token: tokens.student });
    assert.equal(dash.status, 200, dash.text);
    assert.deepEqual(dash.data.exams.items.map((e) => e.paperCode), ['P-LEGACY']);
    assert.notEqual(dash.data.admit.sessionId, 'EX-CSE3-DRAFT', 'draft session on dashboard');
    assert.equal(dash.data.admit.papers, 0, 'papers counted before the date sheet is published');
  });

  test('after the date sheet is published the student sees it, still not the draft', async () => {
    await ExamSession.updateOne({ sessionId: 'EX-CSE3' }, { $set: { schedulePublished: true } });
    assert.deepEqual(codes(await exams(tokens.student)), ['P-LEGACY', 'P-PUB']);
    assert.deepEqual(codes(await exams(tokens.student, '?sessionId=EX-CSE3')), ['P-PUB']);
    assert.deepEqual((await exams(tokens.student, '?sessionId=EX-CSE3-DRAFT')).data, []);
    assert.deepEqual((await exams(tokens.studentB, '?sessionId=EX-CSE3')).data, [], 'other college');
    assert.deepEqual(codes(await exams(tokens.studentB, '?sessionId=EX-B3')), ['P-B']);
    const dash = await call('GET', '/api/dashboard/student', { token: tokens.student });
    assert.deepEqual(dash.data.exams.items.map((e) => e.paperCode), ['P-PUB', 'P-LEGACY']);
    assert.equal(dash.data.admit.sessionId, 'EX-CSE3');
    assert.equal(dash.data.admit.papers, 1);
  });

  test('staff still read any session for planning', async () => {
    assert.deepEqual(codes(await exams(tokens.admin, '?sessionId=EX-CSE3-DRAFT')), ['P-DRAFT']);
  });
});

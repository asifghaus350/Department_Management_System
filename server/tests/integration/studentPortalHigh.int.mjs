// Student portal High issues from the second audit (Student_Portal_Issue_List.md,
// section "Second audit").
//  HA1  GET /api/marks gave a student unpublished, withheld and pre-publication
//       marks straight from the Marks collection.
//  HA2  Support desk "decide" had no status check: a closed request could be
//       decided again (a second refund), module decisions were overwritten,
//       an approved profile correction never reached the record, and an
//       approved revaluation had no marks and locked the Exam Cell out.
//  HA3  Leave, profile correction, fee complaint, feedback and project
//       submission had no college: staff of any college could see and decide.
// Isolated database: dms_stuhigh_<pid>_<timestamp>.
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
const Faculty = await model('Faculty');
const ExamCell = await model('ExamCell');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Setting = await model('Setting');
const Marks = await model('Marks');
const ResultPublication = await model('ResultPublication');
const SupportRequest = await model('SupportRequest');
const ProfileChangeRequest = await model('ProfileChangeRequest');
const FeeComplaint = await model('FeeComplaint');
const FeeAdjustment = await model('FeeAdjustment');
const AdmitCardCorrection = await model('AdmitCardCorrection');
const RevaluationRequest = await model('RevaluationRequest');
const LeaveRequest = await model('LeaveRequest');
const Feedback = await model('Feedback');
const Notification = await model('Notification');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stuhigh_${process.pid}_${Date.now()}`;
let server;
let base;
const t = {};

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

// The support row tracked for a source request (S1 opening their support page
// tracks their open requests).
async function supportRowFor(sourceRef) {
  await call('GET', '/api/support/mine', { token: t.s1 });
  const row = await SupportRequest.findOne({ sourceRef: String(sourceRef) }).lean();
  assert.ok(row, `support row for ${sourceRef}`);
  return String(row._id);
}
const decide = (token, id, json) => call('POST', `/api/support/${id}/decide`, { token, json });

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', services: { projects: true } });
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
    { username: 'ACC', name: 'Accounts', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await Hod.create({ hodId: 'HD1', name: 'Hod CSE', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' });
  await Faculty.create([
    { facultyId: 'FB1', name: 'Guide B', password, departmentId: 'CSEB', schoolId: 'ENGB', collegeId: 'COL-B' },
    { facultyId: 'FB2', name: 'Other B', password, departmentId: 'CSEB', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Cell', password, collegeId: 'MAIN' });
  await Student.create([
    { rollno: 'S1', name: 'Student One', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'SB', name: 'Student B', password, courseId: 'CSEB', schoolId: 'ENGB', semesterId: 'CSEB-S3', section: 'A', collegeId: 'COL-B', enrolmentStatus: 'Active' }
  ]);

  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  t.admin = await login('admin', 'ADM');
  t.adminB = await login('admin', 'ADMB');
  t.hod = await login('hod', 'HD1');
  t.ec = await login('examCell', 'EC1');
  t.s1 = await login('student', 'S1');
  t.sb = await login('student', 'SB');
  t.fb1 = await login('faculty', 'FB1');
  t.fb2 = await login('faculty', 'FB2');
  const granted = await call('POST', '/api/admin/authority/fees', {
    token: t.admin, json: { identifier: 'ACC', name: 'Accounts', appointmentRef: 'APPT-ACC-HIGH' }
  });
  assert.equal(granted.status, 200, granted.text);
  t.accounts = await login('admin', 'ACC');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('HA1 student marks', () => {
  test('only published, non-withheld results reach the student', async () => {
    // Raw marks that are not published (and differ from what will be published).
    await Marks.collection.insertMany([
      { rollno: 'S1', subjectId: 'DBMS', semesterId: 'CSE-S3', totalMarks: 99, grade: 'O', status: 'Complete', external: 60 },
      { rollno: 'S1', subjectId: 'OS', semesterId: 'CSE-S3', totalMarks: 30, grade: 'F', status: 'Withheld' },
      { rollno: 'S1', subjectId: 'CN', semesterId: 'CSE-S3', totalMarks: 45, status: 'Pending Internal' }
    ]);
    const before = await call('GET', '/api/marks', { token: t.s1 });
    assert.equal(before.status, 200, before.text);
    assert.deepEqual(before.data, [], 'nothing before publication');
    // Another student's rollno is ignored either way.
    assert.deepEqual((await call('GET', '/api/marks?rollno=SB', { token: t.s1 })).data, []);

    await ResultPublication.create({
      semesterId: 'CSE-S3', scope: 'final', published: true, publishedBy: 'EC1',
      rows: [
        { rollno: 'S1', subjectId: 'DBMS', internalTotal: 22, externalMarks: 50, totalMarks: 72, maxMarks: 100, percentage: 72, grade: 'B+', status: 'Published' },
        { rollno: 'S1', subjectId: 'OS', totalMarks: 30, maxMarks: 100, status: 'Withheld' },
        { rollno: 'S1', subjectId: 'CN', internalTotal: 20, maxMarks: 100, status: 'Published' },
        { rollno: 'SB', subjectId: 'DBMS', externalMarks: 10, totalMarks: 10, maxMarks: 100, status: 'Published' }
      ]
    });
    const after = await call('GET', '/api/marks', { token: t.s1 });
    assert.equal(after.status, 200);
    assert.equal(after.data.length, 1, JSON.stringify(after.data));
    assert.equal(after.data[0].subjectId, 'DBMS');
    assert.equal(after.data[0].totalMarks, 72, 'the published value, not the raw 99');
    assert.equal(after.data[0].grade, 'B+');
    assert.ok(!('external' in after.data[0]) && !('internal' in after.data[0]));

    await ResultPublication.updateOne({ semesterId: 'CSE-S3' }, { $set: { published: false } });
    assert.deepEqual((await call('GET', '/api/marks', { token: t.s1 })).data, [], 'unpublished again');
    // Staff still get the raw marks.
    const staff = await call('GET', '/api/marks?rollno=S1', { token: t.admin });
    assert.equal(staff.status, 200);
    assert.ok(staff.data.some((r) => r.grade === 'O'));
  });
});

describe('HA2 support desk decisions', () => {
  test('a fee complaint is decided once and refunded once', async () => {
    const fc = await FeeComplaint.create({ reference: 'FC-HA2-1', collegeId: 'MAIN', rollno: 'S1', semesterId: 'CSE-S3', type: 'Incorrect fee amount', description: 'Charged twice for tuition', status: 'Open' });
    const id = await supportRowFor(fc.reference);
    const body = { decision: 'Approved', response: 'Refund approved', amount: 500, adjustmentType: 'Refund' };
    const first = await decide(t.accounts, id, body);
    assert.equal(first.status, 200, first.text);
    const second = await decide(t.accounts, id, body);
    assert.equal(second.status, 409, second.text);
    assert.equal(second.data.code, 'ALREADY_DECIDED');
    const [a, b] = await Promise.all([decide(t.accounts, id, body), decide(t.accounts, id, body)]);
    assert.deepEqual([a.status, b.status], [409, 409]);
    assert.equal(await FeeAdjustment.countDocuments({ rollno: 'S1', type: 'Refund' }), 1, 'one refund only');
  });

  test('a decision already taken by Accounts is not overwritten and moves no money', async () => {
    const fc = await FeeComplaint.create({ reference: 'FC-HA2-2', collegeId: 'MAIN', rollno: 'S1', semesterId: 'CSE-S3', type: 'Incorrect fee amount', description: 'Late fine charged wrongly', status: 'Open' });
    const id = await supportRowFor(fc.reference);
    // Accounts closes it in its own module first.
    const own = await call('PUT', `/api/fees/complaints/${fc._id}`, { token: t.admin, json: { status: 'Rejected', response: 'Fine was correct' } });
    assert.equal(own.status, 200, own.text);
    const res = await decide(t.accounts, id, { decision: 'Approved', response: 'Approve', amount: 300, adjustmentType: 'Concession' });
    assert.equal(res.status, 200, res.text);
    const after = await FeeComplaint.findById(fc._id).lean();
    assert.equal(after.status, 'Rejected');
    assert.equal(after.response, 'Fine was correct');
    assert.equal(await FeeAdjustment.countDocuments({ rollno: 'S1', type: 'Concession' }), 0);
  });

  test('an approved profile correction is written to the student record', async () => {
    const pcr = await ProfileChangeRequest.create({
      reference: 'PCR-HA2', collegeId: 'MAIN', userId: (await Student.findOne({ rollno: 'S1' }))._id, role: 'student', identifier: 'S1',
      name: 'Student One', departmentId: 'CSE', schoolId: 'ENG', field: 'name', currentValue: 'Student One', requestedValue: 'Student One Kumar', reason: 'Spelling', status: 'pending'
    });
    const id = await supportRowFor(pcr.reference);
    const res = await decide(t.hod, id, { decision: 'Approved', response: 'Name corrected' });
    assert.equal(res.status, 200, res.text);
    assert.equal((await ProfileChangeRequest.findById(pcr._id).lean()).status, 'approved');
    assert.equal((await Student.findOne({ rollno: 'S1' }).lean()).name, 'Student One Kumar');
  });

  test('a revaluation cannot be approved without marks; it can be rejected', async () => {
    const rv = await RevaluationRequest.create({ rollno: 'S1', subjectId: 'DBMS', sessionId: 'CSE-S3', reason: 'Recount please', status: 'Pending' });
    const id = await supportRowFor(rv._id);
    const approve = await decide(t.hod, id, { decision: 'Approved', response: 'ok' });
    assert.equal(approve.status, 409, approve.text);
    assert.equal(approve.data.code, 'USE_EXAM_CELL_REVIEW');
    assert.equal((await RevaluationRequest.findById(rv._id).lean()).status, 'Pending', 'untouched');
    assert.equal((await SupportRequest.findById(id).lean()).status, 'Open', 'support row still open');
    const reject = await decide(t.hod, id, { decision: 'Rejected', response: 'Totals verified' });
    assert.equal(reject.status, 200, reject.text);
    assert.equal((await RevaluationRequest.findById(rv._id).lean()).status, 'Rejected');
    assert.ok(await Notification.exists({ recipient: 'S1', title: 'Revaluation request not accepted' }));
  });

  test('an admit-card correction decided here follows the Exam Cell path', async () => {
    const adc = await AdmitCardCorrection.create({ rollno: 'S1', name: 'Student One', sessionId: 'EX-1', reference: 'ADC-HA2', field: 'Name', currentValue: 'Student One', requestedValue: 'Student One Kumar', reason: 'Name mismatch', status: 'Pending' });
    const id = await supportRowFor(adc.reference);
    const res = await decide(t.ec, id, { decision: 'Approved', response: 'Corrected' });
    assert.equal(res.status, 200, res.text);
    assert.equal((await AdmitCardCorrection.findById(adc._id).lean()).status, 'Approved');
    assert.ok(await Notification.exists({ recipient: 'S1', title: 'Admit card correction approved' }), 'student told');
  });
});

describe('HA3 college isolation of student requests', () => {
  test('leave: another college neither lists nor decides it', async () => {
    const res = await call('POST', '/api/leave-requests', { token: t.sb, json: { type: 'Leave', fromDate: '2027-01-10', toDate: '2027-01-11', reason: 'Family function' } });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.collegeId, 'COL-B');
    const mainList = await call('GET', '/api/leave-requests?scope=review', { token: t.admin });
    assert.ok(!mainList.data.some((r) => r._id === res.data._id));
    assert.equal((await call('PUT', `/api/leave-requests/${res.data._id}/review`, { token: t.admin, json: { status: 'Approved' } })).status, 404);
    assert.equal((await LeaveRequest.findById(res.data._id).lean()).status, 'Pending');
    const bList = await call('GET', '/api/leave-requests?scope=review', { token: t.adminB });
    assert.ok(bList.data.some((r) => r._id === res.data._id));
    assert.equal((await call('PUT', `/api/leave-requests/${res.data._id}/review`, { token: t.adminB, json: { status: 'Approved' } })).status, 200);
  });

  test('profile correction: another college neither lists nor approves it', async () => {
    const sb = await Student.findOne({ rollno: 'SB' });
    const pcr = await ProfileChangeRequest.create({
      reference: 'PCR-B', collegeId: 'COL-B', userId: sb._id, role: 'student', identifier: 'SB', name: 'Student B',
      departmentId: 'CSEB', schoolId: 'ENGB', field: 'name', currentValue: 'Student B', requestedValue: 'Hijacked', reason: 'test', status: 'pending'
    });
    const list = await call('GET', '/api/profile-requests/all', { token: t.admin });
    assert.ok(!list.data.some((r) => r._id === String(pcr._id)));
    const review = await call('PUT', `/api/profile-requests/${pcr._id}/review`, { token: t.admin, json: { status: 'approved' } });
    assert.equal(review.status, 404);
    assert.equal((await Student.findById(sb._id).lean()).name, 'Student B', 'name unchanged');
    assert.ok((await call('GET', '/api/profile-requests/all', { token: t.adminB })).data.some((r) => r._id === String(pcr._id)));
  });

  test('an older request without a college belongs to its person\'s college, not to MAIN', async () => {
    const sb = await Student.findOne({ rollno: 'SB' }).lean();
    // Saved before requests stored a college (no collegeId field at all).
    const { insertedId } = await ProfileChangeRequest.collection.insertOne({
      reference: 'PCR-LEGACY-B', userId: sb._id, role: 'student', identifier: 'SB', name: 'Student B',
      field: 'name', currentValue: 'Student B', requestedValue: 'Student Bee', reason: 'old', status: 'pending',
      documents: [], createdAt: new Date(), updatedAt: new Date()
    });
    const has = (res) => res.data.some((r) => String(r._id) === String(insertedId));
    assert.ok(has(await call('GET', '/api/profile-requests/all', { token: t.adminB })), 'its own college still sees it');
    assert.ok(!has(await call('GET', '/api/profile-requests/all', { token: t.admin })), 'MAIN does not');
    assert.ok(!has(await call('GET', '/api/admin/enrolments/profile-corrections', { token: t.admin })), 'enrolment list is scoped too');
    assert.ok(has(await call('GET', '/api/admin/enrolments/profile-corrections', { token: t.adminB })));
    const verify = await call('POST', `/api/admin/enrolments/profile-corrections/${insertedId}/verify`, { token: t.admin, json: { note: 'x' } });
    assert.equal(verify.status, 404);
  });

  test('fee complaint: stamped with the student college and kept to it', async () => {
    const res = await call('POST', '/api/fees/complaints', { token: t.sb, json: { type: 'Incorrect fee amount', description: 'Hostel fee added by mistake' } });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.collegeId, 'COL-B');
    assert.ok(!(await call('GET', '/api/fees/complaints', { token: t.admin })).data.some((r) => r._id === res.data._id));
    const respond = await call('PUT', `/api/fees/complaints/${res.data._id}`, { token: t.admin, json: { status: 'Resolved', response: 'Fixed' } });
    assert.equal(respond.status, 404);
    assert.equal((await FeeComplaint.findById(res.data._id).lean()).status, 'Open');
    assert.ok((await call('GET', '/api/fees/complaints', { token: t.adminB })).data.some((r) => r._id === res.data._id));
  });

  test('feedback: another college does not see it', async () => {
    await Feedback.create({ studentRollno: 'SB', studentName: 'Student B', facultyId: 'FB1', facultyName: 'Guide B', collegeId: 'COL-B', teaching: 4, clarity: 4, punctuality: 4, communication: 4 });
    const main = await call('GET', '/api/feedback', { token: t.admin });
    assert.equal(main.status, 200);
    assert.ok(!main.data.some((r) => r.studentRollno === 'SB'));
    assert.ok((await call('GET', '/api/feedback', { token: t.adminB })).data.some((r) => r.studentRollno === 'SB'));
  });

  test('project: listed, edited and reviewed only in its college, and by its guide', async () => {
    const saved = await call('POST', '/api/admin/projects', {
      token: t.adminB, json: { projectId: 'PRJ-B1', title: 'Smart campus', team: ['SB'], guideId: 'FB1', milestones: [{ title: 'Synopsis' }] }
    });
    assert.equal(saved.status, 201, saved.text);
    assert.equal(saved.data.collegeId, 'COL-B');
    // A team from another college is refused.
    const foreign = await call('POST', '/api/admin/projects', { token: t.adminB, json: { projectId: 'PRJ-B2', title: 'X', team: ['S1'] } });
    assert.equal(foreign.status, 400, foreign.text);
    assert.ok(!(await call('GET', '/api/admin/projects', { token: t.admin })).data.some((p) => p.projectId === 'PRJ-B1'));
    assert.equal((await call('PUT', `/api/admin/projects/${saved.data._id}`, { token: t.admin, json: { projectId: 'PRJ-B1', title: 'Taken over' } })).status, 404);
    // The same project ID cannot be claimed by another college.
    assert.equal((await call('POST', '/api/admin/projects', { token: t.admin, json: { projectId: 'PRJ-B1', title: 'Clash' } })).status, 409);

    const form = new FormData();
    form.set('milestoneTitle', 'Synopsis');
    form.set('note', 'First draft');
    const sub = await call('POST', '/api/student/projects/PRJ-B1/submissions', { token: t.sb, form });
    assert.equal(sub.status, 201, sub.text);
    assert.equal(sub.data.collegeId, 'COL-B');
    const review = (token) => call('PUT', `/api/admin/projects/submissions/${sub.data._id}/review`, { token, json: { feedback: 'Good', status: 'Reviewed' } });
    assert.equal((await review(t.admin)).status, 404, 'other college admin');
    assert.equal((await review(t.hod)).status, 404, 'other college HOD');
    assert.equal((await review(t.fb2)).status, 404, 'not the guide');
    const ok = await review(t.fb1);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.data.status, 'Reviewed');
  });
});

// Final acceptance scenarios (feature 9): HOD handover with effective date,
// duplicate-safe CSV import, section transfer with historical attendance,
// role-only API restrictions, college isolation and complaint→Accounts flow.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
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
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: ProfileChangeRequest } = await import('../../src/models/ProfileChangeRequest.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');
const { default: FeeComplaint } = await import('../../src/models/FeeComplaint.js');
const { default: FeeAdjustment } = await import('../../src/models/FeeAdjustment.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: SupportRequest } = await import('../../src/models/SupportRequest.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_final_accept_${Date.now()}`;
let server;
let base;
const t = {};
const ids = {};
const SEM = 'CSE-S3';
const today = () => new Date().toISOString().slice(0, 10);

async function call(method, url, { token, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (raw !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(raw); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}
async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { raw: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const p = await bcrypt.hash('pass1234', 4);
  await Admin.create([
    { username: 'ADMIN-A', name: 'College A Admin', password: p, collegeId: 'COL-A' },
    { username: 'ADMIN-B', name: 'College B Admin', password: p, collegeId: 'COL-B' },
    { username: 'EXAM-STAFF', name: 'Exam Staff', password: p, collegeId: 'COL-A' },
    { username: 'ACC-STAR', name: 'Accounts Staff', password: p, collegeId: 'COL-A' }
  ]);
  await Hod.create([
    { hodId: 'HD-OLD', name: 'Old HOD', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'COL-A' },
    { hodId: 'HD-NEW', name: 'New HOD', password: p, departmentId: 'UNASSIGNED', schoolId: 'ENG', collegeId: 'COL-A' }
  ]);
  await Faculty.create([
    { facultyId: 'FT-OLD', name: 'Old HOD Faculty', password: p, departmentId: 'CSE', collegeId: 'COL-A' },
    { facultyId: 'FT1', name: 'Faculty B', password: p, departmentId: 'CSE', collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'A-1', name: 'Student A1', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', collegeId: 'COL-A' },
    { rollno: 'B-1', name: 'Student B1', password: p, courseId: 'CSE', semesterId: SEM, section: 'B', labGroup: 'B1', collegeId: 'COL-B', photo: `/uploads/${dbName}-b.png` }
  ]);
  fs.writeFileSync(path.join(uploadDir, `${dbName}-b.png`), 'png');
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'COL-A' },
    { courseId: 'CSEB', name: 'Computer Science B', schoolId: 'ENG', collegeId: 'COL-B' }
  ]);
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE' });
  await Subject.create({ subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory', credits: 4, status: 'Active' });
  await FacultySubject.create({ facultyId: 'FT-OLD', subjectId: 'DBMS', semesterId: SEM, courseId: 'CSE' });
  await TeachingAllocation.create({
    facultyId: 'FT-OLD', facultyName: 'Old HOD Faculty', courseId: 'CSE', semesterId: SEM,
    subjectId: 'DBMS', section: 'A', status: 'Approved', startDate: new Date(Date.now() - 30 * 864e5), approvedBy: 'HD-OLD'
  });
  await AuditLog.create({
    collegeId: 'COL-A', actor: 'HD-OLD', role: 'hod', action: 'allocation-approved',
    entityType: 'TeachingAllocation', entityId: 'DBMS', decisionBy: 'HD-OLD', at: new Date(Date.now() - 10 * 864e5)
  });
  await Timetable.create([
    { semesterId: SEM, collegeId: 'COL-A', courseId: 'CSE', subjectId: 'DBMS', day: 'MONDAY', time: '10:00 AM - 11:00 AM', roomno: '204', section: 'A', status: 'Approved', publishedAt: new Date() },
    { semesterId: SEM, collegeId: 'COL-A', courseId: 'CSE', subjectId: 'DBMS', day: 'TUESDAY', time: '11:00 AM - 12:00 PM', roomno: '305', section: 'B', status: 'Approved', publishedAt: new Date() }
  ]);
  await Attendance.create({
    facultyId: 'FT1', rollno: 'A-1', semesterId: SEM, section: 'A', subjectId: 'DBMS',
    attendanceDate: new Date(Date.now() - 864e5), status: 'Present'
  });
  await FeeStructure.create({ courseId: 'CSE', semesterId: SEM, heads: [{ name: 'Tuition', amount: 10000 }], dueDate: new Date(Date.now() + 30 * 864e5) });
  await ExamSession.create({
    sessionId: 'EXM-A', name: 'Odd Semester', academicYear: '2026-27', semesterId: SEM, courseId: 'CSE',
    schedulePublished: true, admitReleaseDate: new Date(Date.now() - 864e5), status: 'Published', active: true
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  t.adminA = await login('admin', 'ADMIN-A');
  t.adminB = await login('admin', 'ADMIN-B');
  t.oldHod = await login('hod', 'HD-OLD');
  t.facultyOld = await login('faculty', 'FT-OLD');
  t.student = await login('student', 'A-1');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(path.join(uploadDir, `${dbName}-b.png`), { force: true });
});

describe('Final acceptance scenarios', () => {
  test('HOD sees profile corrections from their college and department', async () => {
    const students = await Student.find({ rollno: { $in: ['A-1', 'B-1'] } }).lean();
    await ProfileChangeRequest.create(students.map((student) => ({
      userId: student._id, role: 'student', identifier: student.rollno,
      departmentId: student.courseId, field: 'name', requestedValue: `${student.name} Corrected`
    })));
    const response = await call('GET', '/api/hod/requests', { token: t.oldHod });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.deepEqual(response.data.profiles.map((request) => request.identifier), ['A-1']);
  });

  test('1. HOD handover from effective date closes old approval access, keeps past approval name and faculty work', async () => {
    const changed = await call('POST', '/api/admin/hod-change', {
      token: t.adminA,
      raw: {
        departmentId: 'CSE', outgoingHodId: 'HD-OLD', incomingHodId: 'HD-NEW',
        effectiveDate: new Date(Date.now() - 864e5).toISOString(),
        authorityRef: 'HOD-APPT-2026-7', approvedBy: 'College Admin', note: 'Annual handover'
      }
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    assert.equal((await call('GET', '/api/hod/overview', { token: t.oldHod })).status, 403);
    assert.equal((await call('GET', '/api/hod/overview', { token: await login('hod', 'HD-NEW') })).status, 200);
    const past = await AuditLog.findOne({ action: 'allocation-approved', entityId: 'DBMS' }).lean();
    assert.equal(past.actor, 'HD-OLD');
    const facultySubjects = await call('GET', '/api/marks/subjects', { token: t.facultyOld });
    assert.ok(facultySubjects.data.some((s) => s.subjectId === 'DBMS'));
    const allocation = await TeachingAllocation.findOne({ facultyId: 'FT-OLD', subjectId: 'DBMS' }).lean();
    assert.equal(allocation.status, 'Approved');
  });

  test('2. CSV imported twice: valid rows saved once, invalid reasons shown, no duplicate enrolments', async () => {
    const rows = [
      { row: 1, rollno: 'CSV-1', name: 'CSV Student', courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1' },
      { row: 2, rollno: '', name: 'Bad Row', courseId: 'CSE', semesterId: SEM },
      { row: 3, rollno: 'CSV-1', name: 'Duplicate In File', courseId: 'CSE', semesterId: SEM }
    ];
    const first = await call('POST', '/api/admin/enrolments/import', { token: t.adminA, raw: { rows, fileName: 'list.csv' } });
    assert.equal(first.data.created, 1, JSON.stringify(first.data));
    assert.deepEqual(first.data.rejectedDetails.map((r) => r.row), [2, 3]);
    assert.ok(first.data.rejectedDetails.every((r) => r.reason));
    const second = await call('POST', '/api/admin/enrolments/import', { token: t.adminA, raw: { rows, fileName: 'list-retry.csv' } });
    assert.equal(second.data.created, 0);
    assert.equal(await Student.countDocuments({ rollno: 'CSV-1' }), 1);
  });

  test('3. Section transfer from A to B with effective date keeps earlier Section A attendance', async () => {
    const transfer = await call('POST', '/api/admin/enrolments/A-1/transfer', {
      token: t.adminA,
      raw: { semesterId: SEM, section: 'B', labGroup: 'B1', effectiveDate: today(), authorityRef: 'TRF-SECTION-B', decidedBy: 'HOD' }
    });
    assert.equal(transfer.status, 200, JSON.stringify(transfer.data));
    const student = await Student.findOne({ rollno: 'A-1' }).lean();
    assert.equal(student.section, 'B');
    const timetable = await call('GET', '/api/student/timetable', { token: t.student });
    assert.ok(timetable.data.sessions.some((s) => s.subjectId === 'DBMS' && s.day === 'TUESDAY' && s.room === '305'));
    const oldAttendance = await Attendance.findOne({ rollno: 'A-1', subjectId: 'DBMS' }).lean();
    assert.equal(oldAttendance.section, 'A', 'pre-transfer attendance still linked to Section A sessions');
    assert.ok(student.semesterHistory.some((h) => h.decisionRef === 'TRF-SECTION-B'));
  });

  test('4. Admin-only API denies sensitive actions; dual-role Exam Cell publish is audited as Exam Cell', async () => {
    for (const [method, url, raw] of [
      ['put', '/api/faculty-authority/marks/DBMS', { entries: [] }],
      ['post', '/api/accounts/adjustments', { rollno: 'A-1', type: 'Refund', amount: 100, reason: 'test' }],
      ['post', '/api/exam-authority/admit/issue', { sessionId: 'EXM-A', rollno: 'A-1' }],
      ['post', '/api/exam-authority/results/publish/' + SEM, { published: true }]
    ]) {
      assert.equal((await call(method, url, { token: t.adminA, raw })).status, 403, `${url} should deny admin-only`);
    }
    const access = await call('POST', '/api/admin/authority/exam-cell-access', {
      token: t.adminA, raw: { identifier: 'EXAM-STAFF', name: 'Exam Staff', appointmentRef: 'EC-APPT-9' }
    });
    assert.equal(access.status, 201, JSON.stringify(access.data));
    const examToken = await login('admin', 'EXAM-STAFF');
    const published = await call('POST', '/api/exam-authority/results/publish/' + SEM, { token: examToken, raw: { published: true } });
    assert.equal(published.status, 200, JSON.stringify(published.data));
    const audit = await AuditLog.findOne({ action: 'publish-results' }).sort({ at: -1 }).lean();
    assert.equal(audit.actingRole, 'examCell');
  });

  test('5. College A admin cannot open College B records/attachments/reports or self-grant authority', async () => {
    const bStudent = await Student.findOne({ rollno: 'B-1' }).lean();
    const bFaculty = await Faculty.findOne({ facultyId: 'FT1' }).lean();

    assert.equal((await call('GET', `/api/students/${bStudent._id}`, { token: t.adminA })).status, 404);
    assert.equal((await call('GET', '/api/students', { token: t.adminA })).data.every((s) => s.collegeId !== 'COL-B'), true);
    assert.equal((await call('GET', `/api/faculty/${bFaculty._id}`, { token: t.adminA })).status, 404);
    const attachment = await fetch(`${base}${bStudent.photo}`, { headers: { Authorization: `Bearer ${t.adminA}` } });
    assert.equal(attachment.status, 404);
    const exportText = (await call('GET', '/api/admin/reports/export?kind=enrolments', { token: t.adminA })).text;
    assert.equal(exportText.includes('B-1'), false);
    const selfGrant = await call('POST', '/api/admin/users/roles', {
      token: t.adminA, raw: { identifier: 'ADMIN-A', role: 'dean', appointmentRef: 'SELF-1' }
    });
    assert.equal(selfGrant.status, 403);
  });

  test('6. Fee complaint → Accounts forward → verified decision updates money and status', async () => {
    const complaint = await call('POST', '/api/fees/complaints', {
      token: t.student,
      raw: { type: 'Payment deducted but not reflected', description: 'Money debited but no receipt received', transactionRef: 'UTR-9001' }
    });
    assert.equal(complaint.status, 201, JSON.stringify(complaint.data));
    await call('POST', '/api/support/sync', { token: t.adminA, raw: {} });
    const support = (await call('GET', '/api/support/queue?kind=fee', { token: t.adminA })).data[0];
    const forwarded = await call('POST', `/api/support/${support._id}/forward`, {
      token: t.adminA, raw: { toOwner: 'Accounts', note: 'Please verify the UTR' }
    });
    assert.equal(forwarded.data.status, 'Forwarded');
    const waiting = await call('GET', '/api/support/mine', { token: t.student });
    assert.equal(waiting.data.find((r) => r.kind === 'fee').displayStatus, 'Pending with Accounts');
    assert.equal((await FeeComplaint.findById(complaint.data._id).lean()).status, 'Open');

    const accounts = await call('POST', '/api/admin/authority/fees', {
      token: t.adminA, raw: { identifier: 'ACC-STAR', name: 'Accounts Staff', appointmentRef: 'ACC-APPT-8' }
    });
    assert.equal(accounts.status, 200, JSON.stringify(accounts.data));
    const accToken = await login('admin', 'ACC-STAR');
    const decided = await call('POST', `/api/support/${support._id}/decide`, {
      token: accToken,
      raw: { decision: 'Approved', response: 'UTR verified, refund approved', amount: 500, adjustmentType: 'Refund', semesterId: SEM }
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.data));
    assert.equal((await FeeComplaint.findById(complaint.data._id).lean()).status, 'Resolved');
    assert.equal(await FeeAdjustment.countDocuments({ rollno: 'A-1', type: 'Refund', amount: 500 }), 1);
    const final = await call('GET', '/api/support/mine', { token: t.student });
    assert.equal(final.data.find((r) => r.kind === 'fee').finalResponse, 'UTR verified, refund approved');
  });
});

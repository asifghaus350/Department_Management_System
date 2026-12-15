// Cross-role connectivity: an action by one role must appear in another
// role's portal and the same stored record. Covers all six demo logins.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Dean } = await import('../../src/models/Dean.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: ExamCell } = await import('../../src/models/ExamCell.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: School } = await import('../../src/models/School.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Setting } = await import('../../src/models/Setting.js');
const { default: ResultScheme } = await import('../../src/models/ResultScheme.js');
const { default: ExamSession } = await import('../../src/models/ExamSession.js');
const { default: Exam } = await import('../../src/models/Exam.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_cross_role_${Date.now()}`;
let server;
let base;
const t = {};
const SEM = 'CSE-S3';
const SID = 'EXM-CROSS';
const ids = {};
const today = () => new Date().toISOString().slice(0, 10);

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function login(usertype, username, password) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
  return res.data;
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const p = await bcrypt.hash('pass1234', 4);
  await School.create({ schoolId: 'ENG', name: 'School of Engineering', currentTerm: '2026-27' });
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', courseType: 'B.Tech' },
    { courseId: 'EC', name: 'Electronics', schoolId: 'ENG', courseType: 'B.Tech' }
  ]);
  await Semester.create({ semesterId: SEM, name: 'Semester 3', courseId: 'CSE' });
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory', credits: 4, status: 'Active', syllabusVersion: '2026', effectiveTerm: '2026-27' },
    { subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: SEM, type: 'Lab', credits: 2, status: 'Active', syllabusVersion: '2026', effectiveTerm: '2026-27' }
  ]);
  await Admin.create([
    { username: 'admin', name: 'College Admin', password: p, collegeId: 'MAIN' },
    { username: 'ACC1', name: 'Accounts Staff', password: p, collegeId: 'MAIN' }
  ]);
  await Hod.create([
    { hodId: 'HD1', name: 'HOD CSE', password: p, departmentId: 'CSE', schoolId: 'ENG' },
    { hodId: 'HD-EC', name: 'HOD EC', password: p, departmentId: 'EC', schoolId: 'ENG' }
  ]);
  await Dean.create({ deanId: 'DN1', name: 'Dean', password: p, schoolId: 'ENG' });
  await Faculty.create({ facultyId: 'FT1', name: 'Prof. Khan', password: p, departmentId: 'CSE', schoolId: 'ENG' });
  await Faculty.create({ facultyId: 'FT-EC', name: 'Prof. Rao', password: p, departmentId: 'EC', schoolId: 'ENG' });
  await Student.create({
    rollno: 'ST1', name: 'Student One', password: p, courseId: 'CSE', schoolId: 'ENG',
    semesterId: SEM, section: 'A', labGroup: 'A2', enrolledOn: new Date(Date.now() - 60 * 864e5)
  });
  await ExamCell.create({ examCellId: 'EC1', name: 'Exam Officer', password: p });
  await Setting.create({
    key: 'global', institutionName: 'Demo College', examTitle: 'End Semester Examination',
    examRegistrationEnabled: true, admitRequireFees: false, admitRequireAttendance: false,
    attendanceLockDays: 3, minAttendance: 75, odCountsAsPresent: true
  });
  await ResultScheme.create({
    semesterId: SEM, passPercent: 40,
    components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
  });
  await FeeStructure.create({
    courseId: 'CSE', semesterId: SEM, heads: [{ name: 'Tuition', amount: 10000 }],
    dueDate: new Date(Date.now() + 30 * 864e5), allowPartial: true, lateFinePerDay: 0
  });
  await ExamSession.create({
    sessionId: SID, name: 'Odd Semester', academicYear: '2026-27', semesterId: SEM, courseId: 'CSE',
    registrationOpen: new Date(Date.now() - 864e5), registrationDeadline: new Date(Date.now() + 864e5),
    schedulePublished: true, admitReleaseDate: new Date(Date.now() - 864e5),
    centre: 'Hall A', status: 'Published', active: true
  });
  await Exam.create({
    sessionId: SID, subjectId: 'DBMS', subjectName: 'Database Systems', paperCode: 'DBMS-P',
    date: new Date(Date.now() + 2 * 864e5), time: '10:00 - 13:00', venue: 'Hall A', room: 'R1'
  });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [key, args] of Object.entries({
    admin: ['admin', 'admin', 'pass1234'],
    hodEc: ['hod', 'HD-EC', 'pass1234'],
    dean: ['dean', 'DN1', 'pass1234'],
    hod: ['hod', 'HD1', 'pass1234'],
    faculty: ['faculty', 'FT1', 'pass1234'],
    facultyEc: ['faculty', 'FT-EC', 'pass1234'],
    student: ['student', 'ST1', 'pass1234'],
    exam: ['examCell', 'EC1', 'pass1234']
  })) {
    const res = await login(...args);
    t[key] = res.token;
    if (key === 'admin') ids.loginRedirects = res.redirect;
  }
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Cross-role connectivity', () => {
  test('all six demo logins return their own portal redirect', async () => {
    const expected = {
      admin: '/admin', dean: '/dean', hod: '/hod',
      faculty: '/faculty', student: '/student', exam: '/exam-cell'
    };
    for (const [key, redirect] of Object.entries(expected)) {
      const res = await call('POST', '/api/auth/login', { json: {
        usertype: key === 'exam' ? 'examCell' : key,
        username: { admin: 'admin', dean: 'DN1', hod: 'HD1', faculty: 'FT1', student: 'ST1', exam: 'EC1' }[key],
        password: 'pass1234'
      } });
      assert.equal(res.data.redirect, redirect);
    }
  });

  test('HOD allocation → Faculty sees subject; Faculty attendance → Student sees it; correction reflects back', async () => {
    const allocation = await call('POST', '/api/hod/allocations', {
      token: t.hod, json: { facultyId: 'FT1', subjectId: 'DBMS', semesterId: SEM, section: 'A', status: 'Approved' }
    });
    assert.equal(allocation.status, 201, JSON.stringify(allocation.data));
    const facultySubjects = await call('GET', '/api/marks/subjects', { token: t.faculty });
    assert.ok(facultySubjects.data.some((s) => s.subjectId === 'DBMS'));

    const dates = [new Date(Date.now() - 86400000).toISOString().slice(0, 10), today()];
    for (const date of dates) {
      const saved = await call('POST', '/api/attendance', {
        token: t.faculty,
        json: { subjectId: 'DBMS', attendanceDate: date, presentRollnos: date === dates[0] ? ['ST1'] : [], section: 'A' }
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
    }
    const before = await call('GET', '/api/student/attendance', { token: t.student });
    const row = before.data.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(row.present, 1);
    assert.equal(row.total, 2);
    assert.equal(row.percentage, 50);

    const absent = before.data.records.find((r) => r.status === 'Absent');
    const raised = await call('POST', `/api/student/attendance/${absent._id}/correction`, {
      token: t.student, json: { reason: 'I attended this class, please verify' }
    });
    assert.equal(raised.status, 201, JSON.stringify(raised.data));
    const pending = await call('GET', '/api/student/attendance', { token: t.student });
    assert.equal(pending.data.subjects.find((s) => s.subjectId === 'DBMS').percentage, 50);
    const verified = await call('PUT', `/api/faculty/corrections/${raised.data._id}/verify`, {
      token: t.faculty, json: { decision: 'Verified', remark: 'Verified from register' }
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));
    const after = await call('GET', '/api/student/attendance', { token: t.student });
    assert.equal(after.data.subjects.find((s) => s.subjectId === 'DBMS').percentage, 100);
  });

  test('Faculty study material/assignment → Student portal sees published items', async () => {
    const material = await call('POST', '/api/materials', {
      token: t.faculty, json: { subjectId: 'DBMS', title: 'Unit 1 notes', kind: 'Link', linkUrl: 'https://example.com/notes', published: true }
    });
    assert.equal(material.status, 201, JSON.stringify(material.data));
    const assignment = await call('POST', '/api/assignments', {
      token: t.faculty,
      json: { subjectId: 'DBMS', assignmentName: 'SQL practice', description: 'Write 10 queries', dueDate: new Date(Date.now() + 864e5) }
    });
    assert.equal(assignment.status, 201, JSON.stringify(assignment.data));
    const studentMaterials = await call('GET', '/api/materials', { token: t.student });
    assert.ok(studentMaterials.data.some((m) => m.title === 'Unit 1 notes'));
    const studentAssignments = await call('GET', '/api/assignments', { token: t.student });
    assert.ok(studentAssignments.data.some((a) => a.assignmentName === 'SQL practice'));
  });

  test('Admin draft + HOD publish → same published slot on Faculty and Student portals', async () => {
    const draft = await call('POST', '/api/admin/academic/timetable/draft', {
      token: t.admin,
      json: { semesterId: SEM, courseId: 'CSE', subjectId: 'DBMS', day: 'MONDAY', time: '10:00 AM - 11:00 AM', roomno: '204', section: 'A' }
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.data));
    ids.slot = draft.data._id;
    const publish = await call('POST', `/api/hod/timetable/${ids.slot}/publish`, { token: t.hod });
    assert.equal(publish.status, 200, JSON.stringify(publish.data));
    const student = await call('GET', '/api/student/timetable', { token: t.student });
    const faculty = await call('GET', '/api/timetable/faculty', { token: t.faculty });
    assert.ok(student.data.sessions.some((s) => s.slotId === String(ids.slot) && s.room === '204'));
    assert.ok(faculty.data.some((s) => String(s._id) === String(ids.slot)));
    assert.equal((await Timetable.findById(ids.slot).lean()).publishedBy, 'HD1');
  });

  test('Student exam form → Exam Cell admit → student sees; faculty internal + Exam Cell external → student result', async () => {
    const registered = await call('POST', '/api/student/exams/register', {
      token: t.student, json: { sessionId: SID, subjectIds: ['DBMS'] }
    });
    assert.equal(registered.status, 201, JSON.stringify(registered.data));
    const forms = await call('GET', `/api/exam-cell/registrations?sessionId=${SID}`, { token: t.exam });
    const approved = await call('PUT', `/api/exam-cell/registrations/${forms.data[0]._id}/review`, {
      token: t.exam, json: { status: 'Approved', remark: 'Verified' }
    });
    assert.equal(approved.data.status, 'Approved');
    const issued = await call('POST', '/api/exam-cell/admit/issue', {
      token: t.exam, json: { sessionId: SID, rollno: 'ST1' }
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.data));
    const studentExam = await call('GET', `/api/student/exams?sessionId=${SID}`, { token: t.student });
    assert.equal(studentExam.data.admit.status, 'Available');
    assert.equal(studentExam.data.admit.papers[0].subjectId, 'DBMS');

    const internal = await call('PUT', '/api/marks/DBMS', {
      token: t.faculty, json: { entries: [{ rollno: 'ST1', scores: { internal: 24 }, absent: false }] }
    });
    assert.equal(internal.status, 200, JSON.stringify(internal.data));
    const external = await call('POST', '/api/exam-cell/results/external-marks', {
      token: t.exam, json: { sessionId: SID, rollno: 'ST1', subjectId: 'DBMS', externalMarks: 52 }
    });
    assert.equal(external.data.marks.total, 76);
    const finalized = await call('POST', `/api/exam-cell/results/finalize/${SEM}`, { token: t.exam, json: {} });
    assert.equal(finalized.status, 200, JSON.stringify(finalized.data));
    const result = await call('GET', '/api/results/me', { token: t.student });
    const row = result.data.results.find((r) => r.semesterId === SEM).subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(row.total, 76);
    assert.equal(row.max, 100);
  });

  test('Accounts verifies student payment → student balance updates and Admin fee status reflects it', async () => {
    const grant = await call('POST', '/api/admin/authority/fees', {
      token: t.admin,
      json: { identifier: 'ACC1', name: 'Accounts Staff', appointmentRef: 'APPT-ACC-1', permittedSettings: ['lateFinePerDay'] }
    });
    assert.equal(grant.status, 200, JSON.stringify(grant.data));
    const accLogin = await login('admin', 'ACC1', 'pass1234');
    const claim = await call('POST', '/api/fees/offline-claims', {
      token: t.student, json: { amount: 4000, mode: 'UPI', reference: 'CROSS-UPI-1' }
    });
    assert.equal(claim.status, 201, JSON.stringify(claim.data));
    const verified = await call('PUT', `/api/accounts/payments/${claim.data._id}/verify`, {
      token: accLogin.token, json: { decision: 'Approve', note: 'Verified by Accounts' }
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));
    const mine = await call('GET', '/api/fees/me', { token: t.student });
    assert.equal(mine.data.summary.balance, 6000);
    const status = await call('GET', '/api/fees/status', { token: t.admin });
    assert.ok(status.data.summary.collected >= 4000);
  });

  test('HOD → receiving HOD → Dean shared request creates an allocation the faculty sees', async () => {
    const created = await call('POST', '/api/dean/shared-requests', {
      token: t.hod,
      json: {
        toDepartment: 'EC', subjectId: 'DBMS', subjectName: 'Database Systems',
        semesterId: SEM, section: 'A', proposedFacultyId: 'FT-EC', proposedFacultyName: 'Prof. Rao',
        requiredHours: 4, reason: 'Shared faculty needed'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const requestId = created.data._id;
    const recommended = await call('PUT', `/api/dean/shared-requests/${requestId}/recommend`, {
      token: t.hodEc, json: { recommendation: 'Faculty available for shared teaching' }
    });
    assert.equal(recommended.data.status, 'Pending Dean');
    const decided = await call('PUT', `/api/dean/shared-requests/${requestId}/decision`, {
      token: t.dean, json: { status: 'Approved', comment: 'Dean approved shared faculty' }
    });
    assert.equal(decided.data.status, 'Approved', JSON.stringify(decided.data));
    assert.ok(decided.data.allocationId);
    const allocations = await call('GET', '/api/hod/allocations', { token: t.hod });
    assert.ok(allocations.data.some((a) => String(a.sourceRequestId) === String(requestId) && a.facultyId === 'FT-EC'));
    const facultySubjects = await call('GET', '/api/marks/subjects', { token: t.facultyEc });
    assert.ok(facultySubjects.data.some((s) => s.subjectId === 'DBMS'));
  });
});

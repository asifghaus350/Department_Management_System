// Regression suite: faculty assignment distribution must follow approved,
// effective teaching allocations — never an unrestricted semester-wide query.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: ElectiveRegistration } = await import('../../src/models/ElectiveRegistration.js');
const { default: FacultyAssignment } = await import('../../src/models/FacultyAssignment.js');
const { default: Assignment } = await import('../../src/models/Assignment.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_assignment_scope_${Date.now()}`;
const SEM = 'CSE-S3';
const SEM4 = 'CSE-S4';
const OTHER = 'ECE-S3';
let server;
let base;
const tokens = {};
const ids = {};

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function login(usertype, username) {
  const r = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(r.status, 200, `login ${username}: ${JSON.stringify(r.data)}`);
  return r.data.token;
}
const create = (token, body) => call('POST', '/api/assignments', { token, json: body });
const recipients = async (masterId) => (await Assignment.find({ facultyAssignmentId: masterId }).select('rollno -_id').lean()).map((r) => r.rollno).sort();
const day = (n) => new Date(Date.now() + n * 86400000);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science' },
    { courseId: 'ECE', name: 'Electronics' }
  ]);
  await Semester.create([
    { semesterId: SEM, name: 'Semester 3', courseId: 'CSE', session: '2025-29' },
    { semesterId: SEM4, name: 'Semester 4', courseId: 'CSE', session: '2025-29' },
    { semesterId: OTHER, name: 'Semester 3', courseId: 'ECE', session: '2025-29' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, courseId: 'CSE', type: 'Theory' },
    { subjectId: 'DBMS4', name: 'DBMS Advanced', semesterId: SEM4, courseId: 'CSE', type: 'Theory' },
    { subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: SEM, courseId: 'CSE', type: 'Lab' },
    { subjectId: 'EL1', name: 'Cloud Elective', semesterId: SEM, courseId: 'CSE', type: 'Elective' }
  ]);
  const student = (rollno, section, labGroup, extra = {}) => ({
    rollno, name: rollno, password, courseId: 'CSE', semesterId: SEM,
    section, labGroup, session: '2025-29', enrolmentStatus: 'Active', ...extra
  });
  await Student.create([
    { ...student('ST1', 'A', 'A1'), collegeId: 'MAIN' },
    { ...student('ST2', 'A', 'A2'), collegeId: 'MAIN' },
    { ...student('ST3', 'B', 'B1'), collegeId: 'MAIN' },
    { ...student('ST4', 'B', 'B2'), collegeId: 'MAIN' },
    { ...student('ST5', 'C', 'C1'), collegeId: 'MAIN' },
    { ...student('ST6', 'A', 'A2', { enrolmentStatus: 'Withdrawn' }), collegeId: 'MAIN' },
    { ...student('STX', 'A', 'A1', { courseId: 'ECE', semesterId: OTHER }), collegeId: 'MAIN' },
    { ...student('ST4SEM', 'A', 'A1', { semesterId: SEM4 }), collegeId: 'MAIN' }
  ]);
  await Faculty.create([
    { facultyId: 'FK', name: 'Prof Khan', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FA', name: 'Prof Ahmed', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FL', name: 'Prof Ali', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FLAB', name: 'Lab Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FPEND', name: 'Pending Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FEXP', name: 'Expired Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FREV', name: 'Revoked Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FELEC', name: 'Elective Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FLEG', name: 'Legacy Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' }
  ]);
  await Admin.create({ username: 'admin', name: 'Admin', password });

  const alloc = (facultyId, subjectId, patch = {}) => ({
    facultyId, subjectId, semesterId: SEM, courseId: 'CSE', batch: '2025-29',
    status: 'Approved', ...patch
  });
  await TeachingAllocation.create([
    alloc('FK', 'DBMS', { section: 'A' }),
    alloc('FA', 'DBMS', { section: 'B' }),
    alloc('FL', 'DBMS', { section: 'A' }),
    alloc('FL', 'DBMS', { section: 'C' }),
    alloc('FLAB', 'DBMS-LAB', { section: 'A', labGroup: 'A2' }),
    alloc('FPEND', 'DBMS', { section: 'A', status: 'Proposed' }),
    alloc('FEXP', 'DBMS', { section: 'A', endDate: day(-5) }),
    alloc('FREV', 'DBMS', { section: 'A', status: 'Replaced' }),
    alloc('FELEC', 'EL1', { section: '' }),
    alloc('FK', 'DBMS4', { semesterId: SEM4, section: 'A' })
  ]);
  await FacultySubject.create({ facultyId: 'FLEG', subjectId: 'DBMS' });
  await ElectiveRegistration.create({ rollno: 'ST1', subjectId: 'EL1', semesterId: SEM, status: 'Approved' });
  await ElectiveRegistration.create({ rollno: 'ST3', subjectId: 'EL1', semesterId: SEM, status: 'Pending' });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.khan = await login('faculty', 'FK');
  tokens.ahmed = await login('faculty', 'FA');
  tokens.ali = await login('faculty', 'FL');
  tokens.lab = await login('faculty', 'FLAB');
  tokens.pending = await login('faculty', 'FPEND');
  tokens.expired = await login('faculty', 'FEXP');
  tokens.revoked = await login('faculty', 'FREV');
  tokens.elec = await login('faculty', 'FELEC');
  tokens.legacy = await login('faculty', 'FLEG');
  tokens.st1 = await login('student', 'ST1');
  tokens.st3 = await login('student', 'ST3');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('Faculty assignment scope', () => {
  test('TC01 single section: only section A students receive the assignment', async () => {
    const r = await create(tokens.khan, { subjectId: 'DBMS', assignmentName: 'A1', section: 'A' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.studentsAssigned, 2);
    assert.deepEqual(await recipients(r.data._id), ['ST1', 'ST2']);
    ids.a1 = r.data._id;
  });

  test('TC02 empty section auto-resolves to the single assigned section', async () => {
    const r = await create(tokens.khan, { subjectId: 'DBMS', assignmentName: 'A2' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.section, 'A');
    assert.deepEqual(await recipients(r.data._id), ['ST1', 'ST2']);
  });

  test('TC03 unauthorized section is rejected', async () => {
    const r = await create(tokens.khan, { subjectId: 'DBMS', assignmentName: 'Bad', section: 'B' });
    assert.equal(r.status, 403);
    assert.match(r.data.message, /not authorized/i);
  });

  test('TC04 another faculty gets only their own section', async () => {
    const r = await create(tokens.ahmed, { subjectId: 'DBMS', assignmentName: 'B1', section: 'B' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(await recipients(r.data._id), ['ST3', 'ST4']);
  });

  test('TC05-08 multiple sections: explicit A / C / All; empty requires selection', async () => {
    const a = await create(tokens.ali, { subjectId: 'DBMS', assignmentName: 'Ali A', section: 'A' });
    assert.deepEqual(await recipients(a.data._id), ['ST1', 'ST2']);
    const c = await create(tokens.ali, { subjectId: 'DBMS', assignmentName: 'Ali C', section: 'C' });
    assert.deepEqual(await recipients(c.data._id), ['ST5']);
    const all = await create(tokens.ali, { subjectId: 'DBMS', assignmentName: 'Ali all', section: '__ALL_ASSIGNED__' });
    assert.deepEqual(await recipients(all.data._id), ['ST1', 'ST2', 'ST5']);
    const empty = await create(tokens.ali, { subjectId: 'DBMS', assignmentName: 'Ali empty' });
    assert.equal(empty.status, 400);
    assert.match(empty.data.message, /select an assigned section/i);
  });

  test('TC09 lab group A2 only, withdrawn student excluded', async () => {
    const r = await create(tokens.lab, { subjectId: 'DBMS-LAB', assignmentName: 'Lab A2' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(await recipients(r.data._id), ['ST2']);
  });

  test('TC10-12 pending / expired / revoked allocations block creation', async () => {
    for (const [token, name] of [[tokens.pending, 'Pending'], [tokens.expired, 'Expired'], [tokens.revoked, 'Revoked']]) {
      const r = await create(token, { subjectId: 'DBMS', assignmentName: name, section: 'A' });
      assert.equal(r.status, 403, `${name}: ${JSON.stringify(r.data)}`);
    }
  });

  test('TC13 no eligible students returns a meaningful validation message', async () => {
    const r = await create(tokens.lab, { subjectId: 'DBMS-LAB', assignmentName: 'No students', labGroup: 'Z9' });
    assert.equal(r.status, 403);
    assert.match(r.data.message, /lab group/i);
    const none = await create(tokens.khan, { subjectId: 'DBMS', assignmentName: 'None', section: 'A', rollnos: ['ST6'] });
    assert.equal(none.status, 400);
    assert.match(none.data.message, /no eligible students/i);
  });

  test('TC14 elective: only approved registrations in authorized scope', async () => {
    const r = await create(tokens.elec, { subjectId: 'EL1', assignmentName: 'Elective A' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(await recipients(r.data._id), ['ST1']);
  });

  test('TC15 duplicate requestId prevents duplicate copies and notifications', async () => {
    const body = { subjectId: 'DBMS', assignmentName: 'Retry', section: 'A', requestId: 'req-unique-1' };
    const first = await create(tokens.khan, body);
    assert.equal(first.status, 201);
    const again = await create(tokens.khan, body);
    assert.equal(again.status, 409);
    assert.equal(again.data.duplicate, true);
    const count = await FacultyAssignment.countDocuments({ requestId: 'req-unique-1' });
    assert.equal(count, 1);
  });

  test('TC21 semester isolation and cross-department exclusion', async () => {
    const r = await create(tokens.khan, { subjectId: 'DBMS4', assignmentName: 'Sem 4', section: 'A' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(await recipients(r.data._id), ['ST4SEM']);
    const a = await create(tokens.khan, { subjectId: 'DBMS', assignmentName: 'No outsiders', section: 'A' });
    assert.ok(!(await recipients(a.data._id)).includes('STX'));
    assert.ok(!(await recipients(a.data._id)).includes('ST4SEM'));
  });

  test('TC23 legacy FacultySubject cannot override a section-specific allocation', async () => {
    // FLEG only has a legacy FacultySubject (no allocation) — legacy grants
    // subject-level access, but an explicitly requested section still narrows.
    const legacy = await create(tokens.legacy, { subjectId: 'DBMS', assignmentName: 'Legacy', section: 'A' });
    assert.equal(legacy.status, 201, JSON.stringify(legacy.data));
    assert.deepEqual(await recipients(legacy.data._id), ['ST1', 'ST2']); // withdrawn ST6 excluded
    const wrong = await create(tokens.legacy, { subjectId: 'DBMS', assignmentName: 'Legacy wrong', section: 'X' });
    assert.equal(wrong.status, 400, 'no active students in that section');
  });

  test('TC25 overlapping allocations produce exactly one copy per student', async () => {
    const r = await create(tokens.ali, { subjectId: 'DBMS', assignmentName: 'Overlap', section: '__ALL_ASSIGNED__' });
    const rows = await Assignment.find({ facultyAssignmentId: r.data._id }).lean();
    assert.equal(rows.length, 3);
    assert.deepEqual(await recipients(r.data._id), ['ST1', 'ST2', 'ST5']);
  });

  test('TC18-19 submission and published marks stay with the correct owner', async () => {
    const created = await create(tokens.khan, { subjectId: 'DBMS', assignmentName: 'Graded', section: 'A', maxMarks: 10 });
    const mine = await call('GET', '/api/assignments', { token: tokens.st1 });
    assert.equal(mine.status, 200, mine.data?.message);
    assert.ok(Array.isArray(mine.data));
    const row = mine.data.find((a) => a.assignmentName === 'Graded');
    assert.ok(row);
    const other = await call('GET', '/api/assignments', { token: tokens.st3 });
    assert.ok(!other.data.some((a) => a.assignmentName === 'Graded'));
    const submitted = await call('POST', `/api/assignments/${row._id}/submit`, { token: tokens.st1, json: { answer: 'done' } });
    assert.equal(submitted.status, 200);
    const subs = await call('GET', `/api/assignments/master/${created.data._id}/submissions`, { token: tokens.khan });
    assert.equal(subs.data.counts.total, 2);
    assert.equal(subs.data.counts.submitted, 1);
    const graded = await call('PUT', `/api/assignments/${row._id}/grade`, { token: tokens.khan, json: { marks: 8, feedback: 'Good' } });
    assert.equal(graded.status, 200);
    const before = await call('GET', '/api/assignments', { token: tokens.st1 });
    assert.equal(before.data.find((a) => a._id === row._id).marks, null, 'marks hidden until published');
    await call('PUT', `/api/assignments/master/${created.data._id}/publish`, { token: tokens.khan, json: { published: true } });
    const after = await call('GET', '/api/assignments', { token: tokens.st1 });
    assert.equal(after.data.find((a) => a._id === row._id).marks, 8);
  });

  test('TC24 another student cannot open another recipient submission receipt', async () => {
    const mine = await call('GET', '/api/assignments', { token: tokens.st1 });
    assert.equal(mine.status, 200, mine.data?.message);
    assert.ok(Array.isArray(mine.data));
    const row = mine.data.find((a) => a.assignmentName === 'A1');
    const denied = await call('GET', `/api/assignments/${row._id}/receipt`, { token: tokens.st3 });
    assert.equal(denied.status, 404);
  });

  test('preview uses the identical resolver as creation', async () => {
    const preview = await call('POST', '/api/assignments/preview', {
      token: tokens.ali, json: { subjectId: 'DBMS', section: '__ALL_ASSIGNED__' }
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(preview.data.eligibleCount, 3);
    assert.deepEqual(preview.data.students.map((s) => s.rollno).sort(), ['ST1', 'ST2', 'ST5']);
    const scope = await call('GET', '/api/faculty/assignment-scope', { token: tokens.ali });
    assert.equal(scope.status, 200, JSON.stringify(scope.data));
    assert.ok(scope.data.some((s) => s.subjectId === 'DBMS' && s.section === 'A'));
  });

  test('MAIN students and faculty can still see assignments saved before college scoping', async () => {
    const { insertedId } = await FacultyAssignment.collection.insertOne({
      createdBy: 'FK', assignmentName: 'Old assignment', subjectId: 'DBMS', maxMarks: 10, marksPublished: true
    });
    const { insertedId: rowId } = await Assignment.collection.insertOne({
      rollno: 'ST1', facultyAssignmentId: insertedId, assignmentName: 'Old assignment', marks: 8
    });
    const student = await call('GET', '/api/assignments', { token: tokens.st1 });
    assert.equal(student.data.find((row) => row._id === String(rowId))?.marks, 8);
    const faculty = await call('GET', '/api/assignments', { token: tokens.khan });
    assert.ok(faculty.data.some((row) => row._id === String(rowId)));
  });

  test('assignments are saved and distributed within the faculty college', async () => {
    const password = await bcrypt.hash('pass1234', 4);
    await Faculty.create({ facultyId: 'F-OTHER', name: 'Other faculty', password, departmentId: 'CSE', collegeId: 'OTHER' });
    await Student.create({
      rollno: 'ST-OTHER', name: 'Other student', password, courseId: 'CSE', semesterId: SEM, section: 'A', collegeId: 'OTHER'
    });
    await TeachingAllocation.create({
      facultyId: 'F-OTHER', subjectId: 'DBMS', courseId: 'CSE', semesterId: SEM, section: 'A', status: 'Approved', collegeId: 'OTHER'
    });
    const faculty = await login('faculty', 'F-OTHER');
    const student = await login('student', 'ST-OTHER');
    const created = await create(faculty, { subjectId: 'DBMS', assignmentName: 'Other college assignment', collegeId: 'MAIN' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.deepEqual(await recipients(created.data._id), ['ST-OTHER']);
    const list = async (token) => {
      const result = await call('GET', '/api/assignments', { token });
      assert.equal(result.status, 200, result.data?.message);
      assert.ok(Array.isArray(result.data));
      return result.data;
    };
    const otherAdmin = 'admin-other';
    await Admin.create({ username: otherAdmin, password, name: 'Other Admin', collegeId: 'OTHER' });
    for (const token of [student, faculty, await login('admin', otherAdmin)]) {
      const rows = await list(token);
      assert.ok(rows.some((row) => row.facultyAssignmentId === created.data._id));
      assert.ok(rows.every((row) => row.collegeId === 'OTHER'));
    }
    const main = await list(await login('admin', 'admin'));
    assert.ok(main.every((row) => row.collegeId !== 'OTHER'));
    const { data: mainRows } = await call('GET', '/api/assignments/master', { token: await login('admin', 'admin') });
    assert.ok(mainRows.every((master) => master._id !== created.data._id));
  });
});

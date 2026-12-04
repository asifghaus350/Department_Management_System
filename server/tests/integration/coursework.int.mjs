// Integration tests: attendance policy + correction workflow, study material
// visibility, and assignment draft / submit / grading rules.
// Needs MongoDB; uses its own throw-away database.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { uploadDir } = await import('../../src/config/upload.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: AttendanceSession } = await import('../../src/models/AttendanceSession.js');
const { default: LeaveRequest } = await import('../../src/models/LeaveRequest.js');
const { default: Assignment } = await import('../../src/models/Assignment.js');
const { default: StudyMaterial } = await import('../../src/models/StudyMaterial.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_coursework_test_${Date.now()}`;
let server;
let base;
const tokens = {};
const uploaded = new Set();

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  const track = (u) => typeof u === 'string' && u.startsWith('/uploads/') && uploaded.add(path.basename(u));
  if (data && typeof data === 'object') ['fileUrl', 'draftFile', 'submissionFile'].forEach((k) => track(data[k]));
  return { status: res.status, data };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}`);
  return res.data.token;
}

const fileForm = (name, content, type = 'application/pdf', extra = {}) => {
  const form = new FormData();
  Object.entries(extra).forEach(([k, v]) => form.append(k, v));
  form.append('file', new Blob([content], { type }), name);
  return form;
};

const pad = (n) => String(n).padStart(2, '0');
const localYmd = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const day = (offset) => new Date(`${localYmd(offset)}T00:00:00.000Z`);
const ids = {};

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science', courseType: 'B.Tech', schoolId: 'SOE' });
  await Semester.create([{ semesterId: 'S3', name: 'Sem 3', courseId: 'CSE' }, { semesterId: 'S5', name: 'Sem 5', courseId: 'CSE' }]);
  await Subject.create([
    { subjectId: 'T1', name: 'Networks', semesterId: 'S3' },
    { subjectId: 'T2', name: 'Graphics', semesterId: 'S3' },
    { subjectId: 'T5', name: 'Compilers', semesterId: 'S5' }
  ]);
  await Student.create([
    { rollno: 'S1', name: 'Student One', password, courseId: 'CSE', semesterId: 'S3', section: 'A', enrolledOn: day(-20) },
    { rollno: 'S2', name: 'Student Two', password, courseId: 'CSE', semesterId: 'S3', section: 'B' },
    { rollno: 'S5', name: 'Student Five', password, courseId: 'CSE', semesterId: 'S5', section: 'A' }
  ]);
  await Faculty.create([
    { facultyId: 'F1', name: 'Faculty One', password, departmentId: 'CSE' },
    { facultyId: 'F2', name: 'Faculty Two', password, departmentId: 'CSE' }
  ]);
  await FacultySubject.create([{ facultyId: 'F1', subjectId: 'T1' }, { facultyId: 'F2', subjectId: 'T5' }]);
  await Hod.create({ hodId: 'HCSE', name: 'HOD', password, departmentId: 'CSE', schoolId: 'SOE' });

  const rec = (offset, status, rollno = 'S1') => ({ facultyId: 'F1', rollno, subjectId: 'T1', semesterId: 'S3', attendanceDate: day(offset), status });
  const records = await Attendance.create([
    rec(-30, 'Absent'), // before enrolment date → not counted
    rec(-1, 'Absent'), // eligible absent (recent, register open)
    rec(-2, 'Absent'), // cancelled session → not counted
    rec(-3, 'Absent'), // approved OD → counted present
    rec(-10, 'Absent'), // eligible absent, register locked
    rec(-1, 'Present', 'S2')
  ]);
  [ids.beforeEnrol, ids.recent, ids.cancelled, ids.od, ids.locked, ids.otherStudent] = records.map((r) => String(r._id));
  await AttendanceSession.create({ subjectId: 'T1', semesterId: 'S3', section: 'A', attendanceDate: day(-2), status: 'Cancelled' });
  await LeaveRequest.create({
    applicantId: 'S1', applicantName: 'Student One', role: 'student', type: 'OD',
    fromDate: day(-3), toDate: day(-3), reason: 'Hackathon', status: 'Approved'
  });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.s1 = await login('student', 'S1');
  tokens.s2 = await login('student', 'S2');
  tokens.s5 = await login('student', 'S5');
  tokens.f1 = await login('faculty', 'F1');
  tokens.f2 = await login('faculty', 'F2');
  tokens.hod = await login('hod', 'HCSE');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
  for (const name of uploaded) fs.rmSync(path.join(uploadDir, name), { force: true });
});

const t1 = async (token = tokens.s1) => {
  const res = await call('GET', '/api/student/attendance', { token });
  return { data: res.data, t1: res.data.subjects.find((s) => s.subjectId === 'T1') };
};

describe('attendance policy', () => {
  test('cancelled classes, pre-enrolment classes and OD are handled by policy', async () => {
    const { data, t1: s } = await t1();
    assert.equal(s.eligible, 3); // recent, OD, locked
    assert.equal(s.present, 1); // OD counted as present
    assert.equal(s.percentage, 33);
    assert.equal(s.short, true);
    const byId = Object.fromEntries(data.records.map((r) => [r._id, r]));
    assert.equal(byId[ids.cancelled].effective, 'Cancelled');
    assert.equal(byId[ids.beforeEnrol].counted, false);
    assert.equal(byId[ids.od].effective, 'OD');
    assert.equal(byId[ids.locked].locked, true);
    assert.equal(byId[ids.recent].locked, false);
    assert.ok(!data.records.some((r) => r.rollno === 'S2' || r._id === ids.otherStudent));
  });

  test('a subject with no eligible sessions is "not available", not 0%', async () => {
    const { data } = await t1();
    const t2 = data.subjects.find((s) => s.subjectId === 'T2');
    assert.equal(t2.available, false);
    assert.equal(t2.percentage, null);
    assert.equal(t2.short, false);
  });
});

describe('attendance corrections', () => {
  test('a student cannot raise a correction on another student entry', async () => {
    const res = await call('POST', `/api/student/attendance/${ids.otherStudent}/correction`, { token: tokens.s1, json: { reason: 'I was there' } });
    assert.equal(res.status, 404);
  });

  test('an open register: faculty verification corrects it; figure unchanged while pending', async () => {
    let res = await call('POST', `/api/student/attendance/${ids.recent}/correction`, { token: tokens.s1, json: { reason: 'I was present, marked wrongly' } });
    assert.equal(res.status, 201);
    const id = res.data._id;
    const dup = await call('POST', `/api/student/attendance/${ids.recent}/correction`, { token: tokens.s1, json: { reason: 'again please' } });
    assert.equal(dup.status, 409);
    assert.equal(dup.data.correction._id, id);

    let { data, t1: s } = await t1();
    assert.equal(s.present, 1, 'official figure unchanged while pending');
    assert.equal(data.records.find((r) => r._id === ids.recent).correction.stage, 'Faculty');

    const hodList = await call('GET', '/api/hod/corrections?status=Pending', { token: tokens.hod });
    assert.ok(!hodList.data.some((c) => c._id === id), 'HOD does not see it before faculty verification');
    const early = await call('PUT', `/api/hod/corrections/${id}/review`, { token: tokens.hod, json: { status: 'Approved' } });
    assert.equal(early.status, 409);

    const wrong = await call('PUT', `/api/faculty/corrections/${id}/verify`, { token: tokens.f2, json: { decision: 'Verified' } });
    assert.equal(wrong.status, 404);
    res = await call('PUT', `/api/faculty/corrections/${id}/verify`, { token: tokens.f1, json: { decision: 'Verified' } });
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'Approved');

    ({ data, t1: s } = await t1());
    assert.equal(s.present, 2);
    assert.equal(data.records.find((r) => r._id === ids.recent).status, 'Present');
    assert.equal(data.corrections.find((c) => c._id === id).status, 'Approved');
  });

  test('a locked register goes to the HOD after faculty verification', async () => {
    let res = await call('POST', `/api/student/attendance/${ids.locked}/correction`, { token: tokens.s1, json: { reason: 'Was in the lab session' } });
    assert.equal(res.status, 201);
    assert.equal(res.data.locked, true);
    const id = res.data._id;
    res = await call('PUT', `/api/faculty/corrections/${id}/verify`, { token: tokens.f1, json: { decision: 'Verified', remark: 'Checked lab log' } });
    assert.equal(res.data.status, 'Pending');
    assert.equal(res.data.stage, 'HOD');
    let { t1: s } = await t1();
    assert.equal(s.present, 2, 'still unchanged until HOD approval');

    const list = await call('GET', '/api/hod/corrections?status=Pending', { token: tokens.hod });
    assert.ok(list.data.some((c) => c._id === id));
    const noReason = await call('PUT', `/api/hod/corrections/${id}/review`, { token: tokens.hod, json: { status: 'Rejected' } });
    assert.equal(noReason.status, 400);
    res = await call('PUT', `/api/hod/corrections/${id}/review`, { token: tokens.hod, json: { status: 'Approved' } });
    assert.equal(res.status, 200);
    ({ t1: s } = await t1());
    assert.equal(s.present, 3);
    assert.equal(s.percentage, 100);

    const requests = await call('GET', '/api/student/requests', { token: tokens.s1 });
    assert.ok(requests.data.some((r) => r.kind === 'attendance' && r.status === 'approved'));
  });

  test('a faculty rejection needs a reason and leaves the record unchanged', async () => {
    const created = await call('POST', `/api/student/attendance/${ids.cancelled}/correction`, { token: tokens.s1, json: { reason: 'Please check this one' } });
    const id = created.data._id;
    const bad = await call('PUT', `/api/faculty/corrections/${id}/verify`, { token: tokens.f1, json: { decision: 'Rejected' } });
    assert.equal(bad.status, 400);
    const ok = await call('PUT', `/api/faculty/corrections/${id}/verify`, { token: tokens.f1, json: { decision: 'Rejected', remark: 'Class was cancelled' } });
    assert.equal(ok.data.status, 'Rejected');
    const record = await Attendance.findById(ids.cancelled).lean();
    assert.equal(record.status, 'Absent');
  });
});

describe('faculty register', () => {
  test('only the assigned faculty can open or submit a register', async () => {
    const list = await call('GET', '/api/attendance/students?subjectId=T1', { token: tokens.f2 });
    assert.equal(list.status, 403);
    const submit = await call('POST', '/api/attendance', { token: tokens.f2, json: { subjectId: 'T1', attendanceDate: localYmd(0), presentRollnos: [] } });
    assert.equal(submit.status, 403);
  });

  test('a section register saves the students of that section', async () => {
    const res = await call('POST', '/api/attendance', {
      token: tokens.f1, json: { subjectId: 'T1', attendanceDate: localYmd(0), presentRollnos: ['S1'], section: 'A' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.total, 1);
    assert.equal(res.data.present, 1);
    assert.ok(!(await Attendance.exists({ rollno: 'S2', attendanceDate: day(0) })));
  });

  test('a locked register cannot be resubmitted', async () => {
    const res = await call('POST', '/api/attendance', {
      token: tokens.f1, json: { subjectId: 'T1', attendanceDate: localYmd(-10), presentRollnos: [] }
    });
    assert.equal(res.status, 403);
  });
});

describe('study material', () => {
  test('faculty can only publish for subjects they teach; a link needs no file', async () => {
    const denied = await call('POST', '/api/materials', { token: tokens.f1, form: fileForm('n.pdf', '%PDF', 'application/pdf', { title: 'x', subjectId: 'T5' }) });
    assert.equal(denied.status, 403);
    const form = new FormData();
    form.append('title', 'Reference site');
    form.append('subjectId', 'T1');
    form.append('kind', 'Link');
    form.append('linkUrl', 'https://example.org/networks');
    const link = await call('POST', '/api/materials', { token: tokens.f1, form });
    assert.equal(link.status, 201);
  });

  test('students see published material of their enrolled subjects only', async () => {
    const notes = await call('POST', '/api/materials', { token: tokens.f1, form: fileForm('net.pdf', '%PDF-1.4 notes', 'application/pdf', { title: 'Unit 1', subjectId: 'T1' }) });
    assert.equal(notes.status, 201);
    ids.notesUrl = notes.data.fileUrl;
    const hidden = await call('POST', '/api/materials', { token: tokens.f1, form: fileForm('draft.pdf', '%PDF', 'application/pdf', { title: 'Draft', subjectId: 'T1', published: 'false' }) });
    const other = await call('POST', '/api/materials', { token: tokens.f2, form: fileForm('comp.pdf', '%PDF', 'application/pdf', { title: 'Compilers', subjectId: 'T5' }) });

    const list = await call('GET', '/api/materials', { token: tokens.s1 });
    const titles = list.data.map((m) => m.title);
    assert.ok(titles.includes('Unit 1'));
    assert.ok(titles.includes('Reference site'));
    assert.ok(!titles.includes('Draft'));
    assert.ok(!titles.includes('Compilers'));

    const own = await fetch(`${base}${ids.notesUrl}?token=${tokens.s1}`);
    assert.equal(own.status, 200);
    const foreign = await fetch(`${base}${other.data.fileUrl}?token=${tokens.s1}`);
    assert.equal(foreign.status, 404);
    const unpublished = await fetch(`${base}${hidden.data.fileUrl}?token=${tokens.s1}`);
    assert.equal(unpublished.status, 404);
  });
});

describe('assignments', () => {
  test('creation is limited to assigned faculty', async () => {
    const res = await call('POST', '/api/assignments', { token: tokens.f2, json: { subjectId: 'T1', assignmentName: 'Nope' } });
    assert.equal(res.status, 403);
  });

  test('draft, attachment rules, final submit with receipt, no resubmission', async () => {
    const created = await call('POST', '/api/assignments', {
      token: tokens.f1,
      json: {
        subjectId: 'T1', section: 'A', assignmentName: 'Socket lab', description: 'Write a TCP echo server',
        dueDate: localYmd(3), acceptedTypes: ['.pdf'], maxSizeMb: 1, allowResubmission: false, maxMarks: 10
      }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.studentsAssigned, 1, 'only section A');
    ids.master = created.data._id;
    const mine = (await call('GET', '/api/assignments', { token: tokens.s1 })).data.find((a) => a.assignmentName === 'Socket lab');
    ids.assignment = mine._id;
    assert.deepEqual(mine.policy.acceptedTypes, ['.pdf']);
    assert.equal(mine.instructions, 'Write a TCP echo server');

    let res = await call('PUT', `/api/assignments/${ids.assignment}`, { token: tokens.s1, json: { answer: 'draft text', completionStatus: 'Complete' } });
    assert.equal(res.data.submissionStatus, 'Draft');
    assert.equal(res.data.completionStatus, 'Incomplete', 'a draft is never marked complete');

    res = await call('POST', `/api/assignments/${ids.assignment}/attachment`, { token: tokens.s1, form: fileForm('a.txt', 'text', 'text/plain') });
    assert.equal(res.status, 400);
    res = await call('POST', `/api/assignments/${ids.assignment}/attachment`, { token: tokens.s1, form: fileForm('big.pdf', 'x'.repeat(1.2 * 1024 * 1024)) });
    assert.equal(res.status, 400);
    let row = await Assignment.findById(ids.assignment).lean();
    assert.equal(row.draftFile, '');
    assert.equal(row.submittedAt, undefined);

    res = await call('POST', `/api/assignments/${ids.assignment}/attachment`, { token: tokens.s1, form: fileForm('v1.pdf', '%PDF v1') });
    assert.equal(res.status, 200);
    const first = res.data.draftFile;
    res = await call('POST', `/api/assignments/${ids.assignment}/attachment`, { token: tokens.s1, form: fileForm('v2.pdf', '%PDF v2') });
    assert.notEqual(res.data.draftFile, first);
    assert.equal(fs.existsSync(path.join(uploadDir, path.basename(first))), false, 'replaced draft file is removed');
    row = await Assignment.findById(ids.assignment).lean();
    assert.equal(row.submissionStatus, 'Draft');

    res = await call('POST', `/api/assignments/${ids.assignment}/submit`, { token: tokens.s1, json: { answer: 'final text' } });
    assert.equal(res.status, 200);
    assert.ok(res.data.receipt.receiptNo.startsWith('SUB-'));
    assert.equal(res.data.submissionStatus, 'Submitted');
    assert.equal(res.data.submissionName, 'v2.pdf');
    assert.equal(res.data.late, false);

    const again = await call('POST', `/api/assignments/${ids.assignment}/submit`, { token: tokens.s1, json: { answer: 'changed' } });
    assert.equal(again.status, 409);
    const receipt = await call('GET', `/api/assignments/${ids.assignment}/receipt`, { token: tokens.s1 });
    assert.equal(receipt.data.receiptNo, res.data.receipt.receiptNo);
    const foreign = await call('GET', `/api/assignments/${ids.assignment}/receipt`, { token: tokens.s2 });
    assert.equal(foreign.status, 404);
  });

  test('marks and feedback appear only after the faculty publishes them', async () => {
    const tooHigh = await call('PUT', `/api/assignments/${ids.assignment}/grade`, { token: tokens.f1, json: { marks: 11 } });
    assert.equal(tooHigh.status, 400);
    const otherFaculty = await call('PUT', `/api/assignments/${ids.assignment}/grade`, { token: tokens.f2, json: { marks: 5 } });
    assert.equal(otherFaculty.status, 404);
    const graded = await call('PUT', `/api/assignments/${ids.assignment}/grade`, { token: tokens.f1, json: { marks: 8, feedback: 'Handle timeouts' } });
    assert.equal(graded.status, 200);
    let mine = (await call('GET', '/api/assignments', { token: tokens.s1 })).data.find((a) => a._id === ids.assignment);
    assert.equal(mine.marks, null);
    assert.equal(mine.feedback, '');
    await call('PUT', `/api/assignments/master/${ids.master}/publish`, { token: tokens.f1, json: { published: true } });
    mine = (await call('GET', '/api/assignments', { token: tokens.s1 })).data.find((a) => a._id === ids.assignment);
    assert.equal(mine.marks, 8);
    assert.equal(mine.feedback, 'Handle timeouts');
  });

  test('late policy: accepted and marked late inside the late window, refused otherwise', async () => {
    const late = await call('POST', '/api/assignments', {
      token: tokens.f1, json: { subjectId: 'T1', assignmentName: 'Late ok', dueDate: localYmd(-1), allowLate: true, lateUntil: localYmd(2) }
    });
    const closed = await call('POST', '/api/assignments', {
      token: tokens.f1, json: { subjectId: 'T1', assignmentName: 'Closed', dueDate: localYmd(-1) }
    });
    assert.equal(late.status, 201);
    assert.equal(closed.status, 201);
    const list = (await call('GET', '/api/assignments', { token: tokens.s1 })).data;
    const lateRow = list.find((a) => a.assignmentName === 'Late ok');
    const closedRow = list.find((a) => a.assignmentName === 'Closed');
    assert.equal(lateRow.window.late, true);
    const ok = await call('POST', `/api/assignments/${lateRow._id}/submit`, { token: tokens.s1, json: { answer: 'sorry, late' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.late, true);
    const refused = await call('POST', `/api/assignments/${closedRow._id}/submit`, { token: tokens.s1, json: { answer: 'too late' } });
    assert.equal(refused.status, 403);
    const nothing = await call('POST', `/api/assignments/${lateRow._id}/submit`, { token: tokens.s1, json: {} });
    assert.equal(nothing.status, 200, 'resubmission allowed by default inside the window');
  });
});

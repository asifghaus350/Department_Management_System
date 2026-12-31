// Third student portal audit, last cross-module items:
//   X14 the dashboard counted unsubmitted assignments from earlier semesters
//   X16 the My Requests link of an admit-card correction had no session
//   X17 some student pages did not refresh live after another office decided
// (X13 and X15 were fixed by C1 and C9.) Isolated database: dms_x14to17_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { affectedQuery, mutationDomains } from '../../../client/src/api/syncPolicy.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const Assignment = await model('Assignment');
const AdmitCardCorrection = await model('AdmitCardCorrection');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_x14to17_${process.pid}_${Date.now()}`;
const S1 = 'CSE-S1';
const S2 = 'CSE-S2';
let server;
let base;
let token;

async function call(method, url, { json } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', collegeId: 'MAIN' });
  await Semester.create([
    { semesterId: S1, name: 'Semester 1', courseId: 'CSE' },
    { semesterId: S2, name: 'Semester 2', courseId: 'CSE' }
  ]);
  await Subject.create([
    { subjectId: 'OLD1', name: 'Programming', semesterId: S1, courseId: 'CSE', type: 'Theory' },
    { subjectId: 'NEW1', name: 'Data Structures', semesterId: S2, courseId: 'CSE', type: 'Theory' }
  ]);
  // Promoted from S1 to S2.
  await Student.create({
    rollno: 'X14-P', name: 'Promoted', password, courseId: 'CSE', semesterId: S2, section: 'A', labGroup: '',
    session: '2025-29', enrolmentStatus: 'Active', collegeId: 'MAIN',
    semesterHistory: [{ semesterId: S1, section: 'A', until: new Date(Date.now() - 10 * 864e5) }]
  });
  const due = (days) => new Date(Date.now() + days * 864e5);
  await Assignment.create([
    { rollno: 'X14-P', assignmentName: 'Old unsubmitted', subjectId: 'OLD1', semesterId: S1, dueDate: due(-30), collegeId: 'MAIN' },
    { rollno: 'X14-P', assignmentName: 'Current', subjectId: 'NEW1', semesterId: S2, dueDate: due(5), collegeId: 'MAIN' },
    // A legacy row saved before assignments carried a semester.
    { rollno: 'X14-P', assignmentName: 'Legacy current', subjectId: 'NEW1', dueDate: due(6), collegeId: 'MAIN' },
    { rollno: 'X14-P', assignmentName: 'Legacy old', subjectId: 'OLD1', dueDate: due(-40), collegeId: 'MAIN' }
  ]);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usertype: 'student', username: 'X14-P', password: 'pass1234' })
  });
  token = (await res.json()).token;
  assert.ok(token);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X14 dashboard pending assignments', () => {
  test('only the current semester counts; earlier work stays on the Assignments page', async () => {
    const dash = await call('GET', '/api/dashboard/student');
    assert.equal(dash.status, 200, dash.text);
    assert.equal(dash.data.assignments.pending, 2);
    assert.deepEqual(dash.data.assignments.items.map((a) => a.title).sort(), ['Current', 'Legacy current']);
    assert.ok(dash.data.assignments.items.every((a) => !a.overdue), 'no old overdue item');

    const page = await call('GET', '/api/assignments');
    assert.equal(page.status, 200, page.text);
    assert.equal(page.data.length, 4, 'history is still listed');
  });
});

describe('X16 admit-card correction link', () => {
  test('My Requests opens the correction in its own session', async () => {
    await AdmitCardCorrection.create({
      rollno: 'X14-P', sessionId: 'MID 2026/1', reference: 'ADC-X16', field: 'Name',
      currentValue: 'Promoted', requestedValue: 'Promoted Student'
    });
    const res = await call('GET', '/api/student/requests');
    assert.equal(res.status, 200, res.text);
    const row = res.data.find((r) => r.kind === 'admitCard');
    assert.ok(row, res.text);
    assert.equal(row.link, '/student/exams?sessionId=MID%202026%2F1&tab=requests');
  });
});

describe('X17 live refresh after another office decides', () => {
  const id = '6650f0f0f0f0f0f0f0f0f0f0';
  const expected = {
    '/api/student/requests': [
      `/api/hod/electives/${id}/review`, `/api/admin/electives/${id}/review`,
      `/api/student/results/revaluation-requests/${id}/review`,
      `/api/fees/payments/${id}/verify`, `/api/accounts/payments/${id}/verify`,
      `/api/exam-cell/registrations/${id}/review`, `/api/transport/passes/${id}`,
      `/api/admin/placements/applications/${id}/status`, `/api/admin/projects/submissions/${id}/review`,
      '/api/exam-cell/admit/reissue', '/api/exam-authority/admit/reissue'
    ],
    '/api/support/mine': [`/api/student/results/revaluation-requests/${id}/review`],
    '/api/student/exams?sessionId=S1': [
      `/api/attendance/sessions/${id}/finalize`, `/api/hod/electives/${id}/review`,
      `/api/admin/electives/${id}/review`, `/api/support/${id}/decide`
    ],
    '/api/student/exam-options': [
      `/api/attendance/sessions/${id}/finalize`, `/api/hod/electives/${id}/review`, `/api/support/${id}/decide`
    ],
    '/api/profile': [`/api/profile-requests/${id}/review`, `/api/support/${id}/decide`],
    '/api/fees/me': [`/api/support/${id}/decide`],
    '/api/certificates': [`/api/fees/payments/${id}/verify`, `/api/accounts/payments/${id}/verify`]
  };

  for (const [query, writes] of Object.entries(expected)) {
    test(`${query} refreshes after each deciding office's write`, () => {
      for (const write of writes) assert.equal(affectedQuery(query, write), true, `${query} <= ${write}`);
    });
  }

  test('unrelated writes still do not refresh these pages', () => {
    assert.equal(affectedQuery('/api/fees/me', '/api/assignments'), false);
    assert.equal(affectedQuery('/api/certificates', '/api/assignments'), false);
    assert.equal(affectedQuery('/api/profile', '/api/assignments'), false);
  });

  test('a document complaint write changes both exams and requests', () => {
    const domains = mutationDomains(`/api/document-complaints/${id}/decide`);
    assert.ok(domains.has('exams'));
    assert.ok(domains.has('requests'));
  });
});

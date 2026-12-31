// Student portal third audit, client items C1–C11 (Student_Portal_Issue_List.md,
// section "Third audit"). Only the items with a server part are tested here:
// C1 (dashboard request count), C2 (dashboard attendance %), C8 (offline
// payment date) and C9 (dashboard admit paper count). The rest are UI-only.
// Isolated database: dms_stuc3_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { academicToday } = await import('../../src/utils/academicTime.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const Attendance = await model('Attendance');
const ExamSession = await model('ExamSession');
const Exam = await model('Exam');
const FeeStructure = await model('FeeStructure');
const LeaveRequest = await model('LeaveRequest');
const RevaluationRequest = await model('RevaluationRequest');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stuc3_${process.pid}_${Date.now()}`;
const DAY = 86400000;
const TZ = 'Asia/Kolkata';
let server;
let base;
let token;

async function call(method, url, { json } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', minAttendance: 75, academicTimezone: TZ });
  await Course.create({ courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' });
  await Semester.create([
    { semesterId: 'CSE-S5', name: 'S5', courseId: 'CSE' },
    { semesterId: 'CSE-S6', name: 'S6', courseId: 'CSE' }
  ]);
  await Subject.create([
    { subjectId: 'T1', name: 'Theory One', semesterId: 'CSE-S5', type: 'Theory' },
    { subjectId: 'T2', name: 'Theory Two', semesterId: 'CSE-S5', type: 'Theory' },
    { subjectId: 'EL', name: 'Elective not chosen', semesterId: 'CSE-S5', type: 'Elective', electiveGroup: 'G' },
    { subjectId: 'X6', name: 'Other semester', semesterId: 'CSE-S6', type: 'Theory' }
  ]);
  await Student.create({
    rollno: 'SC', name: 'Student C', password, courseId: 'CSE', schoolId: 'ENG',
    semesterId: 'CSE-S5', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active'
  });

  // T1: 1 of 1 (100%), T2: 1 of 4 (25%). Unweighted mean 63%, weighted 40%.
  const day = (n) => new Date(Date.now() - n * DAY);
  await Attendance.create([
    { facultyId: 'F1', rollno: 'SC', subjectId: 'T1', semesterId: 'CSE-S5', attendanceDate: day(2), status: 'Present', collegeId: 'MAIN', section: 'A' },
    { facultyId: 'F1', rollno: 'SC', subjectId: 'T2', semesterId: 'CSE-S5', attendanceDate: day(2), status: 'Present', collegeId: 'MAIN', section: 'A' },
    { facultyId: 'F1', rollno: 'SC', subjectId: 'T2', semesterId: 'CSE-S5', attendanceDate: day(3), status: 'Absent', collegeId: 'MAIN', section: 'A' },
    { facultyId: 'F1', rollno: 'SC', subjectId: 'T2', semesterId: 'CSE-S5', attendanceDate: day(4), status: 'Absent', collegeId: 'MAIN', section: 'A' },
    { facultyId: 'F1', rollno: 'SC', subjectId: 'T2', semesterId: 'CSE-S5', attendanceDate: day(5), status: 'Absent', collegeId: 'MAIN', section: 'A' }
  ]);

  // The session holds the student's two papers, an elective they did not
  // choose and another semester's paper.
  await ExamSession.create({
    sessionId: 'EX-S5', name: 'S5 End term', academicYear: '2026-27', semesterId: 'CSE-S5', courseId: 'CSE',
    status: 'Published', active: true, schedulePublished: true
  });
  const examDay = (n) => new Date(Date.now() + n * DAY);
  await Exam.create([
    { sessionId: 'EX-S5', subjectId: 'T1', subjectName: 'Theory One', date: examDay(10), time: '10:00' },
    { sessionId: 'EX-S5', subjectId: 'T2', subjectName: 'Theory Two', date: examDay(11), time: '10:00' },
    { sessionId: 'EX-S5', subjectId: 'EL', subjectName: 'Elective not chosen', date: examDay(12), time: '10:00' },
    { sessionId: 'EX-S5', subjectId: 'X6', subjectName: 'Other semester', date: examDay(13), time: '10:00' }
  ]);

  // One request "Pending", one "Under Review": both await a decision.
  await LeaveRequest.create({
    applicantId: 'SC', applicantName: 'Student C', role: 'student', type: 'Leave',
    fromDate: new Date(Date.now() + 40 * DAY), toDate: new Date(Date.now() + 41 * DAY), reason: 'Family function', status: 'Pending'
  });
  await RevaluationRequest.create({ rollno: 'SC', subjectId: 'T1', sessionId: 'EX-OLD', reason: 'Recheck', status: 'Under Review' });

  await FeeStructure.create({ courseId: 'CSE', semesterId: 'CSE-S5', heads: [{ name: 'Tuition', amount: 10000 }], dueDate: new Date(Date.now() + 30 * DAY) });

  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usertype: 'student', username: 'SC', password: 'pass1234' })
  });
  assert.equal(res.status, 200);
  token = (await res.json()).token;
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('C1 + C2 + C9 student dashboard figures', () => {
  test('C1: every request awaiting a decision is counted, not only "pending"', async () => {
    const res = await call('GET', '/api/dashboard/student');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.requests.ok, true);
    assert.equal(res.data.requests.pending, 2, 'Pending leave + Under Review revaluation');
    const page = await call('GET', '/api/student/requests');
    assert.equal(page.status, 200, page.text);
    const open = page.data.filter((r) => r.state === 'open').length;
    assert.equal(res.data.requests.pending, open, 'same count as the My Requests page');
  });

  test('C2: dashboard attendance % is class-count weighted, as on the Attendance page', async () => {
    const [dash, page] = await Promise.all([call('GET', '/api/dashboard/student'), call('GET', '/api/student/attendance')]);
    assert.equal(dash.status, 200, dash.text);
    assert.equal(page.status, 200, page.text);
    assert.equal(dash.data.attendance.average, 40, '2 of 5 classes');
    assert.equal(dash.data.attendance.average, page.data.overall.percentage);
  });

  test("C9: admit paper count is the student's own papers only", async () => {
    const res = await call('GET', '/api/dashboard/student');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.admit.ok, true);
    assert.equal(res.data.admit.sessionId, 'EX-S5');
    assert.equal(res.data.admit.papers, 2, 'T1 and T2; not the unchosen elective or the other semester paper');
  });
});

describe('C8 offline payment date', () => {
  test('academicToday is the calendar date in the college time zone', () => {
    // 20:00 UTC on 30 Dec is 01:30 IST on 31 Dec.
    assert.equal(academicToday(TZ, new Date('2026-12-30T20:00:00Z')), '2026-12-31');
    assert.equal(academicToday(TZ, new Date('2026-12-30T18:00:00Z')), '2026-12-30');
    assert.equal(academicToday('America/New_York', new Date('2026-12-31T03:00:00Z')), '2026-12-30');
  });

  test("today's date in the college time zone is accepted; tomorrow is refused", async () => {
    const today = academicToday(TZ);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
    const claim = (paidOn, reference) => call('POST', '/api/fees/offline-claims', {
      json: { amount: 1000, mode: 'UPI', reference, paidOn }
    });
    const future = await claim(tomorrow, 'UTR-C8-FUTURE');
    assert.equal(future.status, 400, future.text);
    assert.match(future.data.message, /payment date/i);
    const ok = await claim(today, 'UTR-C8-TODAY');
    assert.equal(ok.status, 201, ok.text);
  });
});

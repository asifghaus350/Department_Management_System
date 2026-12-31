// Phase 1 / Step 04.7 - attendance register behaviour added in this step:
// configured Late/Excused statuses, complete-roster validation, drafts,
// faculty remarks privacy, time-window/backdate policy, explicit session
// opening, class delivery confirmation, correction return/resubmit,
// self-approval and stale-target guards, and shortage alert de-duplication.
// Isolated database: dms_att047_<pid>_<timestamp>. Never touches shared data.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: AttendanceSession } = await import('../../src/models/AttendanceSession.js');
const { default: AttendanceCorrection } = await import('../../src/models/AttendanceCorrection.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: HodPermission } = await import('../../src/models/HodPermission.js');
const { default: Setting } = await import('../../src/models/Setting.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_att047_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};

const pad = (n) => String(n).padStart(2, '0');
const dateOffset = (offset) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const utcDay = (key) => new Date(`${key}T00:00:00.000Z`);
const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

const setPolicy = (patch) => Setting.updateOne({ key: 'global' }, { $set: patch });
const submit = (token, json) => call('POST', '/api/attendance', { token, json: { section: 'A', ...json } });

function alloc(facultyId, subjectId) {
  const identity = ['MAIN', 'ENG', 'CSE', '', '', 'CSE-S3', 'A', '', subjectId, facultyId, 'Theory'];
  return TeachingAllocation.create({
    facultyId, facultyName: facultyId, courseId: 'CSE', collegeId: 'MAIN', schoolId: 'ENG',
    semesterId: 'CSE-S3', subjectId, subjectName: subjectId, section: 'A', labGroup: '', batch: '',
    status: 'Approved', startDate: new Date('2020-01-01T00:00:00.000Z'), endDate: null,
    approvedBy: 'HD-CSE', approvedAt: new Date(), teachingComponent: 'Theory',
    identityCore: identity.join('|'), identityKey: [...identity, '2020-01-01'].join('|')
  });
}

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
function weeklySlots(subjectId, startTime, endTime, roomno) {
  return Timetable.create(DAYS.map((dayName) => ({
    semesterId: 'CSE-S3', courseId: 'CSE', collegeId: 'MAIN', subjectId, day: dayName,
    startTime, endTime, time: `${startTime} - ${endTime}`, roomno, section: 'A',
    classType: 'Lecture', facultyId: 'F1', status: 'Approved', remark: '',
    approvedBy: 'HD-CSE', approvedAt: new Date(), publishedBy: 'HD-CSE', publishedAt: new Date(), createdBy: 'fixture'
  })));
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([
    Timetable.init(), TeachingAllocation.init(), Attendance.init(), AttendanceSession.init(),
    AttendanceCorrection.init(), Notification.init(), Setting.init()
  ]);
  const p = await bcrypt.hash('pass1234', 4);
  // The register lock is widened so the fixture can use several past dates;
  // every other attendance policy starts at its shipped default.
  await Setting.create({ key: 'global', attendanceLockDays: 30, minAttendance: 75 });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' });
  await Semester.create({ semesterId: 'CSE-S3', name: 'CSE S3', courseId: 'CSE' });
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'CN', name: 'Computer Networks', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'OS', name: 'Operating Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 }
  ]);
  await Admin.create({ username: 'ADM', name: 'Admin', password: p, collegeId: 'MAIN' });
  await Hod.create({ hodId: 'HD-CSE', name: 'CSE HOD', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' });
  await Faculty.create([
    { facultyId: 'F1', name: 'Prof One', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F2', name: 'Prof Two', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' }
  ]);
  await Student.create([
    { rollno: 'S1', name: 'Student One', password: p, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'S2', name: 'Student Two', password: p, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'S3', name: 'Student Three', password: p, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'B', collegeId: 'MAIN', enrolmentStatus: 'Active' }
  ]);
  await HodPermission.create({ departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true });
  await Promise.all([alloc('F1', 'DBMS'), alloc('F1', 'CN'), alloc('F1', 'OS')]);
  await weeklySlots('DBMS', '09:00', '10:00', 'R1');
  await weeklySlots('CN', '11:00', '12:00', 'R2');
  await weeklySlots('OS', '23:58', '23:59', 'R3');

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.hod = await login('hod', 'HD-CSE');
  tokens.f1 = await login('faculty', 'F1');
  tokens.f2 = await login('faculty', 'F2');
  tokens.s1 = await login('student', 'S1');
  tokens.s2 = await login('student', 'S2');
});

after(async () => {
  try { await mongoose.connection.dropDatabase(); } catch { /* setup may have failed before connect */ }
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('ATT047 status policy and roster validation', () => {
  test('ATT01 roster exposes the configured status policy (Present/Absent by default)', async () => {
    const res = await call('GET', `/api/attendance/students?subjectId=DBMS&section=A&date=${dateOffset(-1)}`, { token: tokens.f1 });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data.statusPolicy.allowed, ['Present', 'Absent']);
    assert.equal(res.data.statusPolicy.requireCompleteRoster, true);
    assert.deepEqual(res.data.students.map((s) => s.rollno).sort(), ['S1', 'S2']);
  });

  test('ATT02 Late is rejected while the institution has not enabled it', async () => {
    const res = await submit(tokens.f1, {
      subjectId: 'DBMS', attendanceDate: dateOffset(-1),
      records: [{ rollno: 'S1', status: 'Late' }, { rollno: 'S2', status: 'Present' }]
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'STATUS_NOT_ALLOWED');
    assert.equal(await Attendance.countDocuments({ attendanceDate: utcDay(dateOffset(-1)) }), 0);
  });

  test('ATT03 duplicate and out-of-roster students are rejected', async () => {
    const dup = await submit(tokens.f1, {
      subjectId: 'DBMS', attendanceDate: dateOffset(-1),
      records: [{ rollno: 'S1', status: 'Present' }, { rollno: 'S1', status: 'Absent' }, { rollno: 'S2', status: 'Present' }]
    });
    assert.equal(dup.status, 400);
    assert.equal(dup.data.code, 'DUPLICATE_STUDENT');
    const outsider = await submit(tokens.f1, {
      subjectId: 'DBMS', attendanceDate: dateOffset(-1),
      records: [{ rollno: 'S1', status: 'Present' }, { rollno: 'S2', status: 'Present' }, { rollno: 'S3', status: 'Present' }]
    });
    assert.ok(outsider.status >= 400 && outsider.status < 500, JSON.stringify(outsider.data));
    assert.equal(await Attendance.countDocuments({ rollno: 'S3' }), 0);
  });

  test('ATT04 a final submission with unmarked students fails; a partial draft is kept', async () => {
    const date = dateOffset(-2);
    const incomplete = await submit(tokens.f1, { subjectId: 'DBMS', attendanceDate: date, records: [{ rollno: 'S1', status: 'Absent' }] });
    assert.equal(incomplete.status, 400);
    assert.equal(incomplete.data.code, 'INCOMPLETE_ROSTER');
    assert.deepEqual(incomplete.data.unmarked, ['S2']);
    assert.equal(await Attendance.countDocuments({ attendanceDate: utcDay(date) }), 0, 'unmarked students are never saved as absent');

    const draft = await submit(tokens.f1, { subjectId: 'DBMS', attendanceDate: date, draft: true, action: 'draft', records: [{ rollno: 'S1', status: 'Absent' }] });
    assert.equal(draft.status, 200, JSON.stringify(draft.data));
    assert.equal(draft.data.draft, true);
    assert.equal(draft.data.unmarked, 1);
    const resumed = await call('GET', `/api/attendance/students?subjectId=DBMS&section=A&date=${date}`, { token: tokens.f1 });
    const byRoll = Object.fromEntries(resumed.data.students.map((s) => [s.rollno, s.status]));
    assert.deepEqual(byRoll, { S1: 'Absent', S2: '' });

    const complete = await submit(tokens.f1, {
      subjectId: 'DBMS', attendanceDate: date,
      records: [{ rollno: 'S1', status: 'Absent' }, { rollno: 'S2', status: 'Present' }]
    });
    assert.equal(complete.status, 200, JSON.stringify(complete.data));
    assert.equal(await Attendance.countDocuments({ attendanceDate: utcDay(date), subjectId: 'DBMS' }), 2);
  });

  test('ATT05 enabled Late/Excused are stored; Late counts as attended, remarks stay private', async () => {
    await setPolicy({ attendanceLateEnabled: true, attendanceExcusedEnabled: true, attendanceLateWeight: 0.5 });
    const date = dateOffset(-1);
    const res = await submit(tokens.f1, {
      subjectId: 'DBMS', attendanceDate: date,
      records: [{ rollno: 'S1', status: 'Late', remark: 'Arrived 15 minutes late' }, { rollno: 'S2', status: 'Excused' }]
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.present, 1, 'Late counts as attended');
    const late = await Attendance.findOne({ rollno: 'S1', attendanceDate: utcDay(date) }).lean();
    assert.equal(late.status, 'Late');
    assert.equal(late.remark, 'Arrived 15 minutes late');
    const session = await AttendanceSession.findOne({ subjectId: 'DBMS', attendanceDate: utcDay(date) }).lean();
    assert.equal(session.lateCount, 1);
    assert.equal(session.excusedCount, 1);

    const facultyView = await call('GET', `/api/attendance/students?subjectId=DBMS&section=A&date=${date}`, { token: tokens.f1 });
    assert.equal(facultyView.data.students.find((s) => s.rollno === 'S1').remark, 'Arrived 15 minutes late');
    const studentList = await call('GET', '/api/attendance', { token: tokens.s1 });
    assert.equal(studentList.status, 200);
    assert.ok(studentList.data.length > 0);
    assert.ok(studentList.data.every((r) => !('remark' in r)), 'faculty remark must not reach the student');
    const portal = await call('GET', '/api/student/attendance', { token: tokens.s1 });
    assert.equal(portal.status, 200);
    assert.ok(!JSON.stringify(portal.data).includes('Arrived 15 minutes late'));
  });

  test('ATT06 Late weight and Excused exclusion drive the student percentage', async () => {
    // S1 on DBMS: Absent (-2) + Late at 0.5 credit (-1) = 0.5 / 2 = 25%.
    // S2 on DBMS: Present (-2) + Excused excluded (-1) = 1 / 1 = 100%.
    const s1 = await call('GET', '/api/student/attendance', { token: tokens.s1 });
    const s1Dbms = s1.data.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(s1Dbms.total, 2);
    assert.equal(s1Dbms.late, 1);
    assert.equal(s1Dbms.credited, 0.5);
    assert.equal(s1Dbms.percentage, 25);
    assert.equal(s1Dbms.short, true);
    const s2 = await call('GET', '/api/student/attendance', { token: tokens.s2 });
    const s2Dbms = s2.data.subjects.find((s) => s.subjectId === 'DBMS');
    assert.equal(s2Dbms.total, 1);
    assert.equal(s2Dbms.excused, 1);
    assert.equal(s2Dbms.percentage, 100);
    await setPolicy({ attendanceLateWeight: 1 });
  });
});

describe('ATT047 time window and backdate policy', () => {
  test('ATT07 a configured backdate limit blocks older registers', async () => {
    await setPolicy({ attendanceMaxBackdateDays: 2 });
    try {
      const res = await submit(tokens.f1, {
        subjectId: 'DBMS', attendanceDate: dateOffset(-6),
        records: [{ rollno: 'S1', status: 'Present' }, { rollno: 'S2', status: 'Present' }]
      });
      assert.equal(res.status, 403);
      assert.equal(res.data.code, 'BACKDATE_NOT_ALLOWED');
    } finally {
      await setPolicy({ attendanceMaxBackdateDays: null });
    }
  });

  test('ATT08 a configured close-after window blocks late marking', async () => {
    await setPolicy({ attendanceCloseAfterMinutes: 0 });
    try {
      const res = await submit(tokens.f1, {
        subjectId: 'DBMS', attendanceDate: dateOffset(-6),
        records: [{ rollno: 'S1', status: 'Present' }, { rollno: 'S2', status: 'Present' }]
      });
      assert.equal(res.status, 403);
      assert.equal(res.data.code, 'ATTENDANCE_WINDOW_CLOSED');
    } finally {
      await setPolicy({ attendanceCloseAfterMinutes: null });
    }
  });

  test('ATT09 a configured open-before window blocks marking before the class', async (t) => {
    if (nowMinutes() >= 23 * 60 + 57) { t.skip('the 23:58 fixture class is about to start'); return; }
    await setPolicy({ attendanceOpenBeforeMinutes: 0 });
    try {
      const res = await call('POST', '/api/attendance/sessions/open', {
        token: tokens.f1, json: { subjectId: 'OS', date: dateOffset(0), section: 'A' }
      });
      assert.equal(res.status, 403);
      assert.equal(res.data.code, 'ATTENDANCE_NOT_OPEN');
    } finally {
      await setPolicy({ attendanceOpenBeforeMinutes: null });
    }
  });

  test('ATT10 with no window configured past registers stay open (shipped default)', async () => {
    const res = await submit(tokens.f1, {
      subjectId: 'DBMS', attendanceDate: dateOffset(-6),
      records: [{ rollno: 'S1', status: 'Present' }, { rollno: 'S2', status: 'Present' }]
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  });
});

describe('ATT047 session opening and delivery confirmation', () => {
  test('ATT11 opening a register is idempotent, audited and limited to the assigned faculty', async () => {
    const date = dateOffset(0);
    const denied = await call('POST', '/api/attendance/sessions/open', { token: tokens.f2, json: { subjectId: 'DBMS', date, section: 'A' } });
    assert.equal(denied.status, 403);
    const future = await call('POST', '/api/attendance/sessions/open', { token: tokens.f1, json: { subjectId: 'DBMS', date: dateOffset(2), section: 'A' } });
    assert.equal(future.status, 400);
    const opened = await call('POST', '/api/attendance/sessions/open', { token: tokens.f1, json: { subjectId: 'DBMS', date, section: 'A' } });
    assert.equal(opened.status, 201, JSON.stringify(opened.data));
    assert.equal(opened.data.session.status, 'Open');
    assert.equal(opened.data.session.openedBy, 'F1');
    const again = await call('POST', '/api/attendance/sessions/open', { token: tokens.f1, json: { subjectId: 'DBMS', date, section: 'A' } });
    assert.equal(again.status, 200);
    assert.equal(again.data.opened, false);
    assert.equal(String(again.data.session._id), String(opened.data.session._id));
    assert.equal(await AttendanceSession.countDocuments({ subjectId: 'DBMS', attendanceDate: utcDay(date) }), 1);
    assert.equal(await AuditLog.countDocuments({ action: 'attendance-opened', entityId: String(opened.data.session._id) }), 1);
  });

  test('ATT12 an opened register is submitted through the same session', async () => {
    const date = dateOffset(0);
    const res = await submit(tokens.f1, {
      subjectId: 'DBMS', attendanceDate: date,
      records: [{ rollno: 'S1', status: 'Present' }, { rollno: 'S2', status: 'Absent' }]
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const sessions = await AttendanceSession.find({ subjectId: 'DBMS', attendanceDate: utcDay(date) }).lean();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].status, 'Submitted');
    assert.equal(sessions[0].deliveryConfirmed, true, 'by default the submitted register confirms delivery');
  });

  test('ATT13 delivery confirmation validates input, is idempotent and audited', async () => {
    const session = await AttendanceSession.findOne({ subjectId: 'DBMS', attendanceDate: utcDay(dateOffset(0)) }).lean();
    const url = `/api/attendance/sessions/${session._id}/delivery`;
    const bad = await call('POST', url, { token: tokens.f1, json: { topicCovered: 'Normalization', deliveredMinutes: 0 } });
    assert.equal(bad.status, 400);
    const noTopic = await call('POST', url, { token: tokens.f1, json: { deliveredMinutes: 50 } });
    assert.equal(noTopic.status, 400);
    const other = await call('POST', url, { token: tokens.f2, json: { topicCovered: 'Normalization', deliveredMinutes: 50 } });
    assert.equal(other.status, 403);
    const ok = await call('POST', url, { token: tokens.f1, json: { topicCovered: 'Normalization', deliveredMinutes: 50, actualStartTime: '09:05', actualEndTime: '09:55' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.session.deliveredMinutes, 50);
    assert.equal(ok.data.session.deliveryConfirmedBy, 'F1');
    const replay = await call('POST', url, { token: tokens.f1, json: { topicCovered: 'Normalization', deliveredMinutes: 50 } });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.replayed, true);
    const audits = await AuditLog.find({ entityId: String(session._id), action: /class-delivery/ }).lean();
    assert.equal(audits.length, 1, 'a replay writes no second audit entry');
    assert.equal(audits[0].updatedValues?.deliveredMinutes, 50);
    const unsubmitted = await call('POST', '/api/attendance/sessions/open', { token: tokens.f1, json: { subjectId: 'CN', date: dateOffset(0), section: 'A' } });
    const early = await call('POST', `/api/attendance/sessions/${unsubmitted.data.session._id}/delivery`, { token: tokens.f1, json: { topicCovered: 'Routing', deliveredMinutes: 50 } });
    assert.equal(early.status, 409);
    assert.equal(early.data.code, 'REGISTER_NOT_SUBMITTED');
  });

  test('ATT14 when delivery confirmation is required, submission alone does not confirm it', async () => {
    await setPolicy({ workloadDeliveryRequiresConfirmation: true });
    try {
      const date = dateOffset(-7);
      const res = await submit(tokens.f1, {
        subjectId: 'DBMS', attendanceDate: date,
        records: [{ rollno: 'S1', status: 'Present' }, { rollno: 'S2', status: 'Present' }]
      });
      assert.equal(res.status, 200, JSON.stringify(res.data));
      const session = await AttendanceSession.findOne({ subjectId: 'DBMS', attendanceDate: utcDay(date) }).lean();
      assert.equal(session.deliveryConfirmed, false);
    } finally {
      await setPolicy({ workloadDeliveryRequiresConfirmation: false });
    }
  });
});

describe('ATT047 correction return, resubmit and guards', () => {
  let correctionId;
  // Faculty decide corrections on open registers themselves; once a register
  // is locked a verified correction goes to the HOD. Lock the -2 register.
  before(() => setPolicy({ attendanceLockDays: 1 }));
  after(() => setPolicy({ attendanceLockDays: 30 }));

  test('ATT15 the HOD returns a request; only its requester can resubmit it, once', async () => {
    const record = await Attendance.findOne({ rollno: 'S1', subjectId: 'DBMS', attendanceDate: utcDay(dateOffset(-2)) }).lean();
    assert.equal(record.status, 'Absent');
    const raised = await call('POST', `/api/student/attendance/${record._id}/correction`, {
      token: tokens.s1, json: { reason: 'I was present in the class', newStatus: 'Present' }
    });
    assert.equal(raised.status, 201, JSON.stringify(raised.data));
    correctionId = raised.data._id;
    const verified = await call('PUT', `/api/faculty/corrections/${correctionId}/verify`, { token: tokens.f1, json: { decision: 'Verified', remark: 'Confirmed' } });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));
    assert.equal(verified.data.stage, 'HOD', 'a locked register sends the verified request to the HOD');

    const noReason = await call('PUT', `/api/hod/corrections/${correctionId}/review`, { token: tokens.hod, json: { status: 'Returned' } });
    assert.equal(noReason.status, 400);
    const returned = await call('PUT', `/api/hod/corrections/${correctionId}/review`, { token: tokens.hod, json: { status: 'Returned', remark: 'Attach the lab sign-in sheet' } });
    assert.equal(returned.status, 200, JSON.stringify(returned.data));
    const doc = await AttendanceCorrection.findById(correctionId).lean();
    assert.equal(doc.status, 'Returned');
    assert.ok(await Notification.exists({ recipient: 'S1', category: 'attendance', message: /sign-in sheet|returned/i }));

    // A stranger is still refused; since L7 (Student_Portal_Issue_List.md) the
    // refusal is 404 so it does not reveal that the request exists.
    const stranger = await call('POST', `/api/student/corrections/${correctionId}/resubmit`, { token: tokens.s2, json: { reason: 'Not mine' } });
    assert.equal(stranger.status, 404);
    assert.equal((await AttendanceCorrection.findById(correctionId).lean()).status, 'Returned', 'the stranger changed nothing');
    const resubmitted = await call('POST', `/api/student/corrections/${correctionId}/resubmit`, { token: tokens.s1, json: { reason: 'Sign-in sheet row 12 attached', evidence: 'Sheet row 12' } });
    assert.equal(resubmitted.status, 200, JSON.stringify(resubmitted.data));
    assert.equal(resubmitted.data.status, 'Pending');
    const twice = await call('POST', `/api/student/corrections/${correctionId}/resubmit`, { token: tokens.s1, json: { reason: 'Again' } });
    assert.equal(twice.status, 409);
    assert.equal((await Attendance.findById(record._id).lean()).status, 'Absent', 'nothing changes before approval');
  });

  test('ATT16 approval is refused when the attendance changed since the request', async () => {
    const doc = await AttendanceCorrection.findById(correctionId).lean();
    await Attendance.updateOne({ _id: doc.attendanceId }, { $set: { status: 'Present' } });
    const stale = await call('PUT', `/api/hod/corrections/${correctionId}/review`, { token: tokens.hod, json: { status: 'Approved', remark: 'ok' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, 'CORRECTION_TARGET_CHANGED');
    await Attendance.updateOne({ _id: doc.attendanceId }, { $set: { status: 'Absent' } });
  });

  test('ATT17 approval applies the change once and audits previous/updated values', async () => {
    const approved = await call('PUT', `/api/hod/corrections/${correctionId}/review`, { token: tokens.hod, json: { status: 'Approved', remark: 'Evidence verified' } });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    const doc = await AttendanceCorrection.findById(correctionId).lean();
    assert.equal(doc.status, 'Approved');
    assert.equal(doc.appliedValues?.previousStatus, 'Absent');
    assert.equal(doc.appliedValues?.updatedStatus, 'Present');
    assert.equal((await Attendance.findById(doc.attendanceId).lean()).status, 'Present');
    const audit = await AuditLog.findOne({ entityId: String(correctionId), toStatus: 'Approved' }).lean();
    assert.ok(audit, 'approval is audited');
    assert.ok(!JSON.stringify(audit).match(/password|token/i));
    const replay = await call('PUT', `/api/hod/corrections/${correctionId}/review`, { token: tokens.hod, json: { status: 'Approved', remark: 'again' } });
    assert.equal(replay.status, 400);
  });

  test('ATT18 nobody decides a correction they raised themselves', async () => {
    const record = await Attendance.findOne({ rollno: 'S2', subjectId: 'DBMS', attendanceDate: utcDay(dateOffset(-2)) }).lean();
    const own = await AttendanceCorrection.create({
      attendanceId: record._id, facultyId: 'F1', rollno: 'S2', subjectId: 'DBMS', collegeId: 'MAIN',
      attendanceDate: record.attendanceDate, oldStatus: 'Present', newStatus: 'Absent',
      reason: 'Raised by the reviewer', raisedBy: 'faculty', requestedBy: 'HD-CSE', status: 'Pending', stage: 'HOD'
    });
    const res = await call('PUT', `/api/hod/corrections/${own._id}/review`, { token: tokens.hod, json: { status: 'Approved', remark: 'self' } });
    assert.equal(res.status, 403);
    assert.equal(res.data.code, 'SELF_APPROVAL');
  });

  test('ATT19 correction window and student-request switch are enforced', async () => {
    const record = await Attendance.findOne({ rollno: 'S1', subjectId: 'DBMS', attendanceDate: utcDay(dateOffset(-6)) }).lean();
    await setPolicy({ attendanceCorrectionWindowDays: 1 });
    try {
      const closed = await call('POST', `/api/student/attendance/${record._id}/correction`, { token: tokens.s1, json: { reason: 'Please check this entry', newStatus: 'Absent' } });
      assert.equal(closed.status, 403);
      assert.equal(closed.data.code, 'CORRECTION_WINDOW_CLOSED');
    } finally {
      await setPolicy({ attendanceCorrectionWindowDays: null });
    }
    await setPolicy({ attendanceStudentCorrections: false });
    try {
      const off = await call('POST', `/api/student/attendance/${record._id}/correction`, { token: tokens.s1, json: { reason: 'Please check this entry', newStatus: 'Absent' } });
      assert.equal(off.status, 403);
      assert.equal(off.data.code, 'STUDENT_CORRECTIONS_DISABLED');
    } finally {
      await setPolicy({ attendanceStudentCorrections: true });
    }
  });
});

describe('ATT047 shortage alerts', () => {
  const mark = (offset, s1) => submit(tokens.f1, {
    subjectId: 'CN', attendanceDate: dateOffset(offset),
    records: [{ rollno: 'S1', status: s1 }, { rollno: 'S2', status: 'Present' }]
  });
  const alerts = (rollno) => Notification.find({ recipient: rollno, recordId: /^shortage:CN:/ }).lean();

  test('ATT20 one alert per subject and percentage; a further change re-alerts', async () => {
    assert.equal((await mark(-3, 'Absent')).status, 200);
    let s1 = await alerts('S1');
    assert.deepEqual(s1.map((n) => n.recordId), ['shortage:CN:0']);
    assert.match(s1[0].message, /0%/);

    assert.equal((await mark(-4, 'Absent')).status, 200);
    assert.equal((await alerts('S1')).length, 1, 'still 0%: no duplicate alert after the next class');

    assert.equal((await mark(-5, 'Present')).status, 200);
    s1 = await alerts('S1');
    assert.deepEqual(s1.map((n) => n.recordId).sort(), ['shortage:CN:0', 'shortage:CN:33']);
    assert.equal((await alerts('S2')).length, 0, 'students above the threshold are not alerted');
  });
});

describe('ATT047 workload, compliance, timetable schedule and audit views', () => {
  const report = (token, type, query = {}) => call('GET', `/api/step047/reports/${type}?${new URLSearchParams(query)}`, { token });

  test('ATT21 workload detail carries the session, delivery state and confirmed minutes', async () => {
    const today = dateOffset(0);
    const res = await report(tokens.f1, 'faculty_workload_detail', { from: today, to: today, subjectId: 'DBMS' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const row = res.data.rows.find((r) => r.subjectId === 'DBMS');
    assert.ok(row, 'today DBMS class is listed');
    assert.equal(row.deliveryState, 'Delivered');
    assert.ok(/^[a-f0-9]{24}$/.test(row.sessionId));
    assert.equal(row.topicCovered, 'Normalization');
    assert.equal(row.deliveredMinutes, 50);
    const subject = res.data.summary.bySubject.find((s) => s.subjectId === 'DBMS');
    assert.equal(subject.delivered, 1);
    assert.equal(subject.deliveredMinutes, 50, 'confirmed delivered minutes override the 60 scheduled');
    assert.equal(subject.compliancePercent, 100);
  });

  test('ATT22 past classes without a register count as not submitted', async () => {
    const from = dateOffset(-10);
    const to = dateOffset(-8);
    const res = await report(tokens.hod, 'faculty_attendance_compliance', { from, to });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const f1 = res.data.rows.find((r) => r.facultyId === 'F1');
    // Three subjects with a class every day, none registered on those days.
    assert.equal(f1.notSubmitted, 9);
    assert.equal(res.data.summary.notSubmitted, 9);
    const detail = await report(tokens.f1, 'faculty_workload_detail', { from, to });
    assert.equal(detail.data.summary.unconfirmedPast, 9);
    assert.ok(detail.data.rows.every((r) => r.deliveryState === 'Unconfirmed'));
  });

  test('ATT23 timetable schedule is scoped, filterable by room and exports a PDF', async () => {
    const from = dateOffset(0);
    const student = await report(tokens.s1, 'timetable_schedule', { from, to: from });
    assert.equal(student.status, 200, JSON.stringify(student.data));
    assert.deepEqual(student.data.rows.map((r) => r.subjectId).sort(), ['CN', 'DBMS', 'OS']);
    assert.ok(student.data.rows.every((r) => r.section === 'A'));
    const room = await report(tokens.hod, 'timetable_schedule', { from, to: from, room: 'r2' });
    assert.equal(room.status, 200);
    assert.deepEqual(room.data.rows.map((r) => r.subjectId), ['CN']);
    assert.equal(room.data.summary.room, 'R2');
    const res = await fetch(`${base}/api/step047/reports/timetable_schedule/export?format=pdf&from=${from}&to=${from}`, {
      headers: { Authorization: `Bearer ${tokens.f1}` }
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/pdf/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  });

  test('ATT23b SP-01 a student exporting another week gets that week, not the current one', async () => {
    // The week after next, Monday to Sunday, as the student page sends it.
    const monday = new Date();
    monday.setHours(12, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) + 14);
    const offset = Math.round((monday - new Date(new Date().setHours(12, 0, 0, 0))) / 86400000);
    const from = dateOffset(offset);
    const to = dateOffset(offset + 6);
    const json = await report(tokens.s1, 'timetable_schedule', { from, to });
    assert.equal(json.status, 200, JSON.stringify(json.data));
    assert.ok(json.data.rows.length > 0, 'the fixture timetable has classes in that week');
    assert.ok(json.data.rows.every((r) => r.date >= from && r.date <= to), 'only dates of the requested week');
    assert.ok(json.data.rows.every((r) => r.section === 'A'), 'still scoped to the student');
    const res = await fetch(`${base}/api/step047/reports/timetable_schedule/export?format=pdf&from=${from}&to=${to}`, {
      headers: { Authorization: `Bearer ${tokens.s1}` }
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/pdf/);
    assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    const reversed = await fetch(`${base}/api/step047/reports/timetable_schedule/export?format=pdf&from=${to}&to=${from}`, {
      headers: { Authorization: `Bearer ${tokens.s1}` }
    });
    assert.equal(reversed.status, 400, 'a reversed range is refused');
    const anonymous = await fetch(`${base}/api/step047/reports/timetable_schedule/export?format=pdf&from=${from}&to=${to}`);
    assert.equal(anonymous.status, 401);
  });

  test('ATT24 audit view shows before/after values and never renders secrets', async () => {
    const res = await call('GET', '/api/step047/audit?action=class-delivery', { token: tokens.hod });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const entry = res.data.rows.find((r) => r.action === 'class-delivery-confirmed');
    assert.ok(entry);
    assert.match(entry.changes, /deliveredMinutes: 0 → 50/);
    assert.match(entry.changes, /topicCovered: — → Normalization/);
    const { auditChangeText } = await import('../../src/services/reportingService.js');
    assert.equal(auditChangeText({ password: 'old' }, { password: 'new', status: 'Present' }), 'password: [redacted]; status: — → Present');
  });

  test('ATT25 dashboard follow-up counts come from the scoped reports', async () => {
    const corrections = await report(tokens.hod, 'attendance_corrections', { status: 'Pending', limit: 1 });
    assert.equal(corrections.status, 200);
    assert.equal(corrections.data.summary.pending, await AttendanceCorrection.countDocuments({ status: 'Pending' }));
    const shortage = await report(tokens.hod, 'student_shortage_report', { limit: 1 });
    assert.equal(shortage.status, 200);
    assert.ok(shortage.data.summary.studentsShort >= 1, 'S1 is short in DBMS and CN');
    const makeup = await report(tokens.hod, 'rescheduled_makeup_classes', { from: dateOffset(0), to: dateOffset(30), limit: 1 });
    assert.equal(makeup.status, 200);
    assert.equal(typeof makeup.data.summary.makeupPending, 'number');
    const studentDenied = await report(tokens.s1, 'attendance_corrections', { status: 'Pending' });
    assert.ok([200, 403].includes(studentDenied.status));
    if (studentDenied.status === 200) assert.ok(studentDenied.data.rows.every((r) => r.rollno === 'S1'));
  });
});

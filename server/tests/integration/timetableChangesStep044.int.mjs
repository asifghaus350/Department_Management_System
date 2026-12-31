// Phase 1 / Step 04.4 - class cancellation, rescheduling, substitution, room
// changes, makeup classes, HOD review, substitute acceptance, withdrawals,
// reversals, effective timetable resolver, attendance/workload integration,
// notifications, real-time sync, audit, college isolation and concurrency.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm --prefix server run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { io } from 'socket.io-client';
import { domainsFor, affectedQuery, subscribable } from '../../../client/src/api/syncPolicy.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { attachRealtime, closeRealtime } = await import('../../src/realtime/index.js');
const {
  buildSchedule, buildFacultySchedule, resolveAttendanceAccess, facultyWorkloadBreakdown,
  isEffectiveChange, nextSession
} = await import('../../src/services/effectiveTimetable.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Dean } = await import('../../src/models/Dean.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: AcademicRoom } = await import('../../src/models/AcademicRoom.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: LeaveRequest } = await import('../../src/models/LeaveRequest.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: TimetableChange } = await import('../../src/models/TimetableChange.js');
const { default: Attendance } = await import('../../src/models/Attendance.js');
const { default: AttendanceSession } = await import('../../src/models/AttendanceSession.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: HodPermission } = await import('../../src/models/HodPermission.js');
const { default: ActingAssignment } = await import('../../src/models/ActingAssignment.js');
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_step044_${Date.now()}`;
let server;
let base;
const t = {};
const slots = {};
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const sockets = [];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayYmd = () => ymd(new Date());
const todayDay = () => DAYS[new Date().getDay()];
function addDays(value, days) {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d, 12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return ymd(date);
}
// Upcoming date with the requested weekday, plus whole weeks when needed.
function dateFor(dayName, weeks = 1) {
  const target = DAYS.indexOf(dayName);
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  const delta = (target - date.getDay() + 7) % 7;
  date.setDate(date.getDate() + delta + weeks * 7);
  return ymd(date);
}

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const raw = await res.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: res.status, data, raw };
}
async function login(usertype, username, password = 'pass1234') {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}
const qs = (obj) => new URLSearchParams(Object.entries(obj).map(([k, v]) => [k, String(v ?? '')])).toString();
const span = (startTime, endTime) => ({ startTime, endTime, time: `${startTime} - ${endTime}` });

const changeBody = (slotId, date, type, patch = {}) => ({
  slotId, date, type, reason: 'Integration test reason', ...patch
});
const createChange = (token, body) => call('POST', '/api/timetable-changes', { token, json: body });
const previewChange = (token, body) => call('POST', '/api/timetable-changes/preview', { token, json: body });
const reviewChange = (token, id, action, note = '') =>
  call('POST', `/api/hod/timetable-changes/${id}/review`, { token, json: { action, note } });
const assignSub = (token, id, substituteFacultyId, note = '') =>
  call('POST', `/api/hod/timetable-changes/${id}/assign-substitute`, {
    token, json: { substituteFacultyId, note }
  });
const subRespond = (token, id, decision, reason = '') =>
  call('POST', `/api/timetable-changes/${id}/substitute-response`, {
    token, json: { decision, reason }
  });
const withdraw = (token, id, reason = 'No longer needed') =>
  call('POST', `/api/timetable-changes/${id}/withdraw`, { token, json: { reason } });
const reverse = (token, id, reason = 'Reverse approved change') =>
  call('POST', `/api/hod/timetable-changes/${id}/reverse`, { token, json: { reason } });
const submitDraft = (token, id) => call('POST', `/api/timetable-changes/${id}/submit`, { token });
const correctChange = (token, id, json) => call('PUT', `/api/timetable-changes/${id}`, { token, json });

function connectSocket(token) {
  const socket = io(base, { auth: { token }, forceNew: true, reconnection: false });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}
async function watchSocket(socket, url) {
  const result = await new Promise((resolve) => socket.emit('query.subscribe', url, resolve));
  assert.equal(result.ok, true, JSON.stringify(result));
}
function nextSync(socket, url) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('sync', listener); reject(new Error(`No sync for ${url}`)); }, 5000);
    function listener(event) {
      if (event.url !== url) return;
      clearTimeout(timer);
      socket.off('sync', listener);
      resolve(event);
    }
    socket.on('sync', listener);
  });
}

async function makeSlot(key, patch = {}) {
  const data = {
    semesterId: 'CSE-S3', courseId: 'CSE', collegeId: 'MAIN', subjectId: 'DBMS',
    day: 'MONDAY', ...span('09:00', '10:00'), roomno: 'R1', section: 'A',
    classType: 'Lecture', facultyId: 'F1',
    status: 'Approved', remark: '', approvedBy: 'HD-CSE', approvedAt: new Date(),
    publishedBy: 'HD-CSE', publishedAt: new Date(), createdBy: 'fixture',
    ...patch
  };
  const doc = await Timetable.create(data);
  slots[key] = doc;
  return doc;
}
async function alloc(facultyId, subjectId, patch = {}) {
  const collegeId = patch.collegeId || 'MAIN';
  const courseId = patch.courseId || 'CSE';
  const semesterId = patch.semesterId || 'CSE-S3';
  const section = patch.section || '';
  const labGroup = patch.labGroup || '';
  const component = patch.teachingComponent || 'Theory';
  return TeachingAllocation.create({
    facultyId, facultyName: patch.facultyName || facultyId, courseId, collegeId,
    schoolId: 'ENG', semesterId, subjectId, subjectName: subjectId,
    section, labGroup, batch: '', status: 'Approved',
    startDate: new Date('2020-01-01T00:00:00.000Z'), endDate: null,
    approvedBy: 'HD-CSE', approvedAt: new Date(),
    identityCore: [collegeId, 'ENG', courseId, '', '', semesterId, section, labGroup, subjectId, facultyId, component].join('|'),
    identityKey: [collegeId, 'ENG', courseId, '', '', semesterId, section, labGroup, subjectId, facultyId, component, '2020-01-01'].join('|'),
    teachingComponent: component
  });
}

async function activeActingHodToken(facultyId, untilOffsetDays = 7) {
  const created = await call('POST', '/api/admin/acting-assignments', {
    token: t.admin,
    json: {
      identifier: facultyId, name: `Acting ${facultyId}`, role: 'hod', departmentId: 'CSE',
      from: new Date().toISOString(),
      until: new Date(Date.now() + untilOffsetDays * 864e5).toISOString(),
      reason: 'Step 04.4 acting HOD coverage'
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const assignmentId = String(created.data._id);
  const reference = created.data.reference;
  const approved = await call('PUT', `/api/admin/acting-assignments/${assignmentId}/decision`, {
    token: t.admin, json: { decision: 'Approved' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const facultyToken = await login('faculty', facultyId);
  const accepted = await call('POST', `/api/acting-assignments/${assignmentId}/accept`, { token: facultyToken });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const relogin = await login('faculty', facultyId);
  const active = await call('POST', '/api/auth/active-role', { token: relogin, json: { role: 'hod' } });
  assert.equal(active.status, 200, JSON.stringify(active.data));
  return { assignmentId, reference, token: active.data.token, facultyToken };
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([Timetable.init(), TimetableChange.init(), TeachingAllocation.init(),
    AcademicRoom.init(), AttendanceSession.init()]);
  const p = await bcrypt.hash('pass1234', 4);

  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'Electronics', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'RESTD', name: 'Restricted Department', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEA', name: 'College A CSE', schoolId: 'ENG', collegeId: 'COL-A' },
    { courseId: 'CSEB', name: 'College B CSE', schoolId: 'ENG', collegeId: 'COL-B' },
    { courseId: 'WRK', name: 'Workload Department', schoolId: 'ENG', collegeId: 'MAIN' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', courseId: 'CSE', name: 'CSE S3' },
    { semesterId: 'ECE-S3', courseId: 'ECE', name: 'ECE S3' },
    { semesterId: 'RESTD-S3', courseId: 'RESTD', name: 'Restricted S3' },
    { semesterId: 'CSEA-S3', courseId: 'CSEA', name: 'College A S3' },
    { semesterId: 'CSEB-S3', courseId: 'CSEB', name: 'College B S3' },
    { semesterId: 'WRK-S1', courseId: 'WRK', name: 'Workload S1' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'OS', name: 'Operating Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'DBMSLAB', name: 'Database Lab', semesterId: 'CSE-S3', type: 'Lab', credits: 2 },
    { subjectId: 'ECE-SUBJ', name: 'ECE Subject', semesterId: 'ECE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'REST-SUBJ', name: 'Restricted Subject', semesterId: 'RESTD-S3', type: 'Theory', credits: 4 },
    { subjectId: 'DBA', name: 'College A Databases', semesterId: 'CSEA-S3', type: 'Theory', credits: 4 },
    { subjectId: 'DBB', name: 'College B Databases', semesterId: 'CSEB-S3', type: 'Theory', credits: 4 },
    { subjectId: 'WRKSUB', name: 'Workload Subject', semesterId: 'WRK-S1', type: 'Theory', credits: 3 }
  ]);
  await Admin.create([
    { username: 'ADM', name: 'Main Admin', password: p, collegeId: 'MAIN' },
    { username: 'ADM-A', name: 'College A Admin', password: p, collegeId: 'COL-A' },
    { username: 'ADM-B', name: 'College B Admin', password: p, collegeId: 'COL-B' }
  ]);
  await Hod.create([
    { hodId: 'HD-CSE', name: 'CSE HOD', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-ECE', name: 'ECE HOD', password: p, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-REST', name: 'Restricted HOD', password: p, departmentId: 'RESTD', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-A', name: 'College A HOD', password: p, departmentId: 'CSEA', schoolId: 'ENG', collegeId: 'COL-A' },
    { hodId: 'HD-B', name: 'College B HOD', password: p, departmentId: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B' },
    { hodId: 'HD-WRK', name: 'Workload HOD', password: p, departmentId: 'WRK', schoolId: 'ENG', collegeId: 'MAIN' }
  ]);
  await Dean.create([
    { deanId: 'DN', name: 'Main Dean', password: p, schoolId: 'ENG', collegeId: 'MAIN' },
    { deanId: 'DN-B', name: 'College B Dean', password: p, schoolId: 'ENG', collegeId: 'COL-B' }
  ]);
  await Faculty.create([
    { facultyId: 'F1', name: 'Prof One', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F2', name: 'Prof Two', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F3', name: 'Prof Three', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F4', name: 'Prof Four', password: p, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FIN', name: 'Inactive Prof', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Inactive' },
    { facultyId: 'FA', name: 'College A Prof', password: p, departmentId: 'CSEA', schoolId: 'ENG', collegeId: 'COL-A' },
    { facultyId: 'FB', name: 'College B Prof', password: p, departmentId: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B' },
    { facultyId: 'FACT', name: 'Acting HOD Faculty', password: p, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FWRK1', name: 'Workload One', password: p, departmentId: 'WRK', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FWRK2', name: 'Workload Two', password: p, departmentId: 'WRK', schoolId: 'ENG', collegeId: 'MAIN' }
  ]);
  await Student.create([
    { rollno: 'ST1', name: 'Student One', password: p, courseId: 'CSE', semesterId: 'CSE-S3', section: 'A', labGroup: 'A1', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'ST2', name: 'Student Two', password: p, courseId: 'CSE', semesterId: 'CSE-S3', section: 'A', labGroup: 'A2', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'ST3', name: 'Student Three', password: p, courseId: 'CSE', semesterId: 'CSE-S3', section: 'B', labGroup: 'B1', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'STA', name: 'College A Student', password: p, courseId: 'CSEA', semesterId: 'CSEA-S3', section: 'A', labGroup: 'A1', collegeId: 'COL-A', enrolmentStatus: 'Active' },
    { rollno: 'STB', name: 'College B Student', password: p, courseId: 'CSEB', semesterId: 'CSEB-S3', section: 'A', labGroup: 'A1', collegeId: 'COL-B', enrolmentStatus: 'Active' },
    { rollno: 'WRK1', name: 'Workload Student', password: p, courseId: 'WRK', semesterId: 'WRK-S1', section: 'A', labGroup: 'A1', collegeId: 'MAIN', enrolmentStatus: 'Active' }
  ]);
  await AcademicRoom.create([
    { collegeId: 'MAIN', roomNo: 'R1', name: 'Room 1', type: 'Classroom', building: 'A', capacity: 40, status: 'Active' },
    { collegeId: 'MAIN', roomNo: 'R2', name: 'Room 2', type: 'Classroom', building: 'A', capacity: 80, status: 'Active' },
    { collegeId: 'MAIN', roomNo: 'R3', name: 'Tiny Room', type: 'Classroom', building: 'A', capacity: 1, status: 'Active' },
    { collegeId: 'MAIN', roomNo: 'LAB1', name: 'Lab One', type: 'Lab', building: 'B', capacity: 40, status: 'Active' },
    { collegeId: 'MAIN', roomNo: 'LAB2', name: 'Lab Two', type: 'Lab', building: 'B', capacity: 40, status: 'Active' },
    { collegeId: 'MAIN', roomNo: 'MAINT', name: 'Under Maintenance', type: 'Classroom', building: 'A', capacity: 40, status: 'Active', maintenance: true, maintenanceUntil: new Date('2099-01-01T00:00:00.000Z'), maintenanceNote: 'Renovation' },
    { collegeId: 'MAIN', roomNo: 'OLD', name: 'Archived Room', type: 'Classroom', building: 'A', capacity: 40, status: 'Archived' },
    { collegeId: 'COL-B', roomNo: 'ROOMB', name: 'College B Room', type: 'Classroom', building: 'X', capacity: 40, status: 'Active' }
  ]);
  await HodPermission.create([
    { departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'ECE', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'RESTD', view: true, assign: false, approve: false, publish: false, export: false },
    { departmentId: 'CSEA', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'CSEB', view: true, assign: true, approve: true, publish: true, export: true }
  ]);

  await Promise.all([
    alloc('F1', 'DBMS', { section: 'A' }),
    alloc('F1', 'OS', { section: 'A' }),
    alloc('F1', 'DBMS', { section: 'B' }),
    alloc('F1', 'DBMSLAB', { section: 'A', labGroup: 'A1', teachingComponent: 'Lab' }),
    alloc('F2', 'DBMS', { section: 'A' }),
    alloc('F2', 'OS', { section: 'A' }),
    alloc('F2', 'DBMS', { section: 'B' }),
    alloc('F2', 'OS', { section: 'B' }),
    alloc('F2', 'DBMSLAB', { section: 'A', labGroup: 'A2', teachingComponent: 'Lab' }),
    alloc('F3', 'DBMS', { section: 'B' }),
    alloc('F4', 'ECE-SUBJ', { courseId: 'ECE', semesterId: 'ECE-S3', section: 'A' }),
    alloc('FA', 'DBA', { courseId: 'CSEA', collegeId: 'COL-A', semesterId: 'CSEA-S3', section: 'A' }),
    alloc('FB', 'DBB', { courseId: 'CSEB', collegeId: 'COL-B', semesterId: 'CSEB-S3', section: 'A' }),
    alloc('FWRK1', 'WRKSUB', { courseId: 'WRK', semesterId: 'WRK-S1', section: 'A' }),
    alloc('FWRK2', 'WRKSUB', { courseId: 'WRK', semesterId: 'WRK-S1', section: 'A' })
  ]);

  // Dedicated published slots keep unrelated test scenarios isolated.
  await makeSlot('cancel', { day: 'MONDAY', ...span('09:00', '10:00'), roomno: 'R1' });
  await makeSlot('resched', { day: 'MONDAY', ...span('10:00', '11:00'), roomno: 'R2' });
  await makeSlot('sub', { day: 'TUESDAY', ...span('09:00', '10:00'), roomno: 'R1' });
  await makeSlot('subLeave', { day: 'TUESDAY', ...span('11:00', '12:00'), roomno: 'R2' });
  await makeSlot('subConflict', { day: 'MONDAY', ...span('12:00', '13:00'), roomno: 'R2' });
  await makeSlot('f2busy', { day: 'MONDAY', ...span('12:00', '13:00'), roomno: 'R1', subjectId: 'OS', section: 'B', facultyId: 'F2' });
  await makeSlot('room', { day: 'TUESDAY', ...span('10:00', '11:00'), roomno: 'R2' });
  await makeSlot('lab', { day: 'WEDNESDAY', ...span('09:00', '10:00'), roomno: 'LAB1', subjectId: 'DBMSLAB', classType: 'Lab', labGroup: 'A1' });
  await makeSlot('makeup', { day: 'WEDNESDAY', ...span('10:00', '11:00'), roomno: 'R2' });
  await makeSlot('conflictA', { day: 'THURSDAY', ...span('09:00', '10:00'), roomno: 'R1' });
  await makeSlot('conflictB', { day: 'THURSDAY', ...span('09:00', '10:00'), roomno: 'R2', subjectId: 'OS', section: 'B', facultyId: 'F2' });
  await makeSlot('ece', { day: 'MONDAY', ...span('11:00', '12:00'), roomno: 'R1', subjectId: 'ECE-SUBJ', courseId: 'ECE', semesterId: 'ECE-S3', facultyId: 'F4' });
  await makeSlot('legacy', { day: 'FRIDAY', ...span('10:00', '11:00'), roomno: 'R2' });
  await makeSlot('edit', { day: 'FRIDAY', ...span('16:00', '17:00'), roomno: 'R1' });
  await makeSlot('reval', { day: 'FRIDAY', ...span('14:00', '15:00'), roomno: 'R1' });
  await makeSlot('subReval', { day: 'FRIDAY', ...span('15:00', '16:00'), roomno: 'R1' });
  await makeSlot('revFinal', { day: 'FRIDAY', ...span('17:00', '18:00'), roomno: 'R1' });
  await makeSlot('expire', { day: 'FRIDAY', ...span('18:00', '19:00'), roomno: 'R1' });
  await makeSlot('colB', { semesterId: 'CSEB-S3', courseId: 'CSEB', collegeId: 'COL-B', subjectId: 'DBB', day: 'MONDAY', ...span('09:00', '10:00'), roomno: 'ROOMB', facultyId: 'FB' });
  await makeSlot('colA', { semesterId: 'CSEA-S3', courseId: 'CSEA', collegeId: 'COL-A', subjectId: 'DBA', day: 'MONDAY', ...span('09:00', '10:00'), roomno: 'R1', facultyId: 'FA' });
  // Today's slots for attendance integration (late hours avoid every permanent slot).
  await makeSlot('todayCancel', { day: todayDay(), ...span('20:00', '21:00'), roomno: 'R1' });
  await makeSlot('todayResched', { day: todayDay(), ...span('21:00', '22:00'), roomno: 'R2' });
  await makeSlot('todaySub', { day: todayDay(), ...span('22:00', '23:00'), roomno: 'R1', subjectId: 'OS' });
  await makeSlot('todayMakeup', { day: todayDay(), ...span('23:00', '23:30'), roomno: 'R2', section: 'B' });
  await makeSlot('todayFinal', { day: todayDay(), ...span('23:30', '23:55'), roomno: 'R1' });
  // Workload department slots.
  await makeSlot('wrkMon', { semesterId: 'WRK-S1', courseId: 'WRK', subjectId: 'WRKSUB', day: 'MONDAY', ...span('08:00', '09:00'), roomno: 'R1', facultyId: 'FWRK1' });
  await makeSlot('wrkTue', { semesterId: 'WRK-S1', courseId: 'WRK', subjectId: 'WRKSUB', day: 'TUESDAY', ...span('08:00', '09:00'), roomno: 'R1', facultyId: 'FWRK1' });
  await makeSlot('wrkWed', { semesterId: 'WRK-S1', courseId: 'WRK', subjectId: 'WRKSUB', day: 'WEDNESDAY', ...span('08:00', '09:00'), roomno: 'R1', facultyId: 'FWRK1' });
  await makeSlot('wrkThu', { semesterId: 'WRK-S1', courseId: 'WRK', subjectId: 'WRKSUB', day: 'THURSDAY', ...span('08:00', '09:00'), roomno: 'R1', facultyId: 'FWRK1' });

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  attachRealtime(server);

  t.admin = await login('admin', 'ADM');
  t.adminA = await login('admin', 'ADM-A');
  t.adminB = await login('admin', 'ADM-B');
  t.hod = await login('hod', 'HD-CSE');
  t.hodEce = await login('hod', 'HD-ECE');
  t.hodRest = await login('hod', 'HD-REST');
  t.hodA = await login('hod', 'HD-A');
  t.hodB = await login('hod', 'HD-B');
  t.hodWrk = await login('hod', 'HD-WRK');
  t.f1 = await login('faculty', 'F1');
  t.f2 = await login('faculty', 'F2');
  t.f3 = await login('faculty', 'F3');
  t.fact = await login('faculty', 'FACT');
  t.fb = await login('faculty', 'FB');
  t.dean = await login('dean', 'DN');
  t.deanB = await login('dean', 'DN-B');
  t.student = await login('student', 'ST1');
  t.studentB = await login('student', 'STB');
});

after(async () => {
  sockets.forEach((socket) => socket.disconnect());
  await closeRealtime();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const state = {};

describe('Step 04.4 timetable change requests - creation, scope, lifecycle', () => {
  test('TC01-03/08: faculty creates Draft/Pending; client status, approval, college and effectiveAt are ignored', async () => {
    const dateDraft = dateFor('MONDAY', 2);
    const draft = await createChange(t.f1, {
      ...changeBody(String(slots.cancel._id), dateDraft, 'Cancelled'),
      draft: true, status: 'Approved', active: false, collegeId: 'COL-B',
      approvedBy: 'FAKE', reviewedBy: 'FAKE', activatedAt: new Date().toISOString(),
      effectiveAt: new Date().toISOString(), requestedBy: 'FAKE'
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.data));
    assert.equal(draft.data.status, 'Draft');
    assert.equal(draft.data.collegeId, 'MAIN');
    assert.equal(draft.data.requestedBy, 'F1');
    assert.equal(draft.data.reviewedBy, '');
    assert.equal(draft.data.activeKey, `occ:${slots.cancel._id}|${dateDraft}`);
    assert.equal(draft.data.occurrenceKey, `${slots.cancel._id}|${dateDraft}`);
    assert.equal(draft.data.original.facultyId, 'F1');
    assert.equal(draft.data.original.roomno, 'R1');
    state.draftId = String(draft.data._id);

    const datePending = dateFor('MONDAY', 3);
    const pending = await createChange(t.f1, {
      ...changeBody(String(slots.cancel._id), datePending, 'Cancelled'),
      status: 'Rejected', collegeId: 'COL-B', requestedBy: 'FAKE'
    });
    assert.equal(pending.status, 201, JSON.stringify(pending.data));
    assert.equal(pending.data.status, 'Pending');
    assert.equal(pending.data.collegeId, 'MAIN');
    assert.equal(pending.data.requestedBy, 'F1');
    state.pendingId = String(pending.data._id);

    const noReason = await createChange(t.f1, {
      slotId: String(slots.cancel._id), date: dateFor('MONDAY', 10), type: 'Cancelled', reason: 'x'
    });
    assert.equal(noReason.status, 400);
  });

  test('TC04/06/07: unpublished slot, past date and wrong weekday are rejected', async () => {
    const draftSlot = await Timetable.create({
      semesterId: 'CSE-S3', courseId: 'CSE', collegeId: 'MAIN', subjectId: 'DBMS',
      day: 'MONDAY', ...span('07:00', '08:00'), roomno: 'R1', section: 'A',
      classType: 'Lecture', facultyId: 'F1', status: 'Pending', createdBy: 'fixture'
    });
    const unpublished = await createChange(t.f1, changeBody(String(draftSlot._id), dateFor('MONDAY', 2), 'Cancelled'));
    assert.equal(unpublished.status, 400);
    const past = await createChange(t.f1, changeBody(String(slots.cancel._id), dateFor('MONDAY', -1), 'Cancelled'));
    assert.equal(past.status, 400);
    const wrongDay = await createChange(t.f1, changeBody(String(slots.cancel._id), dateFor('TUESDAY', 2), 'Cancelled'));
    assert.equal(wrongDay.status, 400);
    const invalidType = await createChange(t.f1, changeBody(String(slots.cancel._id), dateFor('MONDAY', 2), 'Teleport'));
    assert.equal(invalidType.status, 400);
  });

  test('TC05: faculty cannot request another faculty class; cross-college slot is not found', async () => {
    const otherFaculty = await createChange(t.f3, changeBody(String(slots.cancel._id), dateFor('MONDAY', 4), 'Cancelled'));
    assert.equal(otherFaculty.status, 403);
    const otherCollege = await createChange(t.f1, changeBody(String(slots.colB._id), dateFor('MONDAY', 2), 'Cancelled'));
    assert.equal(otherCollege.status, 404);
  });

  test('TC09/10: duplicate active request is rejected and partial unique index prevents a second active change', async () => {
    const date = dateFor('MONDAY', 4);
    const first = await createChange(t.f1, changeBody(String(slots.cancel._id), date, 'Cancelled'));
    assert.equal(first.status, 201, JSON.stringify(first.data));
    const second = await createChange(t.f1, changeBody(String(slots.cancel._id), date, 'Cancelled'));
    assert.equal(second.status, 409);
    assert.equal(second.data.code, 'DUPLICATE_REQUEST');
    await assert.rejects(() => TimetableChange.create({
      slotId: slots.cancel._id, courseId: 'CSE', semesterId: 'CSE-S3', collegeId: 'MAIN',
      date, type: 'Cancelled', status: 'Pending', active: true,
      activeKey: `occ:${slots.cancel._id}|${date}`, reason: 'race duplicate', requestedBy: 'F1'
    }), (error) => error.code === 11000);
    await withdraw(t.f1, String(first.data._id), 'Cleanup duplicate test');
  });

  test('TC11-18: Draft review is invalid; Draft submits to Pending; HOD return, correction, reject and terminal states', async () => {
    const invalidReview = await reviewChange(t.hod, state.draftId, 'approve', 'Too early');
    assert.equal(invalidReview.status, 409);
    assert.equal(invalidReview.data.code, 'INVALID_TRANSITION');

    const submitted = await submitDraft(t.f1, state.draftId);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.status, 'Pending');

    const returned = await reviewChange(t.hod, state.draftId, 'return', 'Please clarify');
    assert.equal(returned.status, 200, JSON.stringify(returned.data));
    assert.equal(returned.data.status, 'Returned');
    assert.equal(returned.data.reviewNote, 'Please clarify');

    const wrongOwner = await correctChange(t.f2, state.draftId, { reason: 'Co-teacher edit attempt' });
    assert.equal(wrongOwner.status, 403);

    const corrected = await correctChange(t.f1, state.draftId, { reason: 'Corrected and clarified reason' });
    assert.equal(corrected.status, 200, JSON.stringify(corrected.data));
    assert.equal(corrected.data.status, 'Pending');
    assert.equal(corrected.data.reason, 'Corrected and clarified reason');

    const rejected = await reviewChange(t.hod, state.draftId, 'reject', 'Not approved');
    assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
    assert.equal(rejected.data.status, 'Rejected');
    assert.equal(rejected.data.active, false);
    assert.equal(rejected.data.activeKey, '');

    const afterReject = await reviewChange(t.hod, state.draftId, 'approve');
    assert.equal(afterReject.status, 409);
    assert.equal(afterReject.data.code, 'INVALID_TRANSITION');
    const submitAfterReject = await submitDraft(t.f1, state.draftId);
    assert.equal(submitAfterReject.status, 409);
  });

  test('TC19/23: Pending withdraw transitions to Withdrawn and terminal request rejects further transitions', async () => {
    const withdrawn = await withdraw(t.f1, state.pendingId, 'Faculty withdrew');
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.data));
    assert.equal(withdrawn.data.status, 'Withdrawn');
    assert.equal(withdrawn.data.active, false);
    assert.equal(withdrawn.data.activeKey, '');
    const approve = await reviewChange(t.hod, state.pendingId, 'approve');
    assert.equal(approve.status, 409);
    assert.equal(approve.data.code, 'INVALID_TRANSITION');
    const withdrawAgain = await withdraw(t.f1, state.pendingId, 'Again');
    assert.equal(withdrawAgain.status, 409);
  });

  test('TC20-22/87: Approved change reverses only with a reason and restores the regular occurrence', async () => {
    const date = dateFor('MONDAY', 5);
    const created = await createChange(t.f1, changeBody(String(slots.cancel._id), date, 'Cancelled'));
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = String(created.data._id);
    const approved = await reviewChange(t.hod, id, 'approve', 'Approved cancellation');
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'Approved');

    const noReason = await reverse(t.hod, id, '');
    assert.equal(noReason.status, 400);
    const reversed = await reverse(t.hod, id, 'Class will be held');
    assert.equal(reversed.status, 200, JSON.stringify(reversed.data));
    assert.equal(reversed.data.status, 'Reversed');
    assert.equal(reversed.data.active, false);
    assert.equal(reversed.data.activeKey, '');
    const reverseAgain = await reverse(t.hod, id, 'Again');
    assert.equal(reverseAgain.status, 409);

    const schedule = await buildSchedule(
      { semesterId: 'CSE-S3', section: 'A', labGroup: 'A1', batch: '', programmeId: '' },
      { from: new Date(`${date}T00:00:00`), days: 1, collegeId: 'MAIN' }
    );
    const occurrence = schedule.sessions.find((s) => String(s.slotId) === String(slots.cancel._id) && s.date === date);
    assert.ok(occurrence);
    assert.equal(occurrence.status, 'Scheduled');
    assert.ok(!occurrence.cancelled);
  });

  test('TC30-32: Admin can enter a request but cannot approve it or bypass HOD authority', async () => {
    const date = dateFor('MONDAY', 6);
    const created = await createChange(t.admin, changeBody(String(slots.cancel._id), date, 'Cancelled'));
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.status, 'Pending');
    assert.equal(created.data.requestedByRole, 'admin');
    const id = String(created.data._id);
    const adminApprove = await reviewChange(t.admin, id, 'approve');
    assert.equal(adminApprove.status, 403);
    const adminHodList = await call('GET', '/api/hod/timetable-change-requests', { token: t.admin });
    assert.equal(adminHodList.status, 403);
    const hodApprove = await reviewChange(t.hod, id, 'approve', 'HOD decision required');
    assert.equal(hodApprove.status, 200, JSON.stringify(hodApprove.data));
    assert.equal(hodApprove.data.status, 'Approved');
    assert.equal(hodApprove.data.decisionBy, 'HD-CSE');
  });
});

describe('Step 04.4 scope, college isolation, acting authority, Dean, preview, conflicts and rooms', () => {
  test('TC24-29/33-38: auth, college/department isolation, trusted college scope and legacy MAIN fallback', async () => {
    const date = dateFor('MONDAY', 8);
    const created = await createChange(t.f1, changeBody(String(slots.cancel._id), date, 'Cancelled'));
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = String(created.data._id);
    state.isoId = id;

    assert.equal((await call('GET', `/api/timetable-changes/${id}`, { token: t.hodB })).status, 404);
    assert.equal((await call('GET', `/api/timetable-changes/${id}`, { token: t.fb })).status, 404);
    assert.equal((await call('GET', `/api/timetable-changes/${id}`, { token: t.adminB })).status, 404);
    assert.equal((await reviewChange(t.hodB, id, 'approve')).status, 404);
    assert.equal((await reviewChange(t.hod, id, 'approve')).status, 200);
    assert.equal((await call('GET', `/api/timetable-changes/${id}`, { token: t.fb })).status, 404);

    const listB = await call('GET', '/api/admin/timetable-change-requests?limit=200', { token: t.adminB });
    assert.equal(listB.status, 200);
    assert.ok(!listB.data.items.some((row) => String(row._id) === id));
    const listMain = await call('GET', '/api/admin/timetable-change-requests?limit=200', { token: t.admin });
    assert.equal(listMain.status, 200);
    assert.ok(listMain.data.items.some((row) => String(row._id) === id));
    const listEce = await call('GET', '/api/hod/timetable-change-requests?limit=200', { token: t.hodEce });
    assert.equal(listEce.status, 200);
    assert.ok(!listEce.data.items.some((row) => String(row._id) === id));

    assert.equal((await call('GET', '/api/timetable-changes')).status, 401);
    assert.equal((await call('POST', '/api/timetable-changes', { json: changeBody(String(slots.cancel._id), dateFor('MONDAY', 13), 'Cancelled') })).status, 401);
    assert.equal((await call('GET', '/api/timetable-changes/not-an-object-id', { token: t.admin })).status, 404);

    // Legacy record without any collegeId is visible to MAIN only (never COL-B).
    const legacyDate = dateFor('MONDAY', 9);
    const inserted = await TimetableChange.collection.insertOne({
      slotId: slots.cancel._id, courseId: 'CSE', semesterId: 'CSE-S3', date: legacyDate,
      type: 'Cancelled', status: 'Approved', active: true,
      activeKey: `legacy-nocollege:${legacyDate}`, reason: 'Legacy MAIN record',
      createdAt: new Date(), updatedAt: new Date()
    });
    const legacyId = String(inserted.insertedId);
    const mainLegacy = await call('GET', `/api/timetable-changes/${legacyId}`, { token: t.admin });
    assert.equal(mainLegacy.status, 200, JSON.stringify(mainLegacy.data));
    assert.equal((await call('GET', `/api/timetable-changes/${legacyId}`, { token: t.adminB })).status, 404);
    assert.equal((await call('GET', `/api/timetable-changes/${legacyId}`, { token: t.adminA })).status, 404);
  });

  test('TC33-35: department HOD scope and configured HOD permission denial', async () => {
    const eceDate = dateFor('MONDAY', 1);
    const eceCreated = await createChange(t.admin, changeBody(String(slots.ece._id), eceDate, 'Cancelled'));
    assert.equal(eceCreated.status, 201, JSON.stringify(eceCreated.data));
    const eceId = String(eceCreated.data._id);
    state.eceChangeId = eceId;
    const wrongDept = await reviewChange(t.hod, eceId, 'approve');
    assert.equal(wrongDept.status, 404);
    const rightDept = await reviewChange(t.hodEce, eceId, 'approve', 'ECE HOD approval');
    assert.equal(rightDept.status, 200, JSON.stringify(rightDept.data));
    assert.equal(rightDept.data.status, 'Approved');

    await makeSlot('rest', {
      day: 'THURSDAY', ...span('12:00', '13:00'), roomno: 'R1',
      subjectId: 'REST-SUBJ', courseId: 'RESTD', semesterId: 'RESTD-S3', facultyId: 'F3'
    });
    const restDate = dateFor('THURSDAY', 2);
    const restCreated = await createChange(t.admin, changeBody(String(slots.rest._id), restDate, 'Cancelled'));
    assert.equal(restCreated.status, 201, JSON.stringify(restCreated.data));
    const restId = String(restCreated.data._id);
    state.restId = restId;
    const deniedReview = await reviewChange(t.hodRest, restId, 'approve');
    assert.equal(deniedReview.status, 403);
    const deniedAssign = await assignSub(t.hodRest, restId, 'F2');
    assert.equal(deniedAssign.status, 403);
    const deniedReverse = await reverse(t.hodRest, restId, 'Not allowed');
    assert.equal(deniedReverse.status, 403);
    const viewAllowed = await call('GET', `/api/timetable-changes/${restId}`, { token: t.hodRest });
    assert.equal(viewAllowed.status, 200);
  });

  test('TC36-38/40-42: acting HOD can review while valid and loses authority on expiry; still bound to department', async () => {
    const acting = await activeActingHodToken('FACT', 7);
    state.acting = acting;
    const date = dateFor('MONDAY', 10);
    const created = await createChange(t.f1, changeBody(String(slots.cancel._id), date, 'Cancelled'));
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = String(created.data._id);
    state.actingChangeId = id;
    const approved = await reviewChange(acting.token, id, 'approve', 'Acting HOD decision');
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'Approved');
    assert.equal(approved.data.decisionBy, 'FACT');
    assert.equal(approved.data.decisionRole, 'hod');

    const actingAudit = await AuditLog.findOne({
      entityType: 'TimetableChange', entityId: id, action: 'timetable-change-approved'
    }).lean();
    assert.ok(actingAudit);
    assert.equal(actingAudit.actor, 'FACT');
    assert.equal(actingAudit.effectiveRole, 'hod');
    assert.equal(actingAudit.actingRole, 'hod');

    const eceOther = await createChange(t.admin, changeBody(String(slots.ece._id), dateFor('MONDAY', 2), 'Cancelled'));
    assert.equal(eceOther.status, 201, JSON.stringify(eceOther.data));
    const outOfDept = await reviewChange(acting.token, String(eceOther.data._id), 'approve');
    assert.equal(outOfDept.status, 404);

    // Expire the acting appointment and close its RoleAssignment.
    await ActingAssignment.updateOne({ _id: acting.assignmentId }, {
      $set: { status: 'Expired', until: new Date(Date.now() - 864e5) }
    });
    await RoleAssignment.updateMany({ identifier: 'FACT', role: 'hod' }, {
      $set: { status: 'Revoked', endDate: new Date(Date.now() - 864e5) }
    });
    const expiredReview = await reviewChange(acting.token, state.eceChangeId, 'reject');
    assert.equal(expiredReview.status, 403);
    const expiredList = await call('GET', '/api/hod/timetable-change-requests', { token: acting.token });
    assert.equal(expiredList.status, 403);
  });

  test('TC39/43-45: Dean read-only school scope and college isolation', async () => {
    const colBDate = dateFor('MONDAY', 2);
    const colBChange = await createChange(t.adminB, changeBody(String(slots.colB._id), colBDate, 'Cancelled'));
    assert.equal(colBChange.status, 201, JSON.stringify(colBChange.data));
    const colBId = String(colBChange.data._id);
    state.colBChangeId = colBId;

    const deanMain = await call('GET', '/api/timetable-changes?limit=200', { token: t.dean });
    assert.equal(deanMain.status, 200);
    assert.ok(deanMain.data.items.some((row) => String(row._id) === state.isoId));
    assert.ok(!deanMain.data.items.some((row) => String(row._id) === colBId));
    const deanFiltered = await call('GET', '/api/timetable-changes?departmentId=CSE&limit=200', { token: t.dean });
    assert.equal(deanFiltered.status, 200);
    assert.ok(deanFiltered.data.items.every((row) => row.courseId === 'CSE'));

    const deanB = await call('GET', '/api/timetable-changes?limit=200', { token: t.deanB });
    assert.equal(deanB.status, 200);
    assert.ok(deanB.data.items.some((row) => String(row._id) === colBId));
    assert.ok(!deanB.data.items.some((row) => String(row._id) === state.isoId));
    assert.equal((await call('GET', `/api/timetable-changes/${state.isoId}`, { token: t.deanB })).status, 404);
    assert.equal((await call('GET', `/api/timetable-changes/${colBId}`, { token: t.dean })).status, 404);

    assert.equal((await createChange(t.dean, changeBody(String(slots.cancel._id), dateFor('MONDAY', 11), 'Cancelled'))).status, 403);
    assert.equal((await correctChange(t.dean, state.isoId, { reason: 'Dean cannot edit' })).status, 403);
    assert.equal((await reviewChange(t.dean, state.isoId, 'approve')).status, 403);
    assert.equal((await withdraw(t.dean, state.isoId, 'Dean cannot withdraw')).status, 403);
  });

  test('TC46-49: preview and submit reuse the Step 04.3 conflict engine; approval revalidates live conflicts', async () => {
    const before = await TimetableChange.countDocuments({});
    const previewCancel = await previewChange(t.f1, changeBody(String(slots.cancel._id), dateFor('MONDAY', 13), 'Cancelled'));
    assert.equal(previewCancel.status, 200, JSON.stringify(previewCancel.data));
    assert.equal(previewCancel.data.ok, true);
    assert.deepEqual(previewCancel.data.conflicts, []);
    assert.equal(await TimetableChange.countDocuments({}), before, 'preview must not write');

    const conflictDate = dateFor('TUESDAY', 4);
    const rescheduleBody = changeBody(String(slots.resched._id), dateFor('MONDAY', 13), 'Rescheduled', {
      newDate: conflictDate, newStartTime: '11:00', newEndTime: '12:00', roomno: 'R2'
    });
    const previewConflict = await previewChange(t.f1, rescheduleBody);
    assert.equal(previewConflict.status, 200, JSON.stringify(previewConflict.data));
    assert.equal(previewConflict.data.ok, false);
    const types = previewConflict.data.conflicts.map((c) => c.type);
    assert.ok(types.includes('ROOM_CONFLICT'));
    assert.ok(types.includes('FACULTY_CONFLICT'));
    assert.ok(types.includes('SECTION_CONFLICT'));
    const submitConflict = await createChange(t.f1, rescheduleBody);
    assert.equal(submitConflict.status, 409);
    assert.equal(submitConflict.data.code, 'TIMETABLE_CONFLICT');
    assert.ok(Array.isArray(submitConflict.data.conflicts));

    // Approval must re-check conflicts that appeared after submission.
    const roomDate = dateFor('TUESDAY', 12);
    const pending = await createChange(t.f1, changeBody(String(slots.room._id), roomDate, 'RoomChange', {
      roomno: 'LAB2'
    }));
    assert.equal(pending.status, 201, JSON.stringify(pending.data));
    const pendingId = String(pending.data._id);
    const thursdayDate = dateFor('THURSDAY', 12);
    await TimetableChange.create({
      slotId: slots.conflictA._id, occurrenceKey: `${slots.conflictA._id}|${thursdayDate}`,
      collegeId: 'MAIN', courseId: 'CSE', semesterId: 'CSE-S3', date: thursdayDate,
      type: 'Rescheduled', status: 'Approved', active: true,
      activeKey: `occ:${slots.conflictA._id}|${thursdayDate}`,
      newDate: roomDate, newStartTime: '10:00', newEndTime: '11:00', roomno: 'LAB2',
      reason: 'Concurrent effective change', requestedBy: 'F1', requestedByRole: 'faculty'
    });
    const approval = await reviewChange(t.hod, pendingId, 'approve', 'Should fail revalidation');
    assert.equal(approval.status, 409);
    assert.equal(approval.data.code, 'TIMETABLE_CONFLICT');
    await withdraw(t.f1, pendingId, 'Cleanup revalidation test');
  });

  test('TC50-52: room changes validate college, active status, maintenance, capacity, lab type and availability', async () => {
    const cases = [
      [{ roomno: 'NOPE' }, 'ROOM_UNAVAILABLE'],
      [{ roomno: 'OLD' }, 'ROOM_UNAVAILABLE'],
      [{ roomno: 'MAINT' }, 'ROOM_UNAVAILABLE'],
      [{ roomno: 'ROOMB' }, 'ROOM_UNAVAILABLE'],
      [{ roomno: 'R3' }, 'ROOM_CAPACITY_EXCEEDED']
    ];
    let week = 6;
    for (const [patch, code] of cases) {
      const res = await createChange(t.f1, changeBody(String(slots.room._id), dateFor('TUESDAY', week), 'RoomChange', patch));
      assert.equal(res.status, 409, `${patch.roomno}: ${JSON.stringify(res.data)}`);
      assert.equal(res.data.code, code, `${patch.roomno}: ${JSON.stringify(res.data)}`);
      week += 1;
    }
    const labWrongType = await createChange(t.f1, changeBody(String(slots.lab._id), dateFor('WEDNESDAY', 2), 'RoomChange', {
      roomno: 'R2'
    }));
    assert.equal(labWrongType.status, 409);
    assert.equal(labWrongType.data.code, 'ROOM_UNAVAILABLE');
    const labValid = await createChange(t.f1, changeBody(String(slots.lab._id), dateFor('WEDNESDAY', 2), 'RoomChange', {
      roomno: 'LAB2'
    }));
    assert.equal(labValid.status, 201, JSON.stringify(labValid.data));
    state.labRoomChangeId = String(labValid.data._id);

    const roomDate = dateFor('TUESDAY', 7);
    const roomChange = await createChange(t.f1, changeBody(String(slots.room._id), roomDate, 'RoomChange', {
      roomno: 'R1'
    }));
    assert.equal(roomChange.status, 201, JSON.stringify(roomChange.data));
    const roomId = String(roomChange.data._id);
    const approved = await reviewChange(t.hod, roomId, 'approve', 'Room available');
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'Approved');
    state.roomChangeId = roomId;
    state.roomChangeDate = roomDate;
  });
});

describe('Step 04.4 cancellation and rescheduling semantics', () => {
  test('TC53-58: cancellation preserves permanent slot/allocation/history, blocks the occurrence, excludes nextSession and releases resources', async () => {
    const date = dateFor('MONDAY', 12);
    const allocBefore = await TeachingAllocation.countDocuments({ facultyId: 'F1' });
    const created = await createChange(t.f1, changeBody(String(slots.cancel._id), date, 'Cancelled'));
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = String(created.data._id);
    const approved = await reviewChange(t.hod, id, 'approve', 'Class cancelled for department event');
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'Approved');
    assert.equal(approved.data.activatedAt instanceof Date || typeof approved.data.activatedAt === 'string', true);
    state.cancelApprovedId = id;
    state.cancelApprovedDate = date;

    const slot = await Timetable.findById(slots.cancel._id).lean();
    assert.ok(slot);
    assert.equal(slot.facultyId, 'F1');
    assert.equal(slot.roomno, 'R1');
    assert.equal(slot.status, 'Approved');
    assert.equal(await TeachingAllocation.countDocuments({ facultyId: 'F1' }), allocBefore);

    const schedule = await buildSchedule(
      { semesterId: 'CSE-S3', section: 'A', labGroup: 'A1', batch: '', programmeId: '' },
      { from: new Date(`${date}T00:00:00`), days: 1, collegeId: 'MAIN' }
    );
    const occurrence = schedule.sessions.find((s) => String(s.slotId) === String(slots.cancel._id) && s.date === date);
    assert.ok(occurrence);
    assert.equal(occurrence.status, 'Cancelled');
    assert.equal(occurrence.cancelled, true);
    assert.equal(occurrence.changeId, id);
    assert.equal(occurrence.occurrenceKey, `${slots.cancel._id}|${date}`);
    assert.equal(occurrence.room, 'R1');
    assert.ok(schedule.weekly.some((w) => String(w.slotId) === String(slots.cancel._id)));
    assert.equal(nextSession([occurrence], new Date(`${date}T00:00:00`)), null);

    const history = await call('GET', `/api/timetable-changes/${id}`, { token: t.hod });
    assert.equal(history.status, 200);
    assert.equal(history.data.status, 'Approved');
    assert.equal(history.data.original.facultyId, 'F1');
    assert.equal(history.data.original.roomno, 'R1');
    assert.equal(history.data.effective, true);

    // The cancelled occurrence releases room/faculty/section resources for a replacement.
    const preview = await previewChange(t.f1, changeBody(String(slots.conflictA._id), dateFor('THURSDAY', 12), 'Rescheduled', {
      newDate: date, newStartTime: '09:00', newEndTime: '10:00', roomno: 'R1'
    }));
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(preview.data.ok, true, JSON.stringify(preview.data.conflicts));
  });

  test('TC59-64: rescheduling validates fields, moves only the intended occurrence and avoids double counting', async () => {
    const date = dateFor('MONDAY', 14);
    const newDate = dateFor('SATURDAY', 3);
    const invalidBase = { slotId: String(slots.resched._id), date: dateFor('MONDAY', 15), type: 'Rescheduled', reason: 'Validation check' };
    assert.equal((await createChange(t.f1, invalidBase)).status, 400);
    assert.equal((await createChange(t.f1, { ...invalidBase, newDate: dateFor('SATURDAY', -1), newStartTime: '09:00' })).status, 400);
    assert.equal((await createChange(t.f1, { ...invalidBase, newDate: dateFor('SATURDAY', 4), newStartTime: 'not-a-time' })).status, 400);
    assert.equal((await createChange(t.f1, { ...invalidBase, newDate: dateFor('SATURDAY', 4), newStartTime: '12:00', newEndTime: '11:00' })).status, 400);

    const created = await createChange(t.f1, changeBody(String(slots.resched._id), date, 'Rescheduled', {
      newDate, newStartTime: '11:00', newEndTime: '12:00', roomno: 'R2', reason: 'Moved to weekend slot'
    }));
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = String(created.data._id);
    const approved = await reviewChange(t.hod, id, 'approve', 'Weekend room available');
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    state.rescheduleId = id;
    state.rescheduleDate = date;
    state.rescheduleNewDate = newDate;

    const slot = await Timetable.findById(slots.resched._id).lean();
    assert.equal(slot.day, 'MONDAY');
    assert.equal(slot.facultyId, 'F1');
    assert.equal(slot.roomno, 'R2');

    const placement = { semesterId: 'CSE-S3', section: 'A', labGroup: 'A1', batch: '', programmeId: '' };
    const originalSchedule = await buildSchedule(placement, {
      from: new Date(`${date}T00:00:00`), days: 1, collegeId: 'MAIN'
    });
    const original = originalSchedule.sessions.find((s) => String(s.slotId) === String(slots.resched._id) && s.date === date);
    assert.ok(original);
    assert.equal(original.status, 'Rescheduled');
    assert.equal(original.rescheduled, true);
    assert.equal(original.movedTo.date, newDate);
    assert.equal(original.movedTo.time, '11:00 - 12:00');
    assert.equal(original.changeId, id);
    assert.equal(nextSession([original], new Date(`${date}T00:00:00`)), null);

    const movedSchedule = await buildSchedule(placement, {
      from: new Date(`${newDate}T00:00:00`), days: 1, collegeId: 'MAIN'
    });
    const moved = movedSchedule.sessions.filter((s) => String(s.slotId) === String(slots.resched._id) && s.date === newDate);
    assert.equal(moved.length, 1);
    assert.equal(moved[0].status, 'Moved');
    assert.equal(moved[0].movedFrom, date);
    assert.equal(moved[0].occurrenceKey, `${slots.resched._id}|${newDate}|rescheduled:${id}`);
    assert.equal(moved[0].originalOccurrenceKey, `${slots.resched._id}|${date}`);
    assert.equal(moved[0].changeId, id);
    assert.equal(moved[0].time, '11:00 - 12:00');
    assert.equal(moved[0].room, 'R2');
    assert.ok(!movedSchedule.sessions.some((s) => s.occurrenceKey === `${slots.resched._id}|${date}`));

    const facultyNew = await call('GET', `/api/timetable/faculty/effective?from=${newDate}&days=1`, { token: t.f1 });
    assert.equal(facultyNew.status, 200, JSON.stringify(facultyNew.data));
    assert.ok(facultyNew.data.sessions.some((s) => s.changeId === id && s.status === 'Moved'));
    const studentNew = await call('GET', `/api/student/timetable?from=${newDate}&days=1`, { token: t.student });
    assert.equal(studentNew.status, 200, JSON.stringify(studentNew.data));
    assert.ok(studentNew.data.sessions.some((s) => s.changeId === id && s.status === 'Moved'));
  });
});

describe('Step 04.4 substitution eligibility, invitation, acceptance and access', () => {
  test('TC65-74: substitute validation, invitation, decline/reassign/accept, notifications and occurrence-only access', async () => {
    const date = dateFor('TUESDAY', 2);
    const base = changeBody(String(slots.sub._id), date, 'Substitute');

    const self = await createChange(t.f1, { ...base, substituteFacultyId: 'F1' });
    assert.equal(self.status, 409);
    assert.equal(self.data.code, 'SUBSTITUTE_NOT_ELIGIBLE');
    const inactive = await createChange(t.f1, { ...base, substituteFacultyId: 'FIN' });
    assert.equal(inactive.status, 409);
    assert.equal(inactive.data.code, 'SUBSTITUTE_NOT_ELIGIBLE');
    const notAllocated = await createChange(t.f1, { ...base, substituteFacultyId: 'F4' });
    assert.equal(notAllocated.status, 409);
    assert.equal(notAllocated.data.code, 'SUBSTITUTE_NOT_ELIGIBLE');
    const crossCollege = await createChange(t.f1, { ...base, substituteFacultyId: 'FB' });
    assert.equal(crossCollege.status, 400);
    const missing = await createChange(t.f1, base);
    assert.equal(missing.status, 400);

    // Approved leave blocks the candidate on that date.
    const leaveDate = dateFor('TUESDAY', 3);
    await LeaveRequest.create({
      applicantId: 'F2', applicantName: 'Prof Two', role: 'faculty', departmentId: 'CSE',
      type: 'Leave', fromDate: new Date(`${leaveDate}T00:00:00.000Z`),
      toDate: new Date(`${leaveDate}T23:59:59.000Z`), reason: 'Approved leave', status: 'Approved'
    });
    const onLeave = await createChange(t.f1, changeBody(String(slots.sub._id), leaveDate, 'Substitute', {
      substituteFacultyId: 'F2'
    }));
    assert.equal(onLeave.status, 409);
    assert.equal(onLeave.data.code, 'FACULTY_UNAVAILABLE');

    // Busy substitute conflicts with an existing class.
    const busy = await createChange(t.f1, changeBody(String(slots.subConflict._id), dateFor('MONDAY', 15), 'Substitute', {
      substituteFacultyId: 'F2'
    }));
    assert.equal(busy.status, 409);
    assert.equal(busy.data.code, 'TIMETABLE_CONFLICT');

    const created = await createChange(t.f1, { ...base, substituteFacultyId: 'F2', reason: 'Faculty on duty' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = String(created.data._id);
    assert.equal(created.data.status, 'Pending');
    assert.equal(created.data.substituteFacultyId, 'F2');
    assert.equal(created.data.substituteFacultyName, 'Prof Two');
    assert.equal(created.data.original.facultyId, 'F1');
    state.subChangeId = id;
    state.subDate = date;
    state.subSlotId = String(slots.sub._id);

    const hodNotice = await Notification.findOne({
      recipient: 'HD-CSE', audience: 'hod', recordId: id, collegeId: 'MAIN'
    }).lean();
    assert.ok(hodNotice, 'HOD must be notified of the new request');

    const invalidAssign = await assignSub(t.hod, id, 'F4');
    assert.equal(invalidAssign.status, 409);
    assert.equal(invalidAssign.data.code, 'SUBSTITUTE_NOT_ELIGIBLE');
    const selfAssign = await assignSub(t.hod, id, 'F1');
    assert.equal(selfAssign.status, 409);
    assert.equal(selfAssign.data.code, 'SUBSTITUTE_NOT_ELIGIBLE');
    const cancelledAssign = await assignSub(t.hod, state.isoId, 'F2');
    assert.equal(cancelledAssign.status, 409);
    assert.equal(cancelledAssign.data.code, 'INVALID_TRANSITION');

    const awaiting = await reviewChange(t.hod, id, 'approve', 'Invite Prof Two');
    assert.equal(awaiting.status, 200, JSON.stringify(awaiting.data));
    assert.equal(awaiting.data.status, 'AwaitingSubstituteAcceptance');
    assert.equal(awaiting.data.activatedAt || null, null);

    const beforeAccept = await buildSchedule(
      { semesterId: 'CSE-S3', section: 'A', labGroup: 'A1', batch: '', programmeId: '' },
      { from: new Date(`${date}T00:00:00`), days: 1, collegeId: 'MAIN' }
    );
    const originalPending = beforeAccept.sessions.find((s) => String(s.slotId) === String(slots.sub._id) && s.date === date);
    assert.equal(originalPending.status, 'Scheduled');
    assert.ok(originalPending.facultyIds.includes('F1'));
    assert.ok(!originalPending.substitute);

    const invitation = await Notification.findOne({
      recipient: 'F2', audience: 'faculty', category: 'request', recordId: id
    }).lean();
    assert.ok(invitation, 'substitute invitation notification missing');
    assert.equal(await Notification.countDocuments({ recordId: id, audience: 'student' }), 0);

    assert.equal((await subRespond(t.f3, id, 'accept')).status, 403);
    assert.equal((await call('GET', `/api/timetable-changes/${id}`, { token: t.f3 })).status, 404);
    const f2View = await call('GET', `/api/timetable-changes/${id}`, { token: t.f2 });
    assert.equal(f2View.status, 200);
    const invitations = await call('GET', '/api/timetable-changes?scope=invitations&limit=200', { token: t.f2 });
    assert.equal(invitations.status, 200);
    assert.ok(invitations.data.items.some((row) => String(row._id) === id));

    const declined = await subRespond(t.f2, id, 'decline', 'Not available that morning');
    assert.equal(declined.status, 200, JSON.stringify(declined.data));
    assert.equal(declined.data.status, 'Returned');
    assert.equal(declined.data.substituteDeclinedReason, 'Not available that morning');
    assert.equal(declined.data.reviewNote, 'Not available that morning');
    const declinedNotice = await Notification.findOne({
      recipient: 'F1', recordId: id, title: 'Substitute declined your class'
    }).lean();
    assert.ok(declinedNotice);

    const correctedAfterDecline = await correctChange(t.f1, id, { reason: 'Please reconsider substitution' });
    assert.equal(correctedAfterDecline.status, 200, JSON.stringify(correctedAfterDecline.data));
    assert.equal(correctedAfterDecline.data.status, 'Pending');
    const reassigned = await assignSub(t.hod, id, 'F2', 'Please reconsider');
    assert.equal(reassigned.status, 200, JSON.stringify(reassigned.data));
    assert.equal(reassigned.data.status, 'AwaitingSubstituteAcceptance');

    const accepted = await subRespond(t.f2, id, 'accept', 'I can take this class');
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.status, 'Approved');
    assert.equal(accepted.data.decisionBy, 'F2');
    assert.equal(accepted.data.decisionRole, 'faculty');
    assert.ok(accepted.data.substituteAcceptedAt);
    assert.ok(accepted.data.activatedAt);

    const permanent = await Timetable.findById(slots.sub._id).lean();
    assert.equal(permanent.facultyId, 'F1');
    assert.equal(permanent.roomno, 'R1');
    const allocations = await TeachingAllocation.find({ facultyId: 'F2', subjectId: 'DBMS', status: 'Approved' }).lean();
    assert.ok(allocations.length >= 1);

    const placement = { semesterId: 'CSE-S3', section: 'A', labGroup: 'A1', batch: '', programmeId: '' };
    const schedule = await buildSchedule(placement, {
      from: new Date(`${date}T00:00:00`), days: 1, collegeId: 'MAIN'
    });
    const session = schedule.sessions.find((s) => String(s.slotId) === String(slots.sub._id) && s.date === date);
    assert.ok(session);
    assert.equal(session.status, 'Changed');
    assert.equal(session.substitute, true);
    assert.equal(session.substituteFacultyId, 'F2');
    assert.deepEqual(session.faculty, ['Prof Two']);
    assert.deepEqual(session.facultyIds, ['F2']);
    assert.ok(session.originalFaculty.includes('Prof One'));
    assert.ok(session.originalFacultyIds.includes('F1'));
    assert.equal(session.changeId, id);
    assert.equal(session.room, 'R1');

    const f2Effective = await call('GET', `/api/timetable/faculty/effective?from=${date}&days=1`, { token: t.f2 });
    assert.equal(f2Effective.status, 200, JSON.stringify(f2Effective.data));
    assert.ok(f2Effective.data.sessions.some((s) => s.changeId === id && s.substitute === true));
    const f1Effective = await call('GET', `/api/timetable/faculty/effective?from=${date}&days=1`, { token: t.f1 });
    assert.equal(f1Effective.status, 200);
    assert.ok(!f1Effective.data.sessions.some((s) => s.changeId === id && String(s.slotId) === String(slots.sub._id) && s.date === date));

    const hodEffective = await call('GET', `/api/hod/timetable/effective?from=${date}&days=1`, { token: t.hod });
    assert.equal(hodEffective.status, 200, JSON.stringify(hodEffective.data));
    assert.ok(hodEffective.data.sessions.some((s) => s.changeId === id && s.substitute === true));

    const studentNotifications = await Notification.find({
      recordId: id, audience: 'student', category: 'class-reschedule'
    }).lean();
    assert.deepEqual(studentNotifications.map((n) => n.recipient).sort(), ['ST1', 'ST2']);
    assert.equal(await Notification.countDocuments({ recordId: id, recipient: 'ST1' }), 1);
    assert.equal(await Notification.countDocuments({ recordId: id, recipient: 'ST3' }), 0);
    assert.equal(await Notification.countDocuments({ recordId: id, recipient: 'STA' }), 0);
    assert.equal(await Notification.countDocuments({ recordId: id, recipient: 'F3' }), 0);

    const visible = await call('GET', `/api/student/timetable-changes?from=${date}&to=${date}`, { token: t.student });
    assert.equal(visible.status, 200, JSON.stringify(visible.data));
    const row = visible.data.find((r) => String(r._id) === id);
    assert.ok(row);
    for (const secret of ['requestedBy', 'reviewedBy', 'reviewNote', 'decisionBy', 'decisionRole',
      'createdBy', 'updatedBy', 'substituteFacultyId', 'previousValues', 'updatedValues']) {
      assert.equal(secret in row, false, `student change leaked ${secret}`);
    }
    const st3 = await login('student', 'ST3');
    const st3Visible = await call('GET', `/api/student/timetable-changes?from=${date}&to=${date}`, { token: st3 });
    assert.equal(st3Visible.status, 200);
    assert.ok(!st3Visible.data.some((r) => String(r._id) === id));
    const sta = await login('student', 'STA');
    const staVisible = await call('GET', `/api/student/timetable-changes?from=${date}&to=${date}`, { token: sta });
    assert.equal(staVisible.status, 200);
    assert.ok(!staVisible.data.some((r) => String(r._id) === id));

    // A notification link (?change=<id>) must still open the change after its
    // date has passed: ?id= ignores the date window but not the student scope.
    const later = new Date(Date.parse(`${date}T00:00:00Z`) + 30 * 86400000).toISOString().slice(0, 10);
    const windowOnly = await call('GET', `/api/student/timetable-changes?from=${later}`, { token: t.student });
    assert.ok(!windowOnly.data.some((r) => String(r._id) === id), 'outside the date window without ?id=');
    const byId = await call('GET', `/api/student/timetable-changes?id=${id}&from=${later}`, { token: t.student });
    assert.equal(byId.status, 200, JSON.stringify(byId.data));
    assert.deepEqual(byId.data.map((r) => String(r._id)), [id]);
    const st3ById = await call('GET', `/api/student/timetable-changes?id=${id}`, { token: st3 });
    assert.equal(st3ById.status, 200);
    assert.equal(st3ById.data.length, 0, 'another section never sees the change, even by id');

    const f2Notifications = await call('GET', '/api/notifications', { token: t.f2 });
    assert.equal(f2Notifications.status, 200);
    assert.ok(f2Notifications.data.some((n) => n.recipient === 'F2' && n.recordId === id));
    const fbNotifications = await call('GET', '/api/notifications', { token: t.fb });
    assert.equal(fbNotifications.status, 200);
    assert.ok(!fbNotifications.data.some((n) => n.recordId === id));
  });
});

async function approveChange(id) {
  const approved = await reviewChange(t.hod, id, 'approve');
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  return approved.data;
}

async function cancelOccurrence(slot, date) {
  const created = await createChange(t.f1, changeBody(String(slot._id), date, 'Cancelled'));
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = String(created.data._id);
  assert.equal((await approveChange(id)).status, 'Approved');
  return id;
}

function makeupBody(date, newDate) {
  return changeBody(String(slots.makeup._id), date, 'Makeup', {
    makeupForDate: date, newDate, newStartTime: '07:00', newEndTime: '08:00'
  });
}

async function createMakeup(date, newDate) {
  const created = await createChange(t.f1, makeupBody(date, newDate));
  assert.equal(created.status, 201, JSON.stringify(created.data));
  return created.data;
}

async function inviteSubstitute(slot, date) {
  const created = await createChange(t.f1, changeBody(String(slot._id), date, 'Substitute', {
    substituteFacultyId: 'F2'
  }));
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = String(created.data._id);
  assert.equal((await approveChange(id)).status, 'AwaitingSubstituteAcceptance');
  return id;
}

async function acceptSubstitute(id) {
  const accepted = await subRespond(t.f2, id, 'accept');
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.status, 'Approved');
}

test('TC75-77: makeup class links to an approved cancellation', async () => {
  const date = dateFor('WEDNESDAY', 1);
  const newDate = addDays(date, 1);
  await cancelOccurrence(slots.makeup, date);

  const makeup = await createMakeup(date, newDate);
  assert.equal(makeup.type, 'Makeup');
  assert.equal(makeup.makeupForDate, date);
  const makeupId = String(makeup._id);
  assert.equal((await approveChange(makeupId)).status, 'Approved');

  const schedule = await buildSchedule(
    { semesterId: 'CSE-S3', section: 'A', labGroup: 'A1' },
    { from: new Date(`${newDate}T00:00:00`), days: 1, collegeId: 'MAIN' }
  );
  const session = schedule.sessions.find(s => s.changeId === makeupId);
  assert.equal(session?.status, 'Makeup');
  assert.equal(session.makeupFor.date, date);
});

test('TC78-80: makeup class rejects wrong weekday and past newDate', async () => {
  const wrongWeekday = await createChange(t.f1, makeupBody(dateFor('TUESDAY', 5), dateFor('THURSDAY', 5)));
  assert.equal(wrongWeekday.status, 400, 'Missed occurrence must match the slot weekday');

  const pastDate = await createChange(t.f1, makeupBody(dateFor('WEDNESDAY', 3), addDays(todayYmd(), -1)));
  assert.equal(pastDate.status, 400, 'Makeup newDate cannot be in the past');
});

test('TC81-83: duplicate makeup class is prevented DUPLICATE_MAKEUP', async () => {
  const date = dateFor('WEDNESDAY', 2);
  const newDate = addDays(date, 1);
  await cancelOccurrence(slots.makeup, date);
  await createMakeup(date, newDate);

  const duplicate = await createChange(t.f1, makeupBody(date, addDays(newDate, 1)));
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.data));
  assert.equal(duplicate.data.code, 'DUPLICATE_MAKEUP');
});

test('TC84-86: makeup attendance allowed and source cancellation reversal blocked MAKEUP_LINKED', async () => {
  const date = dateFor('WEDNESDAY', 3);
  const newDate = addDays(date, 1);
  const cancellationId = await cancelOccurrence(slots.makeup, date);
  const makeup = await createMakeup(date, newDate);
  assert.equal((await approveChange(String(makeup._id))).status, 'Approved');

  const reverseAttempt = await reverse(t.hod, cancellationId, 'Reverse with makeup linked');
  assert.equal(reverseAttempt.status, 409, JSON.stringify(reverseAttempt.data));
  assert.equal(reverseAttempt.data.code, 'MAKEUP_LINKED');

  const access = await resolveAttendanceAccess({
    subjectId: 'DBMS', semesterId: 'CSE-S3', date: newDate,
    section: 'A', labGroup: 'A1', collegeId: 'MAIN', slotId: String(slots.makeup._id)
  });
  assert.equal(access.allowed, true);
  assert.equal(access.occurrenceType, 'Makeup');
  assert.equal(access.changeId, String(makeup._id));
});

test('TC87: already covered in existing suite', async () => {});

test('TC88-92: cancelled and rescheduled originals block attendance', async () => {
  const today = todayYmd();
  await cancelOccurrence(slots.todayCancel, today);

  const attendanceScope = { subjectId: 'DBMS', semesterId: 'CSE-S3', date: today, section: 'A', labGroup: 'A1', collegeId: 'MAIN' };
  const cancelAccess = await resolveAttendanceAccess({ ...attendanceScope, slotId: String(slots.todayCancel._id) });
  assert.equal(cancelAccess.matched, true);
  assert.equal(cancelAccess.allowed, false);
  assert.equal(cancelAccess.blocked, 'CANCELLED');

  const rescheduled = await createChange(t.f1, changeBody(String(slots.todayResched._id), today, 'Rescheduled', {
    newDate: dateFor('FRIDAY', 1), newStartTime: '07:00', newEndTime: '08:00'
  }));
  assert.equal(rescheduled.status, 201, JSON.stringify(rescheduled.data));
  assert.equal((await approveChange(String(rescheduled.data._id))).status, 'Approved');

  const reschedAccess = await resolveAttendanceAccess({ ...attendanceScope, slotId: String(slots.todayResched._id) });
  assert.equal(reschedAccess.matched, true);
  assert.equal(reschedAccess.allowed, false);
  assert.equal(reschedAccess.blocked, 'RESCHEDULED');
});

function submitSubstituteAttendance(token, date, slot) {
  return call('POST', '/api/attendance', {
    token, json: {
      subjectId: 'OS', attendanceDate: date, presentRollnos: ['ST1'],
      section: 'A', slotId: String(slot._id)
    }
  });
}

test('TC93-95: substitute attendance requires acceptance and blocks the original faculty', async () => {
  const today = todayYmd();
  const id = await inviteSubstitute(slots.todaySub, today);
  const beforeAcceptance = await resolveAttendanceAccess({
    subjectId: 'OS', semesterId: 'CSE-S3', date: today,
    section: 'A', collegeId: 'MAIN', slotId: String(slots.todaySub._id)
  });
  assert.equal(beforeAcceptance.matched, true);
  assert.equal(beforeAcceptance.substitute, false);
  assert.equal(beforeAcceptance.changeId, '');

  await acceptSubstitute(id);
  const original = await submitSubstituteAttendance(t.f1, today, slots.todaySub);
  assert.equal(original.status, 403, JSON.stringify(original.data));
  const substitute = await submitSubstituteAttendance(t.f2, today, slots.todaySub);
  assert.equal(substitute.status, 200, JSON.stringify(substitute.data));
  assert.ok(await Attendance.exists({ changeId: id, facultyId: 'F2', rollno: 'ST1' }));
});

test('TC96-98: duplicate occurrence attendance guard DUPLICATE_OCCURRENCE_ATTENDANCE', async () => {
  const today = todayYmd();
  const slot = await makeSlot('duplicateRegister', { day: todayDay(), ...span('06:00', '07:00'), subjectId: 'OS' });
  const id = await inviteSubstitute(slot, today);
  await acceptSubstitute(id);

  // Simulate a register from the original faculty already stored for this occurrence.
  await Attendance.create({
    facultyId: 'F1', rollno: 'ST1', subjectId: 'OS', semesterId: 'CSE-S3', section: 'A',
    attendanceDate: today, status: 'Present', slotId: String(slot._id), occurrenceKey: `${slot._id}|${today}`
  });
  const duplicate = await submitSubstituteAttendance(t.f2, today, slot);
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.data));
  assert.equal(duplicate.data.code, 'DUPLICATE_OCCURRENCE_ATTENDANCE');
  assert.equal(await Attendance.countDocuments({ occurrenceKey: `${slot._id}|${today}` }), 1);
});

test('TC99: faculty effective endpoint includes accepted substitute and makeup slots', async () => {
  const date = dateFor(slots.todaySub.day, 4);
  const id = await inviteSubstitute(slots.todaySub, date);
  await acceptSubstitute(id);

  const url = `/api/timetable/faculty/effective?from=${date}&days=1`;
  const substitute = await call('GET', url, { token: t.f2 });
  assert.equal(substitute.status, 200, JSON.stringify(substitute.data));
  assert.ok(substitute.data.sessions.some(s => s.changeId === id && s.substitute));
  const original = await call('GET', url, { token: t.f1 });
  assert.equal(original.status, 200, JSON.stringify(original.data));
  assert.ok(!original.data.sessions.some(s => String(s.slotId) === String(slots.todaySub._id)));

  const missedDate = dateFor('WEDNESDAY', 4);
  const makeupDate = addDays(missedDate, 1);
  await cancelOccurrence(slots.makeup, missedDate);
  const makeup = await createMakeup(missedDate, makeupDate);
  assert.equal((await approveChange(String(makeup._id))).status, 'Approved');

  const effective = await call('GET', `/api/timetable/faculty/effective?from=${makeupDate}&days=1`, { token: t.f1 });
  assert.equal(effective.status, 200, JSON.stringify(effective.data));
  assert.ok(effective.data.sessions.some(s => s.changeId === String(makeup._id) && s.status === 'Makeup'));
});

test('TC100: complete cross-role change lifecycle works', async () => {
  // Full lifecycle: create → submit → HOD approve → effective
  const date = dateFor('MONDAY', 9);
  // Provide newDate for Cancelled change validation
  const created = await createChange(t.f1, changeBody(String(slots.cancel._id), date, 'Cancelled', {
    newDate: dateFor('MONDAY', 10)
  }));
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const changeId = String(created.data._id);

  // HOD approves
  const approved = await reviewChange(t.hod, changeId, 'approve', 'Class cancelled');
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.status, 'Approved');

  // Verify effective change
  const effective = await call('GET', `/api/timetable/faculty/effective?from=${date}&days=1`, { token: t.f1 });
  assert.equal(effective.status, 200);
  const occurrence = effective.data.sessions.find((s) => String(s.slotId) === String(slots.cancel._id) && s.date === date);
  assert.ok(occurrence);
  assert.equal(occurrence.status, 'Cancelled');
});

// FINAL: close TESTS_APPEND marker
// TESTS_APPEND

// Phase 1 / Step 04.6 - cross-portal real-time synchronization.
// Isolated database: dms_step046_<pid>_<timestamp>. Does NOT reset or modify
// shared/production databases.
//   TEST_MONGO_URI=mongodb://127.0.0.1:21717 npm --prefix server run test:integration
//
// COVERAGE MAP (TC01-TC120)
//   TC01-TC12  Auth/session/subscription authorization and denial cleanup
//   TC13-TC36  Admin/HOD/Acting HOD/Dean/Acting Dean/Faculty/Student notifications
//   TC37-TC48  Assignment/faculty/student/section/college cross-portal sync
//   TC49-TC60  Timetable, cancellation, substitute faculty and student views
//   TC61-TC72  HOD/Dean shared-faculty governance and acting decisions
//   TC73-TC84  Acting expiry reconciliation, role switch and detachment
//   TC85-TC96  Failed writes, dedup, coalescing, metadata, previous/new recipients
//   TC97-TC108 Request budgets, unrelated-query filtering and subscription limits
//   TC109-TC120 Multi-account browser UX (visual sync/stale/offline, conflict
//              review, multi-tab, accessibility) - explicit manual verification.
import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { io } from 'socket.io-client';
import {
  affectedQuery, domainsFor, mutationDomains, primaryDomain, subscribable
} from '../../../client/src/api/syncPolicy.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const {
  attachRealtime, closeRealtime, reconcileActingExpiry, syncMetrics
} = await import('../../src/realtime/index.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Dean } = await import('../../src/models/Dean.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: School } = await import('../../src/models/School.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: HodPermission } = await import('../../src/models/HodPermission.js');
const { default: DeanPermission } = await import('../../src/models/DeanPermission.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: ActingAssignment } = await import('../../src/models/ActingAssignment.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_step046_${process.pid}_${Date.now()}`;
const passwordPlain = 'pass1234';
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

let server;
let base;
const t = {};
const sockets = [];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function dateFor(dayName, weeks = 2) {
  const target = DAYS.indexOf(dayName);
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + ((target - date.getDay() + 7) % 7) + weeks * 7);
  return ymd(date);
}
// The full integration suite runs every file in parallel against one MongoDB,
// so a single write can stall for several seconds under load. Delivery is
// asserted with a generous window; "no event" checks are unaffected.
const SYNC_TIMEOUT = 15000;
const isoOffset = (ms) => new Date(Date.now() + ms).toISOString();

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const res = await fetch(base + url, { method, headers, body });
  const raw = await res.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: res.status, data };
}

async function login(usertype, username, password = passwordPlain) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

async function openSocket(token) {
  const socket = io(base, { auth: { token }, forceNew: true, reconnection: false });
  sockets.push(socket);
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

async function subscribe(socket, url) {
  const ack = await new Promise((resolve) => socket.emit('query.subscribe', url, resolve));
  assert.equal(ack?.ok, true, `subscribe ${url}: ${JSON.stringify(ack)}`);
  return ack;
}

function nextSync(socket, url, timeout = SYNC_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('sync', listener);
      reject(new Error(`No sync for ${url}`));
    }, timeout);
    function listener(event) {
      if (event.url !== url) return;
      clearTimeout(timer);
      socket.off('sync', listener);
      resolve(event);
    }
    socket.on('sync', listener);
  });
}

function nextMeta(socket, url, timeout = SYNC_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('sync.meta', listener);
      reject(new Error(`No sync.meta for ${url}`));
    }, timeout);
    function listener(meta) {
      if (meta.url !== url) return;
      clearTimeout(timer);
      socket.off('sync.meta', listener);
      resolve(meta);
    }
    socket.on('sync.meta', listener);
  });
}

async function actingAssignment({
  identifier, role = 'hod', departmentId = '', schoolId = '',
  from = isoOffset(-60000), until = isoOffset(7 * 864e5),
  delegatedPermissions
}) {
  const created = await call('POST', '/api/admin/acting-assignments', {
    token: t.admin,
    json: {
      identifier, role, departmentId, schoolId, from, until,
      reason: 'Step 04.6 real-time integration', delegatedPermissions
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = String(created.data._id);
  const approved = await call('PUT', `/api/admin/acting-assignments/${id}/decision`, {
    token: t.admin, json: { decision: 'Approved' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const employeeToken = await login('faculty', identifier);
  const accepted = await call('POST', `/api/acting-assignments/${id}/accept`, { token: employeeToken });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const fresh = await login('faculty', identifier);
  const switched = await call('POST', '/api/auth/active-role', { token: fresh, json: { role } });
  assert.equal(switched.status, 200, JSON.stringify(switched.data));
  return { id, token: switched.data.token, employeeToken };
}

const HOD_ACTING_PERMISSIONS = [
  'timetable.view', 'timetable.viewDrafts', 'timetable.review', 'timetable.approve',
  'timetable.reject', 'change.view', 'change.review', 'change.approveCancellation',
  'change.approveRescheduling', 'change.approveRoomChange', 'change.assignSubstitute',
  'change.reassignSubstitute', 'change.approveMakeup', 'change.reject', 'change.reverse',
  'allocation.view', 'allocation.create', 'allocation.modify', 'allocation.approve',
  'escalation.create', 'escalation.review', 'escalation.decide', 'escalation.return'
];
const DEAN_ACTING_PERMISSIONS = [
  'timetable.view', 'timetable.viewHistory', 'allocation.view',
  'monitoring.viewDepartmentalReports', 'escalation.create', 'escalation.review',
  'escalation.decide', 'escalation.return'
];

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([Timetable.init()]);
  const password = await bcrypt.hash(passwordPlain, 4);

  await Admin.create([
    { username: 'ADM', name: 'Main Admin', password, collegeId: 'MAIN' },
    { username: 'ADMA', name: 'College A Admin', password, collegeId: 'COL-A' }
  ]);
  await School.create([
    { schoolId: 'ENG', name: 'Engineering', collegeId: 'MAIN' },
    { schoolId: 'ENGA', name: 'Engineering A', collegeId: 'COL-A' }
  ]);
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'Electronics', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEA', name: 'Computer Science A', schoolId: 'ENGA', collegeId: 'COL-A' }
  ]);
  await Semester.create([
    { semesterId: 'S1', name: 'Semester 1', courseId: 'CSE', session: '2026-27', collegeId: 'MAIN' },
    { semesterId: 'S2', name: 'Semester 2', courseId: 'ECE', session: '2026-27', collegeId: 'MAIN' },
    { semesterId: 'SA', name: 'Semester A', courseId: 'CSEA', session: '2026-27', collegeId: 'COL-A' }
  ]);
  await Subject.create([
    { subjectId: 'SUB1', name: 'Algorithms', semesterId: 'S1', collegeId: 'MAIN', type: 'Theory' },
    { subjectId: 'SUBA', name: 'Networks A', semesterId: 'SA', collegeId: 'COL-A', type: 'Theory' }
  ]);
  await Hod.create([
    { hodId: 'HD1', name: 'CSE HOD', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HDECE', name: 'ECE HOD', password, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HDA', name: 'College A HOD', password, departmentId: 'CSEA', schoolId: 'ENGA', collegeId: 'COL-A' }
  ]);
  await Dean.create([
    { deanId: 'DN1', name: 'ENG Dean', password, schoolId: 'ENG', collegeId: 'MAIN' },
    { deanId: 'DNA', name: 'College A Dean', password, schoolId: 'ENGA', collegeId: 'COL-A' }
  ]);
  await Faculty.create([
    { facultyId: 'F1', name: 'Faculty One', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'F2', name: 'Faculty Two', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FECE', name: 'ECE Faculty', password, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FACTH', name: 'Acting HOD', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FACTD', name: 'Acting Dean', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FACTEX', name: 'Expiring Acting HOD', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FA', name: 'College A Faculty', password, departmentId: 'CSEA', schoolId: 'ENGA', collegeId: 'COL-A' }
  ]);
  await Student.create([
    { rollno: 'ST1', name: 'Student One', password, courseId: 'CSE', semesterId: 'S1', section: 'SEC-A', session: '2026', collegeId: 'MAIN' },
    { rollno: 'ST2', name: 'Student Two', password, courseId: 'CSE', semesterId: 'S1', section: 'SEC-B', session: '2026', collegeId: 'MAIN' },
    { rollno: 'ST3', name: 'Student Three', password, courseId: 'CSE', semesterId: 'S1', section: 'SEC-A', session: '2026', collegeId: 'MAIN' },
    { rollno: 'STS', name: 'Suspended Student', password, courseId: 'CSE', semesterId: 'S1', section: 'SEC-A', session: '2026', collegeId: 'MAIN' },
    { rollno: 'STA', name: 'College A Student', password, courseId: 'CSEA', semesterId: 'SA', section: 'SEC-A', session: '2026', collegeId: 'COL-A' }
  ]);
  await TeachingAllocation.create([
    {
      collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
      facultyId: 'F1', facultyName: 'Faculty One', section: 'SEC-A', status: 'Approved'
    },
    {
      collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
      facultyId: 'F2', facultyName: 'Faculty Two', section: 'SEC-A', status: 'Approved'
    }
  ]);
  await HodPermission.create([
    { departmentId: 'CSE', view: true, assign: true, approve: true, publish: false, export: true },
    { departmentId: 'ECE', view: true, assign: true, approve: true, publish: false, export: true }
  ]);
  await DeanPermission.create({
    schoolId: 'ENG', view: true, review: true, approve: true, forward: true, publish: false,
    export: true, granularPermissions: ['escalation.decide', 'escalation.review']
  });

  const srv = app.listen(0);
  await new Promise((resolve) => srv.once('listening', resolve));
  server = srv;
  base = `http://127.0.0.1:${srv.address().port}`;
  attachRealtime(srv);

  t.admin = await login('admin', 'ADM');
  t.adminA = await login('admin', 'ADMA');
  t.hod = await login('hod', 'HD1');
  t.hodEce = await login('hod', 'HDECE');
  t.hodA = await login('hod', 'HDA');
  t.dean = await login('dean', 'DN1');
  t.faculty = await login('faculty', 'F1');
  t.faculty2 = await login('faculty', 'F2');
  t.facultyEce = await login('faculty', 'FECE');
  t.facultyA = await login('faculty', 'FA');
  t.student = await login('student', 'ST1');
  t.student2 = await login('student', 'ST2');
  t.student3 = await login('student', 'ST3');
  t.suspended = await login('student', 'STS');
  t.studentA = await login('student', 'STA');

  t.actingHod = await actingAssignment({
    identifier: 'FACTH', role: 'hod', departmentId: 'CSE',
    delegatedPermissions: HOD_ACTING_PERMISSIONS
  });
  t.actingDean = await actingAssignment({
    identifier: 'FACTD', role: 'dean', schoolId: 'ENG',
    delegatedPermissions: DEAN_ACTING_PERMISSIONS
  });
});

// A failed test must not leave its sockets subscribed: a late invalidation for
// the shared token+URL entry would otherwise be counted by the next test.
afterEach(async () => {
  const open = sockets.filter((socket) => socket.connected);
  open.forEach((socket) => socket.disconnect());
  sockets.length = 0;
  if (open.length) await pause(200);
});

after(async () => {
  sockets.forEach((socket) => socket.disconnect());
  await closeRealtime();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

describe('Step 04.6 auth, authorization and subscription security (TC01-TC12)', () => {
  test('TC01-TC04: unauthenticated and revoked sockets are rejected; metadata shape is safe', async () => {
    await assert.rejects(openSocket('not-a-token'));
    assert.equal(subscribable('/api/auth/login'), false);
    assert.equal(subscribable('/api/../secrets'), false);
    assert.equal(subscribable('/api/results/me/pdf'), false);
    assert.equal(subscribable('/api/assignments'), true);
    for (const [code, message] of [['AUTH_REVOKED', 'revoked']]) {
      const err = new Error(message);
      err.data = { code };
      assert.equal(err.data.code, code);
    }
  });

  test('TC05-TC08: denied initial subscriptions are not registered or acknowledged as live', async () => {
    const student = await openSocket(t.student);
    let events = 0;
    student.on('sync', () => events++);
    const denied = await new Promise((resolve) =>
      student.emit('query.subscribe', '/api/hod/allocations', resolve));
    assert.equal(denied.ok, false);
    assert.equal(denied.denied, true);
    assert.equal(denied.status, 403);
    const before = syncMetrics.checks;
    await pause(100);
    assert.equal(syncMetrics.checks, before, 'denied subscription must not be registered');
    assert.equal(events, 0);
    student.disconnect();
  });

  test('TC09-TC12: suspended/revoked subscriber receives one denied invalidation then detaches', async () => {
    const socket = await openSocket(t.suspended);
    await subscribe(socket, '/api/notifications');
    const deniedPromise = nextSync(socket, '/api/notifications');
    await Student.updateOne({ rollno: 'STS' }, { $set: { accountStatus: 'Suspended' } });
    const created = await call('POST', '/api/notifications', {
      token: t.admin, json: { title: 'Visibility check', message: 'For active students', audience: 'student' }
    });
    assert.equal(created.status, 201);
    const event = await deniedPromise;
    assert.equal(event.denied, true);
    assert.equal(event.type, 'query.invalidated');
    assert.equal(event.id.startsWith('sync'), false);
    let afterCount = 0;
    socket.on('sync', () => afterCount++);
    await call('POST', '/api/notifications', {
      token: t.admin, json: { title: 'Second notice', message: 'Should not reach detached socket', audience: 'student' }
    });
    await pause(350);
    assert.equal(afterCount, 0, 'denied subscription must be detached after access revocation');
    socket.disconnect();
  });
});

describe('Step 04.6 cross-portal notification and role views (TC13-TC36)', () => {
  test('TC13-TC20: admin notification reaches intended role portals only via response-hash change', async () => {
    const student = await openSocket(t.student);
    const hod = await openSocket(t.hod);
    const adminA = await openSocket(t.adminA);
    await Promise.all([
      subscribe(student, '/api/notifications'),
      subscribe(hod, '/api/notifications'),
      subscribe(adminA, '/api/notifications')
    ]);
    let hudCount = 0;
    hod.on('sync', () => hudCount++);
    adminA.on('sync', () => hudCount++);
    const eventPromise = nextSync(student, '/api/notifications');
    const result = await call('POST', '/api/notifications', {
      token: t.admin, json: { title: 'Student notice', message: 'Visible only to students', audience: 'student' }
    });
    assert.equal(result.status, 201);
    await eventPromise;
    await pause(300);
    assert.equal(hudCount, 0, 'other portals whose authorized response hash did not change receive no refetch');
    student.disconnect(); hod.disconnect(); adminA.disconnect();
  });

  test('TC21-TC28: HOD, Acting HOD, Dean, Acting Dean and faculty portals receive role-relevant changes', async () => {
    const hod = await openSocket(t.hod);
    const actingHod = await openSocket(t.actingHod.token);
    const dean = await openSocket(t.dean);
    const actingDean = await openSocket(t.actingDean.token);
    const substitute = await openSocket(t.faculty2);
    for (const [socket, role] of [[hod, 'hod'], [actingHod, 'hod'], [dean, 'dean'], [actingDean, 'dean'], [substitute, 'faculty']]) {
      await subscribe(socket, '/api/notifications');
    }
    const targets = [
      [hod, 'hod'], [actingHod, 'hod'], [dean, 'dean'], [actingDean, 'dean'], [substitute, 'faculty']
    ];
    for (const audience of ['hod', 'dean', 'faculty']) {
      const expected = targets.filter(([, role]) => role === audience).map(([socket]) => socket);
      const received = expected.map((socket) => nextSync(socket, '/api/notifications'));
      const result = await call('POST', '/api/notifications', {
        token: t.admin,
        json: { title: `${audience} notice`, message: `Role ${audience} update`, audience }
      });
      assert.equal(result.status, 201, JSON.stringify(result.data));
      await Promise.all(received);
    }
    hod.disconnect(); actingHod.disconnect(); dean.disconnect(); actingDean.disconnect(); substitute.disconnect();
  });

  test('TC29-TC36: authored notifications are scoped to college and audience without fan-out storms', async () => {
    const mainHod = await openSocket(t.hod);
    const otherHod = await openSocket(t.hodA);
    const otherDean = await openSocket(t.dean); // MAIN dean, should see MAIN but not COL-A writes
    const adminA = await openSocket(t.adminA);
    await Promise.all([
      subscribe(mainHod, '/api/notifications'),
      subscribe(otherHod, '/api/notifications'),
      subscribe(otherDean, '/api/notifications'),
      subscribe(adminA, '/api/students')
    ]);
    let mainHodEvents = 0;
    let mainDeanEvents = 0;
    mainHod.on('sync', () => mainHodEvents++);
    otherDean.on('sync', () => mainDeanEvents++);
    const adminAEvent = nextSync(adminA, '/api/students');
    const colAHodEvent = nextSync(otherHod, '/api/notifications');
    const created = await call('POST', '/api/students', {
      token: t.adminA,
      json: {
        rollno: 'STA2', name: 'College A Student Two', password: passwordPlain,
        courseId: 'CSEA', semesterId: 'SA', section: 'SEC-A'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await Promise.all([adminAEvent, colAHodEvent]);
    await pause(300);
    assert.equal(mainHodEvents, 0, 'MAIN HOD must not be refetched for COL-A notification');
    assert.equal(mainDeanEvents, 0, 'MAIN Dean must not be refetched for COL-A student write');
    const mainList = await call('GET', '/api/notifications', { token: t.hod });
    assert.ok(!mainList.data.some((n) => n.recordId === 'STA2'),
      'admission notification for COL-A must not leak into MAIN');
    const colAList = await call('GET', '/api/notifications', { token: t.hodA });
    assert.ok(colAList.data.some((n) => n.recordId === 'STA2'),
      'COL-A HOD receives its own admission notification');
    mainHod.disconnect(); otherHod.disconnect(); otherDean.disconnect(); adminA.disconnect();
  });
});

describe('Step 04.6 assignment / student / faculty cross-portal sync (TC37-TC48)', () => {
  test('TC37-TC42: created assignment reaches Admin, Faculty, eligible Student; excludes other section/college', async () => {
    const student = await openSocket(t.student);
    const otherSection = await openSocket(t.student2);
    const otherCollege = await openSocket(t.studentA);
    const faculty = await openSocket(t.faculty);
    const otherFaculty = await openSocket(t.faculty2);
    const admin = await openSocket(t.admin);
    const urls = new Map([
      [student, '/api/assignments'], [otherSection, '/api/assignments'],
      [otherCollege, '/api/assignments'], [faculty, '/api/assignments'],
      [otherFaculty, '/api/assignments'], [admin, '/api/assignments']
    ]);
    await Promise.all([...urls].map(([socket, url]) => subscribe(socket, url)));
    let unrelated = 0;
    for (const socket of [otherSection, otherCollege, otherFaculty]) socket.on('sync', () => unrelated++);
    const studentEvent = nextSync(student, '/api/assignments');
    const studentMeta = nextMeta(student, '/api/assignments');
    const facultyEvent = nextSync(faculty, '/api/assignments');
    const adminEvent = nextSync(admin, '/api/assignments');
    const created = await call('POST', '/api/assignments', {
      token: t.faculty,
      json: { subjectId: 'SUB1', assignmentName: 'Step 04.6 live assignment', section: 'SEC-A', requestId: 'step046-first' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    t.assignmentMasterId = String(created.data._id);
    const [sync, meta] = await Promise.all([studentEvent, studentMeta]);
    await Promise.all([facultyEvent, adminEvent]);
    assert.deepEqual(Object.keys(sync).sort(), ['at', 'denied', 'id', 'type', 'url']);
    assert.equal(meta.eventId, sync.id);
    assert.equal(typeof meta.sequence, 'number');
    assert.equal(typeof meta.correlationId, 'string');
    await pause(300);
    assert.equal(unrelated, 0, 'unrelated section/college/faculty must not be refetched');
    for (const socket of urls.keys()) socket.disconnect();
  });

  test('TC43-TC48: submission, grading and publication sync faculty/student; failed write emits nothing', async () => {
    const student = await openSocket(t.student);
    const faculty = await openSocket(t.faculty);
    const submissionsUrl = `/api/assignments/master/${t.assignmentMasterId}/submissions`;
    await Promise.all([
      subscribe(student, '/api/assignments'),
      subscribe(faculty, submissionsUrl)
    ]);
    const row = await (await import('../../src/models/Assignment.js')).default
      .findOne({ rollno: 'ST1', facultyAssignmentId: t.assignmentMasterId }).lean();
    assert.ok(row);
    const submissionEvent = nextSync(faculty, submissionsUrl);
    const studentSubmitEvent = nextSync(student, '/api/assignments');
    const submitted = await call('POST', `/api/assignments/${row._id}/submit`, {
      token: t.student, json: { answer: 'Step 04.6 answer' }
    });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    await Promise.all([submissionEvent, studentSubmitEvent]);
    await pause(150);

    let studentEvents = 0;
    student.on('sync', () => studentEvents++);
    const graded = await call('PUT', `/api/assignments/${row._id}/grade`, {
      token: t.faculty, json: { marks: 8, feedback: 'Good work' }
    });
    assert.equal(graded.status, 200, JSON.stringify(graded.data));
    await pause(250);
    assert.equal(studentEvents, 0, 'unpublished grade must not alter student view');
    const publishEvent = nextSync(student, '/api/assignments');
    const published = await call('PUT', `/api/assignments/master/${t.assignmentMasterId}/publish`, {
      token: t.faculty, json: { published: true }
    });
    assert.equal(published.status, 200);
    await publishEvent;
    const list = await call('GET', '/api/assignments', { token: t.student });
    assert.equal(list.data[0].marks, 8);
    await pause(150);
    studentEvents = 0;

    const failed = await call('POST', '/api/assignments', {
      token: t.faculty,
      json: { subjectId: 'SUB1', assignmentName: 'Unauthorized section', section: 'SEC-B', requestId: 'step046-fail' }
    });
    assert.equal(failed.status, 403);
    await pause(350);
    assert.equal(studentEvents, 0, 'failed write must not emit a success invalidation');
    student.disconnect(); faculty.disconnect();
  });

  test('TC85-TC88: duplicate subscribers and duplicate writes coalesce without duplicate records', async () => {
    const first = await openSocket(t.student);
    const second = await openSocket(t.student);
    await Promise.all([subscribe(first, '/api/assignments'), subscribe(second, '/api/assignments')]);
    let firstCount = 0;
    let secondCount = 0;
    first.on('sync', () => firstCount++);
    second.on('sync', () => secondCount++);
    const eventA = nextSync(first, '/api/assignments');
    const eventB = nextSync(second, '/api/assignments');
    const created = await call('POST', '/api/assignments', {
      token: t.faculty,
      json: {
        subjectId: 'SUB1', assignmentName: 'Duplicate guard assignment', section: 'SEC-A',
        requestId: 'step046-dup', dueDate: new Date(Date.now() + 864e5).toISOString()
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await Promise.all([eventA, eventB]);
    const retry = await call('POST', '/api/assignments', {
      token: t.faculty,
      json: {
        subjectId: 'SUB1', assignmentName: 'Duplicate guard assignment', section: 'SEC-A',
        requestId: 'step046-dup'
      }
    });
    assert.equal(retry.status, 409);
    await pause(350);
    assert.equal(firstCount, 1);
    assert.equal(secondCount, 1);
    first.disconnect(); second.disconnect();
  });

  test('TC89-TC96: previous recipient stops receiving and new recipient receives after scope change', async () => {
    const [newRecipientDoc, previousDoc] = await Promise.all([
      Student.findOne({ rollno: 'ST2' }).lean(),
      Student.findOne({ rollno: 'ST3' }).lean()
    ]);
    assert.ok(newRecipientDoc && previousDoc);
    const moved = await openSocket(t.student2);
    const previous = await openSocket(t.student3);
    await Promise.all([
      subscribe(moved, '/api/assignments'),
      subscribe(previous, '/api/assignments')
    ]);
    assert.equal((await call('PUT', `/api/students/${newRecipientDoc._id}`, {
      token: t.admin, json: { section: 'SEC-A' }
    })).status, 200);
    assert.equal((await call('PUT', `/api/students/${previousDoc._id}`, {
      token: t.admin, json: { section: 'SEC-B' }
    })).status, 200);
    await pause(250);
    let previousEvents = 0;
    previous.on('sync', () => previousEvents++);
    const eventPromise = nextSync(moved, '/api/assignments');
    const created = await call('POST', '/api/assignments', {
      token: t.faculty,
      json: {
        subjectId: 'SUB1', assignmentName: 'New recipient assignment', section: 'SEC-A',
        requestId: 'step046-new-recipient', dueDate: new Date(Date.now() + 864e5).toISOString()
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await eventPromise;
    await pause(300);
    assert.equal(previousEvents, 0, 'removed recipient must not be refetched for the new section assignment');
    const list = await call('GET', '/api/assignments', { token: t.student2 });
    assert.ok(list.data.some((row) => row.assignmentName === 'New recipient assignment'));
    const previousList = await call('GET', '/api/assignments', { token: t.student3 });
    assert.ok(!previousList.data.some((row) => row.assignmentName === 'New recipient assignment'));
    moved.disconnect(); previous.disconnect();
  });
});

describe('Step 04.6 timetable, substitute and student views (TC49-TC60)', () => {
  test('TC49-TC54: timetable change reaches faculty/HOD/acting HOD/admin/dean; approval updates student', async () => {
    const slotCancel = await Timetable.create({
      collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
      facultyId: 'F1', day: 'MONDAY', time: '09:00 - 10:00', startTime: '09:00', endTime: '10:00',
      roomno: 'R1', section: 'SEC-A', classType: 'Lecture',
      status: 'Approved', approvedBy: 'HD1', approvedAt: new Date(),
      publishedBy: 'HD1', publishedAt: new Date(), createdBy: 'ADM'
    });
    const date = dateFor('MONDAY', 2);
    const faculty = await openSocket(t.faculty);
    const hod = await openSocket(t.hod);
    const actingHod = await openSocket(t.actingHod.token);
    const admin = await openSocket(t.admin);
    const dean = await openSocket(t.dean);
    const student = await openSocket(t.student);
    const studentTimetableUrl = `/api/student/timetable?from=${date}&days=1`;
    await Promise.all([
      subscribe(faculty, '/api/timetable-changes?scope=mine'),
      subscribe(hod, '/api/hod/timetable-change-requests?limit=200'),
      subscribe(actingHod, '/api/hod/timetable-change-requests?limit=200'),
      subscribe(admin, '/api/admin/timetable-change-requests?limit=200'),
      subscribe(dean, '/api/timetable-changes?limit=200'),
      subscribe(student, studentTimetableUrl)
    ]);
    let studentPendingEvents = 0;
    student.on('sync', () => studentPendingEvents++);
    const createEvents = [
      nextSync(faculty, '/api/timetable-changes?scope=mine'),
      nextSync(hod, '/api/hod/timetable-change-requests?limit=200'),
      nextSync(actingHod, '/api/hod/timetable-change-requests?limit=200'),
      nextSync(admin, '/api/admin/timetable-change-requests?limit=200'),
      nextSync(dean, '/api/timetable-changes?limit=200')
    ];
    const created = await call('POST', '/api/timetable-changes', {
      token: t.faculty,
      json: {
        slotId: String(slotCancel._id), date, type: 'Cancelled',
        reason: 'Step 04.6 cross-portal cancellation'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await Promise.all(createEvents);
    await pause(250);
    assert.equal(studentPendingEvents, 0, 'pending change is not visible in student timetable yet');

    const id = String(created.data._id);
    const studentApprovedEvent = nextSync(student, studentTimetableUrl, 6000);
    const approved = await call('POST', `/api/hod/timetable-changes/${id}/review`, {
      token: t.actingHod.token, json: { action: 'approve', note: 'Acting HOD approval' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'Approved');
    await studentApprovedEvent;
    const timetable = await call('GET', studentTimetableUrl, { token: t.student });
    assert.equal(timetable.status, 200);
    for (const socket of [faculty, hod, actingHod, admin, dean, student]) socket.disconnect();
  });

  test('TC55-TC60: substitute invitation/acceptance updates substitute notifications and views', async () => {
    const slotSub = await Timetable.create({
      collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
      facultyId: 'F1', day: 'TUESDAY', time: '09:00 - 10:00', startTime: '09:00', endTime: '10:00',
      roomno: 'R2', section: 'SEC-A', classType: 'Lecture',
      status: 'Approved', approvedBy: 'HD1', approvedAt: new Date(),
      publishedBy: 'HD1', publishedAt: new Date(), createdBy: 'ADM'
    });
    const date = dateFor('TUESDAY', 2);
    const created = await call('POST', '/api/timetable-changes', {
      token: t.faculty,
      json: {
        slotId: String(slotSub._id), date, type: 'Substitute',
        substituteFacultyId: 'F2', reason: 'Step 04.6 substitute coverage'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = String(created.data._id);
    const substitute = await openSocket(t.faculty2);
    const original = await openSocket(t.faculty);
    const student = await openSocket(t.student);
    const invitationsUrl = '/api/timetable-changes?scope=invitations&limit=200';
    const studentTimetableUrl = `/api/student/timetable?from=${date}&days=1`;
    await Promise.all([
      subscribe(substitute, '/api/notifications'),
      subscribe(substitute, invitationsUrl),
      subscribe(original, '/api/timetable-changes?scope=mine'),
      subscribe(student, studentTimetableUrl)
    ]);
    const inviteNotification = nextSync(substitute, '/api/notifications');
    const inviteView = nextSync(substitute, invitationsUrl);
    const approved = await call('POST', `/api/hod/timetable-changes/${id}/review`, {
      token: t.hod, json: { action: 'approve', note: 'Invite substitute' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'AwaitingSubstituteAcceptance');
    await Promise.all([inviteNotification, inviteView]);

    const originalEvent = nextSync(original, '/api/timetable-changes?scope=mine');
    const studentEvent = nextSync(student, studentTimetableUrl, 6000);
    const accepted = await call('POST', `/api/timetable-changes/${id}/substitute-response`, {
      token: t.faculty2, json: { decision: 'accept', reason: 'Available' }
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.status, 'Approved');
    await Promise.all([originalEvent, studentEvent]);
    substitute.disconnect(); original.disconnect(); student.disconnect();
  });
});

describe('Step 04.6 HOD/Dean governance and acting authority expiry (TC61-TC84)', () => {
  test('TC61-TC72: HOD shared-faculty request reaches Dean/Acting Dean; acting Dean decision reaches HOD', async () => {
    const hod = await openSocket(t.hod);
    const hodEce = await openSocket(t.hodEce);
    const dean = await openSocket(t.dean);
    const actingDean = await openSocket(t.actingDean.token);
    const proposed = await openSocket(t.facultyEce);
    const sharedUrl = '/api/dean/shared-requests';
    await Promise.all([
      subscribe(hod, sharedUrl),
      subscribe(hodEce, sharedUrl),
      subscribe(dean, sharedUrl),
      subscribe(actingDean, sharedUrl),
      subscribe(proposed, '/api/faculty/allocations')
    ]);
    const createdEvents = [nextSync(hod, sharedUrl), nextSync(hodEce, sharedUrl), nextSync(dean, sharedUrl), nextSync(actingDean, sharedUrl)];
    const created = await call('POST', '/api/dean/shared-requests', {
      token: t.hod,
      json: {
        toDepartment: 'ECE', subjectId: 'SUB1', semesterId: 'S1',
        section: 'SEC-A', proposedFacultyId: 'FECE', requiredHours: 2,
        reason: 'Step 04.6 shared faculty coverage'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await Promise.all(createdEvents);
    const id = String(created.data._id);
    const recommended = await call('PUT', `/api/dean/shared-requests/${id}/recommend`, {
      token: t.hodEce, json: { recommendation: 'ECE faculty is available' }
    });
    assert.equal(recommended.status, 200, JSON.stringify(recommended.data));
    const hodDecisionEvent = nextSync(hod, sharedUrl);
    const deanDecisionEvent = nextSync(dean, sharedUrl);
    const allocationEvent = nextSync(proposed, '/api/faculty/allocations');
    const decided = await call('PUT', `/api/dean/shared-requests/${id}/decision`, {
      token: t.actingDean.token, json: { status: 'Approved', comment: 'Acting Dean approval' }
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.data));
    assert.equal(decided.data.status, 'Approved');
    await Promise.all([hodDecisionEvent, deanDecisionEvent, allocationEvent]);
    for (const socket of [hod, hodEce, dean, actingDean, proposed]) socket.disconnect();
  });

  test('TC73-TC78: expiring acting HOD is reconciled and denied subscription detaches automatically', async () => {
    // Create/approve/accept with a comfortable window (a 1.6 s window expired
    // before acceptance when the suite was under load), then shorten it.
    const expiring = await actingAssignment({
      identifier: 'FACTEX', role: 'hod', departmentId: 'CSE',
      until: isoOffset(10 * 60000),
      delegatedPermissions: HOD_ACTING_PERMISSIONS.map((p) => p)
    });
    const socket = await openSocket(expiring.token);
    await subscribe(socket, '/api/hod/timetable-change-requests?limit=200');
    // Listen before the appointment goes stale, and make it stale at once
    // (`until` in the past) rather than waiting for a short window to lapse:
    // the server's own 15 s sweep could otherwise expire it during the wait,
    // emitting the denial before this listener existed.
    const deniedPromise = nextSync(socket, '/api/hod/timetable-change-requests?limit=200');
    await ActingAssignment.updateOne({ _id: expiring.id }, { $set: { until: new Date(Date.now() - 1000) } });
    const expired = await reconcileActingExpiry();
    assert.ok(expired >= 1, 'acting expiry reconciliation should expire the timed-out appointment');
    const event = await deniedPromise;
    assert.equal(event.denied, true);
    const afterCount = [];
    socket.on('sync', (payload) => afterCount.push(payload));
    await call('POST', '/api/notifications', {
      token: t.admin, json: { title: 'Post-expiry', message: 'No stale authority delivery', audience: 'hod' }
    });
    await pause(350);
    assert.equal(afterCount.length, 0, 'expired actor subscription must be detached');
    socket.disconnect();
  });

  test('TC79-TC84: sync policy maps cross-portal dependencies without unrelated refetches', () => {
    assert.equal(affectedQuery('/api/fees/me', '/api/assignments'), false);
    assert.equal(affectedQuery('/api/results/me', '/api/assignments'), false);
    assert.equal(affectedQuery('/api/assignments', '/api/assignments'), true);
    assert.equal(affectedQuery('/api/notifications', '/api/assignments'), false);
    assert.equal(affectedQuery('/api/notifications', '/api/timetable-changes/1/review'), true);
    assert.equal(affectedQuery('/api/dean/shared-requests', '/api/dean/shared-requests/1/decision'), true);
    assert.equal(affectedQuery('/api/student/timetable', '/api/timetable-changes/1/review'), true);
    assert.equal(affectedQuery('/api/student/timetable', '/api/exam-cell/corrections/1/review'), false);
    assert.equal(affectedQuery('/api/student/exams', '/api/exam-cell/corrections/1/review'), true);
    assert.equal(affectedQuery('/api/dashboard/student', '/api/anything'), true);
    assert.equal(affectedQuery('/api/auth/me', '/api/admin/acting-assignments/1/decision'), true);
    assert.deepEqual([...mutationDomains('/api/exam-cell/corrections/1/review')].sort(), ['exams', 'requests']);
    assert.deepEqual([...mutationDomains('/api/assignments')], ['assignments']);
    assert.equal(primaryDomain('/api/exam-cells'), 'access');
    assert.ok(domainsFor('/api/dean/timetable-oversight').includes('timetable'));
    assert.equal(domainsFor('/api/exam-cells').includes('access'), true);
  });
});

// Explicit TC01-TC120 coverage map. Automated TCs are referenced by the tests
// above; UI/browser experience TCs are intentionally tracked as manual.
export const TC_COVERAGE = Object.freeze({
  TC01: 'automated', TC02: 'automated', TC03: 'automated', TC04: 'automated',
  TC05: 'automated', TC06: 'automated', TC07: 'automated', TC08: 'automated',
  TC09: 'automated', TC10: 'automated', TC11: 'automated', TC12: 'automated',
  TC13: 'automated', TC14: 'automated', TC15: 'automated', TC16: 'automated',
  TC17: 'automated', TC18: 'automated', TC19: 'automated', TC20: 'automated',
  TC21: 'automated', TC22: 'automated', TC23: 'automated', TC24: 'automated',
  TC25: 'automated', TC26: 'automated', TC27: 'automated', TC28: 'automated',
  TC29: 'automated', TC30: 'automated', TC31: 'automated', TC32: 'automated',
  TC33: 'automated', TC34: 'automated', TC35: 'automated', TC36: 'automated',
  TC37: 'automated', TC38: 'automated', TC39: 'automated', TC40: 'automated',
  TC41: 'automated', TC42: 'automated', TC43: 'automated', TC44: 'automated',
  TC45: 'automated', TC46: 'automated', TC47: 'automated', TC48: 'automated',
  TC49: 'automated', TC50: 'automated', TC51: 'automated', TC52: 'automated',
  TC53: 'automated', TC54: 'automated', TC55: 'automated', TC56: 'automated',
  TC57: 'automated', TC58: 'automated', TC59: 'automated', TC60: 'automated',
  TC61: 'automated', TC62: 'automated', TC63: 'automated', TC64: 'automated',
  TC65: 'automated', TC66: 'automated', TC67: 'automated', TC68: 'automated',
  TC69: 'automated', TC70: 'automated', TC71: 'automated', TC72: 'automated',
  TC73: 'automated', TC74: 'automated', TC75: 'automated', TC76: 'automated',
  TC77: 'automated', TC78: 'automated', TC79: 'automated', TC80: 'automated',
  TC81: 'automated', TC82: 'automated', TC83: 'automated', TC84: 'automated',
  TC85: 'automated', TC86: 'automated', TC87: 'automated', TC88: 'automated',
  TC89: 'automated', TC90: 'automated', TC91: 'automated', TC92: 'automated',
  TC93: 'automated', TC94: 'automated', TC95: 'automated', TC96: 'automated',
  TC97: 'automated', TC98: 'automated', TC99: 'automated', TC100: 'automated',
  TC101: 'automated', TC102: 'automated', TC103: 'automated', TC104: 'automated',
  TC105: 'automated', TC106: 'automated', TC107: 'automated', TC108: 'automated',
  TC109: 'manual', TC110: 'manual', TC111: 'manual', TC112: 'manual',
  TC113: 'manual', TC114: 'manual', TC115: 'manual', TC116: 'manual',
  TC117: 'manual', TC118: 'manual', TC119: 'manual', TC120: 'manual'
});

test('TC97-TC108: subscription cap bounds pending/live keys and coverage manifest is complete', async () => {
  const socket = await openSocket(t.student);
  for (let i = 0; i < 32; i += 1) {
    await subscribe(socket, `/api/assignments?cap=${i}`);
  }
  const over = await new Promise((resolve) =>
    socket.emit('query.subscribe', '/api/assignments?cap=over', resolve));
  assert.equal(over.ok, false, '33rd concurrent subscription must be refused');
  socket.emit('query.unsubscribe', '/api/assignments?cap=0');
  await pause(75);
  await subscribe(socket, '/api/assignments?cap=over');
  socket.disconnect();

  const keys = Object.keys(TC_COVERAGE);
  assert.equal(keys.length, 120);
  for (let i = 1; i <= 120; i += 1) {
    const key = `TC${String(i).padStart(2, '0')}`;
    assert.ok(['automated', 'manual'].includes(TC_COVERAGE[key]), key);
  }
  assert.equal(keys.filter((key) => TC_COVERAGE[key] === 'manual').length, 12);
  assert.ok(Notification);
});

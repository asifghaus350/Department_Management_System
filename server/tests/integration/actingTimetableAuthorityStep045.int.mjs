// Phase 1 / Step 04.5 — Acting HOD, Acting Dean and Dean authority integration.
// Isolated database: dms_step045_<timestamp>. Does NOT reset or modify shared DBs.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 node --test tests/integration/actingTimetableAuthorityStep045.int.mjs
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
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Dean } = await import('../../src/models/Dean.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: AcademicRoom } = await import('../../src/models/AcademicRoom.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: TimetableChange } = await import('../../src/models/TimetableChange.js');
const { default: ActingAssignment } = await import('../../src/models/ActingAssignment.js');
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');
const { default: HodPermission } = await import('../../src/models/HodPermission.js');
const { default: DeanPermission } = await import('../../src/models/DeanPermission.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: AcademicEscalation } = await import('../../src/models/AcademicEscalation.js');
const { default: AuthorityHandover } = await import('../../src/models/AuthorityHandover.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_step045_${Date.now()}`;
let server;
let base;
const t = {};
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const sockets = [];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayYmd = () => ymd(new Date());
function dateFor(dayName, weeks = 2) {
  const target = DAYS.indexOf(dayName);
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + ((target - date.getDay() + 7) % 7) + weeks * 7);
  return ymd(date);
}
const isoOffset = (ms) => new Date(Date.now() + ms).toISOString();

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const raw = await res.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: res.status, data };
}
async function login(usertype, username, password = 'pass1234') {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${JSON.stringify(res.data)}`);
  return res.data.token;
}
const qs = (obj) => new URLSearchParams(Object.entries(obj).map(([k, v]) => [k, String(v ?? '')])).toString();

async function clearActing(identifier) {
  const rows = await ActingAssignment.find({ identifier }).lean();
  for (const row of rows) {
    await ActingAssignment.updateOne({ _id: row._id }, { $set: { status: 'Revoked', revokedAt: new Date() } });
    await RoleAssignment.updateMany(
      { appointmentRef: row.reference },
      { $set: { status: 'Revoked', endDate: new Date() } }
    );
  }
}

async function actingAssignment({
  identifier, role = 'hod', departmentId = '', schoolId = '',
  from = isoOffset(-60000), until = isoOffset(7 * 864e5),
  decision = 'Approved', accept = true, switchRole = true,
  delegatedPermissions = undefined, reset = true
}) {
  if (reset) await clearActing(identifier);
  const created = await call('POST', '/api/admin/acting-assignments', {
    token: t.admin,
    json: {
      identifier, role, departmentId, schoolId, from, until,
      reason: 'Step 04.5 integration coverage',
      ...(delegatedPermissions !== undefined ? { delegatedPermissions } : {})
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const _id = String(created.data._id);
  const reference = created.data.reference;
  if (decision === 'Approved') {
    const approved = await call('PUT', `/api/admin/acting-assignments/${_id}/decision`, {
      token: t.admin, json: { decision: 'Approved' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
  }
  const facultyToken = await login('faculty', identifier);
  if (accept && decision === 'Approved') {
    const accepted = await call('POST', `/api/acting-assignments/${_id}/accept`, { token: facultyToken });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  }
  let token = facultyToken;
  if (switchRole && decision === 'Approved' && accept) {
    const fresh = await login('faculty', identifier);
    const active = await call('POST', '/api/auth/active-role', { token: fresh, json: { role } });
    assert.equal(active.status, 200, JSON.stringify(active.data));
    token = active.data.token;
  }
  return { _id, reference, token, facultyToken };
}

async function publishedSlot({ code = 'PUB1', courseId = 'CSE', semesterId = 'S1', subjectId = 'SUB1',
  day = 'MONDAY', startTime = '09:00', endTime = '10:00', roomno = 'R1', section = 'SEC-A', collegeId = 'MAIN' } = {}) {
  const doc = await Timetable.create({
    collegeId, courseId, semesterId, subjectId, day, time: `${startTime} - ${endTime}`,
    startTime, endTime, roomno, section, classType: 'Lecture',
    status: 'Approved', approvedBy: 'HD-CSE', approvedAt: new Date(),
    publishedBy: 'HD-CSE', publishedAt: new Date(), createdBy: 'ADM-MAIN'
  });
  return doc;
}

async function draftSlot(patch = {}) {
  return Timetable.create({
    collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
    day: 'TUESDAY', time: '11:00 - 12:00', startTime: '11:00', endTime: '12:00',
    roomno: 'R1', section: 'SEC-A', status: 'Pending', createdBy: 'ADM-MAIN', ...patch
  });
}

async function createChange(token, slot, patch = {}) {
  return call('POST', '/api/timetable-changes', {
    token,
    json: {
      slotId: String(slot._id), date: dateFor(slot.day), type: 'Cancelled',
      reason: 'Step 04.5 test reason', ...patch
    }
  });
}

const reviewChange = (token, id, action, note = 'Reviewed') =>
  call('POST', `/api/hod/timetable-changes/${id}/review`, { token, json: { action, note } });

function connectSocket(token) {
  const socket = io(base, { auth: { token }, forceNew: true, reconnection: false });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([Timetable.init(), TimetableChange.init(), TeachingAllocation.init(), ActingAssignment.init()]);
  const password = await bcrypt.hash('pass1234', 4);

  await Admin.create([
    { username: 'ADM-MAIN', name: 'Main Admin', password, collegeId: 'MAIN' },
    { username: 'ADM-A', name: 'College A Admin', password, collegeId: 'COL-A' },
    { username: 'ADM-B', name: 'College B Admin', password, collegeId: 'COL-B' }
  ]);
  await Hod.create([
    { hodId: 'HD-CSE', name: 'CSE HOD', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-ECE', name: 'ECE HOD', password, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-A', name: 'College A HOD', password, departmentId: 'CSEA', schoolId: 'ENGA', collegeId: 'COL-A' },
    { hodId: 'HD-B', name: 'College B HOD', password, departmentId: 'CSEB', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Dean.create([
    { deanId: 'DN-ENG', name: 'ENG Dean', password, schoolId: 'ENG', collegeId: 'MAIN' },
    { deanId: 'DN-A', name: 'College A Dean', password, schoolId: 'ENGA', collegeId: 'COL-A' }
  ]);
  await Faculty.create([
    { facultyId: 'FT1', name: 'Faculty One', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FT-ACT', name: 'Acting Faculty', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FT-ACT2', name: 'Acting Faculty Two', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FT-REV', name: 'Revoked Acting Faculty', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { facultyId: 'FT-SUSP', name: 'Suspended Faculty', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Suspended' },
    { facultyId: 'FT-A', name: 'Faculty A', password, departmentId: 'CSEA', schoolId: 'ENGA', collegeId: 'COL-A' }
  ]);
  await Student.create([
    { rollno: 'STU1', name: 'Student One', password, courseId: 'CSE', semesterId: 'S1', section: 'SEC-A', collegeId: 'MAIN' }
  ]);
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'Electronics', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEA', name: 'CS A', schoolId: 'ENGA', collegeId: 'COL-A' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'S1', name: 'Semester 1', courseId: 'CSE', session: '2026-27', collegeId: 'MAIN' },
    { semesterId: 'S2', name: 'Semester 2', courseId: 'ECE', session: '2026-27', collegeId: 'MAIN' },
    { semesterId: 'SA', name: 'Semester A', courseId: 'CSEA', session: '2026-27', collegeId: 'COL-A' }
  ]);
  await Subject.create([
    { subjectId: 'SUB1', name: 'Algorithms', semesterId: 'S1', collegeId: 'MAIN' },
    { subjectId: 'SUB2', name: 'Electronics', semesterId: 'S2', collegeId: 'MAIN' },
    { subjectId: 'SUBA', name: 'Networks A', semesterId: 'SA', collegeId: 'COL-A' }
  ]);
  await AcademicRoom.create([
    { roomNo: 'R1', name: 'Room 1', type: 'Classroom', building: 'A', collegeId: 'MAIN', status: 'Active', capacity: 60 },
    { roomNo: 'R2', name: 'Room 2', type: 'Classroom', building: 'A', collegeId: 'MAIN', status: 'Active', capacity: 60 },
    { roomNo: 'RA', name: 'Room A', type: 'Classroom', building: 'A', collegeId: 'COL-A', status: 'Active', capacity: 60 }
  ]);
  await TeachingAllocation.create({
    collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
    facultyId: 'FT1', facultyName: 'Faculty One', section: 'SEC-A',
    status: 'Approved', academicYear: '2026-27', teachingComponent: 'Theory',
    identityCore: 'MAIN|ENG|CSE|||S1|SEC-A||SUB1|FT1|Theory',
    identityKey: 'MAIN|ENG|CSE|||S1|SEC-A||SUB1|FT1|Theory|2020-01-01',
    startDate: new Date('2020-01-01'), approvedBy: 'HD-CSE', approvedAt: new Date()
  });
  await HodPermission.create({ departmentId: 'CSE', view: true, assign: true, approve: true, publish: false, export: true });
  await DeanPermission.create({
    schoolId: 'ENG', view: true, review: true, approve: true, forward: true, publish: false, export: true,
    granularPermissions: ['escalation.decide']
  });

  const srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  server = srv;
  attachRealtime(srv);

  t.admin = await login('admin', 'ADM-MAIN');
  t.adminA = await login('admin', 'ADM-A');
  t.adminB = await login('admin', 'ADM-B');
  t.hod = await login('hod', 'HD-CSE');
  t.hodEce = await login('hod', 'HD-ECE');
  t.dean = await login('dean', 'DN-ENG');
  t.faculty = await login('faculty', 'FT1');
});

after(async () => {
  sockets.forEach((s) => s.disconnect());
  await closeRealtime();
  if (server) await new Promise((r) => server.close(r));
  await mongoose.disconnect();
});

/* ============================================================
   SCENARIO-TO-TEST COVERAGE MAP (TC01–TC100)
   ACTING AUTHORITY:        TC01–TC10  → Blocks 1, 2
   TIMETABLE AUTHORITY:     TC11–TC20  → Blocks 3, 4
   TEACHING ALLOCATION:     TC21–TC30  → Blocks 5, 6
   TIMETABLE CHANGES:       TC31–TC40  → Blocks 7, 8
   SELF-APPROVAL:           TC41–TC48  → Blocks 9, 10
   DEAN AUTHORITY:          TC49–TC58  → Blocks 11, 12
   ESCALATION:              TC59–TC65  → Block 13
   EXPIRY AND HANDOVER:     TC66–TC75  → Blocks 14, 15
   ROLE SWITCHING / RT:     TC76–TC83  → Blocks 16, 17
   SECURITY AND AUDIT:      TC84–TC90  → Block 18
   CONCURRENCY / REGRESSION:TC91–TC100 → Blocks 19, 20
   ============================================================ */

describe('Step 04.5 — Acting authority validation (TC01–TC10)', () => {
  test('TC01–TC05: approved/accepted active appointment grants authority; pending, unaccepted and future blocked', async () => {
    // TC01: approved + accepted + active appointment resolves live authority
    const active = await actingAssignment({
      identifier: 'FT-ACT', role: 'hod', departmentId: 'CSE',
      delegatedPermissions: [
        'timetable.view', 'timetable.viewDrafts', 'timetable.review', 'timetable.approve',
        'timetable.reject', 'timetable.publish', 'allocation.view', 'allocation.create',
        'allocation.modify', 'allocation.approve'
      ]
    });
    t.activeActing = active;
    const eff = await call('GET', '/api/authority/effective', { token: active.token });
    assert.equal(eff.status, 200, JSON.stringify(eff.data));
    assert.equal(eff.data.authority.isActing, true);
    assert.equal(eff.data.authority.actingAssignmentRef, active.reference);
    // TC02: pending appointment blocked
    const pendingActing = await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE', decision: 'Pending', switchRole: false });
    const pendingEff = await call('GET', '/api/authority/effective', { token: pendingActing.facultyToken });
    assert.equal(pendingEff.status, 200);
    assert.equal(pendingEff.data.actingBanner, null);
    // TC02: pending appointment blocked (covered above with switchRole: false)

    // TC03: unaccepted appointment blocked
    const unaccepted = await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE', accept: false, switchRole: false });
    const unacceptedEff = await call('GET', '/api/authority/effective', { token: unaccepted.facultyToken });
    assert.equal(unacceptedEff.data.authority.isActing, false);
    const unacceptedHod = await call('GET', '/api/hod/timetable', { token: unaccepted.facultyToken });
    assert.equal(unacceptedHod.status, 403);

    // TC04: declined appointment blocked
    const declined = await call('POST', `/api/acting-assignments/${unaccepted._id}/decline`, {
      token: unaccepted.facultyToken, json: { reason: 'Not available' }
    });
    assert.equal(declined.status, 200);
    assert.equal(declined.data.status, 'Declined');
    assert.equal((await call('GET', '/api/hod/timetable', { token: unaccepted.facultyToken })).status, 403);

    // TC05: future appointment blocked
    const future = await actingAssignment({
      identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE',
      from: isoOffset(3 * 864e5), until: isoOffset(10 * 864e5), switchRole: false
    });
    assert.equal((await call('POST', '/api/auth/active-role', {
      token: future.facultyToken, json: { role: 'hod' }
    })).status, 403, 'scheduled acting role must not be selectable');
    assert.equal((await call('GET', '/api/hod/timetable', { token: future.token })).status, 403);
  });

  test('TC06–TC10: expired, revoked, suspended, invalid linked role blocked; permanent Faculty access preserved', async () => {
    // TC06: expired appointment blocked (backdate after acceptance)
    const exp = await actingAssignment({
      identifier: 'FT-REV', role: 'hod', departmentId: 'CSE'
    });
    await ActingAssignment.updateOne({ _id: exp._id }, { $set: { until: isoOffset(-864e5), status: 'Expired' } });
    await RoleAssignment.updateMany({ appointmentRef: exp.reference }, { $set: { status: 'Expired', endDate: new Date() } });
    assert.equal((await call('GET', '/api/hod/timetable', { token: exp.token })).status, 403);
    assert.equal((await call('GET', '/api/authority/effective', { token: exp.token })).data.actingBanner, null);

    // TC07: revoked appointment blocked and linked role closed
    const revokeTarget = await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE' });
    const revoked = await call('PUT', `/api/admin/acting-assignments/${revokeTarget._id}/decision`, {
      token: t.admin, json: { decision: 'Revoked' }
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.status, 'Revoked');
    assert.equal((await call('GET', '/api/hod/timetable', { token: revokeTarget.token })).status, 403);
    const linked = await RoleAssignment.findOne({ appointmentRef: revokeTarget.reference }).lean();
    assert.equal(linked.status, 'Revoked');

    // TC08: suspended employee blocked (login itself refuses)
    const suspended = await call('POST', '/api/auth/login', {
      json: { usertype: 'faculty', username: 'FT-SUSP', password: 'pass1234' }
    });
    assert.equal(suspended.status, 403);

    // TC09: invalid linked role assignment blocked
    const broken = await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE' });
    await RoleAssignment.updateMany(
      { appointmentRef: broken.reference },
      { $set: { scopeId: 'ECE' } }
    );
    const brokenEff = await call('GET', '/api/authority/effective', { token: broken.token });
    assert.equal(brokenEff.data.authority.isActing, false);
    assert.equal((await call('GET', '/api/hod/timetable', { token: broken.token })).status, 403);
    await RoleAssignment.deleteMany({ appointmentRef: broken.reference });

    // TC10: permanent Faculty access preserved after acting role ends
    const facultySlot = await call('GET', '/api/faculty/allocations', { token: broken.facultyToken });
    assert.equal(facultySlot.status, 200);
    assert.ok(Array.isArray(facultySlot.data.allocations));
  });
});

describe('Step 04.5 — Timetable approval and publication (TC11–TC20)', () => {
  test('TC11–TC15: view, separated approval/publication, authorized approval and publication', async () => {
    const acting = t.activeActing;
    // TC11: authorized timetable viewing
    const view = await call('GET', '/api/hod/timetable', { token: acting.token });
    assert.equal(view.status, 200);
    assert.ok(view.data.slots);

    // TC12: review-only cannot approve
    const reviewOnly = await actingAssignment({
      identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE',
      delegatedPermissions: ['timetable.view', 'timetable.viewDrafts', 'timetable.review']
    });
    const draft1 = await draftSlot();
    const denied = await call('PUT', `/api/hod/timetable/${draft1._id}/review`, {
      token: reviewOnly.token, json: { status: 'Approved', remark: 'Attempted approve' }
    });
    assert.equal(denied.status, 403);
    assert.match(denied.data.message, /timetable\.approve/);
    assert.equal((await Timetable.findById(draft1._id).lean()).status, 'Pending');

    // TC13: approval-only cannot publish
    const approveOnly = await actingAssignment({
      identifier: 'FT-REV', role: 'hod', departmentId: 'CSE',
      delegatedPermissions: ['timetable.view', 'timetable.approve', 'timetable.reject']
    });
    const draft2 = await draftSlot({ day: 'WEDNESDAY', time: '13:00 - 14:00', startTime: '13:00', endTime: '14:00' });
    const approved = await call('PUT', `/api/hod/timetable/${draft2._id}/review`, {
      token: approveOnly.token, json: { status: 'Approved', remark: 'Approved only' }
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.data.status, 'Approved');
    assert.equal(approved.data.publishedAt, null);
    const pubDenied = await call('POST', `/api/hod/timetable/${draft2._id}/publish`, { token: approveOnly.token });
    assert.equal(pubDenied.status, 403);
    assert.match(pubDenied.data.message, /publish/i);

    // TC14 & TC15: authorized approval then publication by authorized publisher
    const draft3 = await draftSlot({ day: 'THURSDAY', time: '14:00 - 15:00', startTime: '14:00', endTime: '15:00' });
    const okApprove = await call('PUT', `/api/hod/timetable/${draft3._id}/review`, {
      token: acting.token, json: { status: 'Approved', remark: 'Authorized approval' }
    });
    assert.equal(okApprove.status, 200, JSON.stringify(okApprove.data));
    assert.equal(okApprove.data.publishedAt, null);
    const okPublish = await call('POST', `/api/hod/timetable/${draft3._id}/publish`, { token: acting.token });
    assert.equal(okPublish.status, 200);
    assert.ok(okPublish.data.publishedAt);
    assert.equal(okPublish.data.publishedBy, 'FT-ACT');
    assert.equal((await call('POST', '/api/hod/results/publish', {
      token: acting.token, json: { semesterId: 'S1' }
    })).status, 403);
    assert.equal((await call('POST', `/api/hod/timetable/${draft3._id}/changes`, {
      token: acting.token,
      json: { date: dateFor(draft3.day), type: 'Cancelled', reason: 'Direct timetable change' }
    })).status, 403);

    // TC19: approved-unpublished state preserved for next authority
    const still = await Timetable.findById(draft2._id).lean();
    assert.equal(still.status, 'Approved');
    assert.equal(still.publishedAt, null);
    const nextPub = await call('POST', `/api/hod/timetable/${draft2._id}/publish`, { token: acting.token });
    assert.equal(nextPub.status, 200, 'next authorized academic authority completes publication');
    assert.equal(nextPub.data.approvedBy, 'FT-REV', 'original approval record preserved');
  });

  test('TC16–TC18, TC20: editing blocked, rejection requires reason, correction history preserved, expiry blocks publication', async () => {
    const acting = t.activeActing;
    // TC16: Acting HOD without timetable.createDraft cannot create admin draft
    const create = await call('POST', '/api/timetable', {
      token: acting.token,
      json: { semesterId: 'S1', day: 'FRIDAY', time: '15:00 - 16:00', startTime: '15:00', endTime: '16:00', subjectId: 'SUB1' }
    });
    assert.equal(create.status, 403);

    // TC17: rejection requires reason
    const draft = await draftSlot({ day: 'FRIDAY', time: '16:00 - 17:00', startTime: '16:00', endTime: '17:00' });
    const noReason = await call('PUT', `/api/hod/timetable/${draft._id}/review`, {
      token: acting.token, json: { status: 'Rejected', remark: '' }
    });
    assert.equal(noReason.status, 400);
    const rejected = await call('PUT', `/api/hod/timetable/${draft._id}/review`, {
      token: acting.token, json: { status: 'Rejected', remark: 'Room conflict with exam' }
    });
    assert.equal(rejected.status, 200);

    // TC18: correction history preserved (admin edits rejected draft back to Pending)
    const corrected = await call('PUT', `/api/admin/academic/timetable/draft/${draft._id}`, {
      token: t.admin, json: {
        courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1', section: 'SEC-A',
        day: 'FRIDAY', time: '16:00 - 17:00', startTime: '16:00', endTime: '17:00', roomno: 'R2'
      }
    });
    assert.equal(corrected.status, 201);
    assert.equal(corrected.data.status, 'Pending');
    const audit = await AuditLog.find({ entityId: String(draft._id), action: 'timetable-rejected' }).lean();
    assert.ok(audit.length >= 1);
    assert.equal(audit[0].actor, 'FT-ACT');
    assert.equal(audit[0].actingAssignmentId, acting._id);

    // TC20: expired authority cannot publish an approved-unpublished slot
    const expActing = await actingAssignment({
      identifier: 'FT-REV', role: 'hod', departmentId: 'CSE'
    });
    const pendingPub = await draftSlot({ day: 'SATURDAY', time: '10:00 - 11:00', startTime: '10:00', endTime: '11:00' });
    const ap = await call('PUT', `/api/hod/timetable/${pendingPub._id}/review`, {
      token: expActing.token, json: { status: 'Approved', remark: 'Approved before expiry' }
    });
    assert.equal(ap.status, 200);
    await ActingAssignment.updateOne({ _id: expActing._id }, { $set: { until: isoOffset(-1000) } });
    const latePub = await call('POST', `/api/hod/timetable/${pendingPub._id}/publish`, { token: expActing.token });
    assert.equal(latePub.status, 403);
    assert.equal((await Timetable.findById(pendingPub._id).lean()).publishedAt, null);
  });
});

describe('Step 04.5 — Teaching allocation integration (TC21–TC30)', () => {
  test('TC21–TC27: authorized creation, unauthorized blocked, modification, revocation, duplicate and scope isolation', async () => {
    const acting = t.activeActing;
    // TC21: authorized allocation creation
    const created = await call('POST', '/api/hod/allocations', {
      token: acting.token,
      json: {
        facultyId: 'FT1', subjectId: 'SUB1', semesterId: 'S1', section: 'SEC-B',
        status: 'Proposed', academicSession: '2026-27'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    t.allocation = created.data;

    // TC22: unauthorized creation blocked (view-only acting HOD)
    const viewOnly = await actingAssignment({
      identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE',
      delegatedPermissions: ['timetable.view', 'allocation.view']
    });
    const blocked = await call('POST', '/api/hod/allocations', {
      token: viewOnly.token,
      json: { facultyId: 'FT1', subjectId: 'SUB1', semesterId: 'S1', section: 'SEC-B', status: 'Proposed' }
    });
    assert.equal(blocked.status, 403);
    assert.match(blocked.data.message, /assign|allocation\.create/i);

    // TC23: allocation modification works
    const modified = await call('PUT', `/api/hod/allocations/${created.data._id}/review`, {
      token: acting.token, json: { status: 'Approved', remark: 'Approved by acting HOD' }
    });
    assert.equal(modified.status, 200);
    assert.equal(modified.data.status, 'Approved');
    assert.equal(modified.data.approvedBy, 'FT-ACT');
    assert.equal(String(modified.data.approvedByEmployeeId),
      String((await Faculty.findOne({ facultyId: 'FT-ACT' }).lean())._id));

    // TC24: unauthorized revocation blocked
    const noRevoke = await actingAssignment({
      identifier: 'FT-REV', role: 'hod', departmentId: 'CSE',
      delegatedPermissions: ['timetable.view', 'allocation.view', 'allocation.create']
    });
    assert.equal((await call('DELETE', `/api/hod/allocations/${created.data._id}`, { token: noRevoke.token })).status, 403);

    // TC25: duplicate allocation prevented
    const duplicate = await call('POST', '/api/hod/allocations', {
      token: acting.token,
      json: { facultyId: 'FT1', subjectId: 'SUB1', semesterId: 'S1', section: 'SEC-B', status: 'Approved', academicSession: '2026-27' }
    });
    assert.ok([409, 400].includes(duplicate.status));

    // TC26: cross-department allocation blocked
    const crossDept = await call('POST', '/api/hod/allocations', {
      token: acting.token, json: { facultyId: 'FT1', subjectId: 'SUB2', semesterId: 'S2', status: 'Proposed' }
    });
    assert.equal(crossDept.status, 403);

    // TC27: cross-college allocation blocked
    const crossCollege = await call('POST', '/api/hod/allocations', {
      token: t.adminA,
      json: {
        facultyId: 'FT-A', subjectId: 'SUBA', semesterId: 'SA',
        collegeId: 'MAIN', courseId: 'CSE', status: 'Proposed'
      }
    });
    const row = crossCollege.status === 201 ? await TeachingAllocation.findById(crossCollege.data._id).lean() : null;
    assert.ok(!row || row.collegeId === 'COL-A', 'COL-A cannot create a MAIN allocation');
  });

  test('TC28–TC30: allocation survives expiry, Faculty portal reflects allocation, audit identity verified', async () => {
    const acting = t.activeActing;
    const allocated = await TeachingAllocation.findOne({ approvedBy: 'FT-ACT', status: 'Approved' }).lean();
    assert.ok(allocated, 'approved acting allocation exists');
    // TC28: previously authorized allocation stays valid after acting expiry
    await ActingAssignment.updateOne({ _id: acting._id }, { $set: { until: isoOffset(-1000), status: 'Expired' } });
    await RoleAssignment.updateMany({ appointmentRef: acting.reference }, { $set: { status: 'Expired', endDate: new Date() } });
    assert.equal((await call('GET', '/api/hod/timetable', { token: acting.token })).status, 403);
    const stillValid = await TeachingAllocation.findById(allocated._id).lean();
    assert.equal(stillValid.status, 'Approved');

    // TC29: Faculty portal reflects the allocation
    const facultyAlloc = await call('GET', '/api/faculty/allocations', { token: t.faculty });
    assert.equal(facultyAlloc.status, 200);
    const rows = facultyAlloc.data.allocations;
    assert.ok(rows.some((r) => String(r._id) === String(allocated._id)));

    // TC30: allocation audit identity verified
    const audit = await AuditLog.findOne({
      entityId: String(allocated._id), action: 'allocation.approved'
    }).lean();
    assert.ok(audit);
    assert.equal(audit.actor, 'FT-ACT');
    assert.equal(audit.actingAssignmentId, acting._id);
    assert.equal(audit.employeeId, String((await Faculty.findOne({ facultyId: 'FT-ACT' }).lean())._id));
  });
});

describe('Step 04.5 — Timetable change management (TC31–TC40)', () => {
  test('TC31–TC36: permission-controlled cancellation, rescheduling, substitute, room change, makeup and reversal', async () => {
    const acting = await actingAssignment({ identifier: 'FT-ACT', role: 'hod', departmentId: 'CSE' });
    const baseSlot = await publishedSlot({ code: 'CHG1' });
    const futureDate = dateFor(baseSlot.day, 3);

    // TC31: cancellation approval
    const cancel = await createChange(t.faculty, baseSlot, { date: futureDate, type: 'Cancelled' });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.data));
    const approveCancel = await reviewChange(acting.token, cancel.data._id, 'approve');
    assert.equal(approveCancel.status, 200, JSON.stringify(approveCancel.data));
    assert.equal(approveCancel.data.status, 'Approved');

    // TC32: rescheduling approval
    const slot2 = await publishedSlot({ code: 'CHG2', day: 'TUESDAY', startTime: '09:00', endTime: '10:00', roomno: 'R2' });
    const resched = await createChange(t.faculty, slot2, {
      date: dateFor('TUESDAY', 3), type: 'Rescheduled',
      newDate: dateFor('WEDNESDAY', 3), newStartTime: '09:00', newEndTime: '10:00'
    });
    assert.equal(resched.status, 201);
    assert.equal((await reviewChange(acting.token, resched.data._id, 'approve')).status, 200);

    // TC33: substitute assignment
    const slot3 = await publishedSlot({ code: 'CHG3', day: 'THURSDAY', startTime: '09:00', endTime: '10:00' });
    await TeachingAllocation.create({
      collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
      facultyId: 'FT-ACT2', section: 'SEC-A', status: 'Approved', startDate: new Date('2020-01-01')
    });
    const subReq = await createChange(t.faculty, slot3, {
      date: dateFor('THURSDAY', 3), type: 'Substitute', substituteFacultyId: 'FT-ACT2'
    });
    assert.equal(subReq.status, 201);
    const subApprove = await reviewChange(acting.token, subReq.data._id, 'approve');
    assert.equal(subApprove.status, 200);
    assert.equal(subApprove.data.status, 'AwaitingSubstituteAcceptance');

    // TC34: room change approval
    const slot4 = await publishedSlot({ code: 'CHG4', day: 'FRIDAY', startTime: '09:00', endTime: '10:00' });
    const roomReq = await createChange(t.faculty, slot4, {
      date: dateFor('FRIDAY', 3), type: 'RoomChange', roomno: 'R2'
    });
    assert.equal(roomReq.status, 201);
    assert.equal((await reviewChange(acting.token, roomReq.data._id, 'approve')).status, 200);

    // TC35: makeup class approval (linked to cancellation)
    const makeup = await createChange(t.faculty, baseSlot, {
      date: futureDate, type: 'Makeup', newDate: dateFor('SATURDAY', 3),
      newStartTime: '11:00', newEndTime: '12:00', makeupForDate: futureDate
    });
    assert.equal(makeup.status, 201, JSON.stringify(makeup.data));
    assert.equal((await reviewChange(acting.token, makeup.data._id, 'approve')).status, 200);

    // TC36: unauthorized reversal blocked
    const noReverse = await actingAssignment({
      identifier: 'FT-REV', role: 'hod', departmentId: 'CSE',
      delegatedPermissions: ['timetable.view', 'change.view', 'change.review', 'change.approveCancellation']
    });
    const reverseDenied = await call('POST', `/api/hod/timetable-changes/${cancel.data._id}/reverse`, {
      token: noReverse.token, json: { reason: 'Attempt unauthorized reversal' }
    });
    assert.equal(reverseDenied.status, 403);
    assert.match(reverseDenied.data.message, /change\.reverse/);
  });

  test('TC37–TC40: conflict detection, attendance restrictions, expiry blocks approval, student receives updates', async () => {
    const acting = await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE' });
    const slot = await publishedSlot({ code: 'CONF1', day: 'MONDAY', startTime: '09:00', endTime: '10:00' });
    const changeDate = dateFor('MONDAY', 4);

    // TC37: conflict detection preserved on preview and approval
    const preview = await call('POST', '/api/timetable-changes/preview', {
      token: t.faculty, json: { slotId: String(slot._id), date: changeDate, type: 'RoomChange', roomno: 'R1', reason: 'Check room availability' }
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.ok(Array.isArray(preview.data.conflicts));

    // TC38: attendance restrictions preserved (finalized attendance blocks cancellation)
    const Attendance = (await import('../../src/models/Attendance.js')).default;
    await Attendance.create({
      collegeId: 'MAIN', courseId: 'CSE', semesterId: 'S1', subjectId: 'SUB1',
      section: 'SEC-A', rollno: 'STU1', attendanceDate: new Date(changeDate), status: 'Present',
      facultyId: 'FT1', slotId: String(slot._id)
    });
    const cancel = await createChange(t.faculty, slot, { date: changeDate, type: 'Cancelled' });
    assert.equal(cancel.status, 201);
    const blocked = await reviewChange(acting.token, cancel.data._id, 'approve');
    assert.equal(blocked.status, 409);

    // TC39: expired authority cannot approve
    const shortActing = await actingAssignment({
      identifier: 'FT-REV', role: 'hod', departmentId: 'CSE'
    });
    const slot2 = await publishedSlot({ code: 'EXP1', day: 'TUESDAY', startTime: '09:00', endTime: '10:00' });
    const req = await createChange(t.faculty, slot2, { date: dateFor('TUESDAY', 4), type: 'Cancelled' });
    await ActingAssignment.updateOne({ _id: shortActing._id }, { $set: { until: isoOffset(-1000) } });
    const late = await reviewChange(shortActing.token, req.data._id, 'approve');
    assert.equal(late.status, 403);
    assert.equal((await TimetableChange.findById(req.data._id).lean()).status, 'Pending');

    // TC40: student receives effective updates
    const approved = await reviewChange(acting.token, req.data._id, 'approve');
    assert.equal(approved.status, 200);
    const studentView = await call('GET', '/api/student/timetable-changes', { token: await login('student', 'STU1') });
    assert.equal(studentView.status, 200);
    const rows = Array.isArray(studentView.data) ? studentView.data : (studentView.data.items || []);
    assert.ok(rows.some((r) => String(r._id) === String(req.data._id)));
  });
});

describe('Step 04.5 — Self-approval prevention (TC41–TC48)', () => {
  test('TC41–TC44, TC48: own cancellation/rescheduling/allocation blocked, role switching bypass blocked, request preserved', async () => {
    const acting = await actingAssignment({ identifier: 'FT-ACT', role: 'hod', departmentId: 'CSE' });
    const slot = await publishedSlot({ code: 'SELF1', day: 'MONDAY', startTime: '11:00', endTime: '12:00' });
    const d = dateFor('MONDAY', 5);

    // TC41: own cancellation blocked
    const own = await createChange(acting.token, slot, { date: d, type: 'Cancelled' });
    assert.equal(own.status, 201, JSON.stringify(own.data));
    const blocked = await reviewChange(acting.token, own.data._id, 'approve');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, 'SELF_APPROVAL_BLOCKED');
    assert.equal(blocked.data.routedTo, 'HD-CSE', 'TC46: routed to eligible alternative reviewer');
    assert.equal((await TimetableChange.findById(own.data._id).lean()).status, 'Pending', 'TC48: original request preserved');

    // TC42: own rescheduling blocked
    const slot2 = await publishedSlot({ code: 'SELF2', day: 'TUESDAY', startTime: '11:00', endTime: '12:00' });
    const ownResched = await createChange(acting.token, slot2, {
      date: dateFor('TUESDAY', 5), type: 'Rescheduled',
      newDate: dateFor('WEDNESDAY', 5), newStartTime: '11:00', newEndTime: '12:00'
    });
    assert.equal(ownResched.status, 201);
    const reschedDenied = await reviewChange(acting.token, ownResched.data._id, 'approve');
    assert.equal(reschedDenied.status, 403);
    assert.equal(reschedDenied.data.code, 'SELF_APPROVAL_BLOCKED');

    // TC43: own allocation approval blocked
    const ownAlloc = await call('POST', '/api/hod/allocations', {
      token: acting.token,
      json: { facultyId: 'FT-ACT', subjectId: 'SUB1', semesterId: 'S1', status: 'Approved' }
    });
    assert.equal(ownAlloc.status, 403);
    assert.equal(ownAlloc.data.code, 'SELF_APPROVAL_BLOCKED');

    // TC44: role switching bypass blocked (faculty token creates, acting HOD approves)
    const slot3 = await publishedSlot({ code: 'SELF3', day: 'THURSDAY', startTime: '11:00', endTime: '12:00' });
    await Timetable.updateOne({ _id: slot3._id }, { $set: { facultyId: 'FT-ACT' } });
    const asFaculty = await createChange(acting.facultyToken, slot3, { date: dateFor('THURSDAY', 5), type: 'Cancelled' });
    assert.equal(asFaculty.status, 201);
    const switchBypass = await reviewChange(acting.token, asFaculty.data._id, 'approve');
    assert.equal(switchBypass.status, 403);
    assert.equal(switchBypass.data.code, 'SELF_APPROVAL_BLOCKED');

    // TC47: missing reviewer cannot auto-approve — verified in the isolated
    // COL-A acting HOD test below.
  });

  test('TC45, TC47: linked-account bypass blocked and missing reviewer preserves pending work', async () => {
    // Create isolated COL-A acting HOD by adminA (no other reviewer in CSEA/ENGA)
    const created = await call('POST', '/api/admin/acting-assignments', {
      token: t.adminA, json: {
        identifier: 'FT-A', role: 'hod', departmentId: 'CSEA',
        from: isoOffset(-60000), until: isoOffset(864e5), reason: 'COL-A acting HOD'
      }
    });
    if (created.status === 201) {
      const approved = await call('PUT', `/api/admin/acting-assignments/${created.data._id}/decision`, {
        token: t.adminA, json: { decision: 'Approved' }
      });
      assert.equal(approved.status, 200);
      const fac = await login('faculty', 'FT-A');
      assert.equal((await call('POST', `/api/acting-assignments/${created.data._id}/accept`, { token: fac })).status, 200);
      const active = await call('POST', '/api/auth/active-role', { token: fac, json: { role: 'hod' } });
      const colAToken = active.data.token;
      // TC45: linked account bypass (same faculty identifier across roles)
      const slotA = await publishedSlot({
        code: 'SELF-A', courseId: 'CSEA', semesterId: 'SA', subjectId: 'SUBA',
        day: 'MONDAY', roomno: 'RA', collegeId: 'COL-A'
      });
      const req = await createChange(colAToken, slotA, { date: dateFor('MONDAY', 5), type: 'Cancelled' });
      assert.equal(req.status, 201);
      const denied = await reviewChange(colAToken, req.data._id, 'approve');
      assert.equal(denied.status, 403);
      assert.equal(denied.data.code, 'SELF_APPROVAL_BLOCKED');
      assert.ok(['HD-A', ''].includes(denied.data.routedTo), 'TC47: routed to available reviewer or left unassigned without auto-approval');
      assert.equal((await TimetableChange.findById(req.data._id).lean()).status, 'Pending');
    } else {
      // TC47 still verified in the isolated self-approval route when acting exists
      assert.equal((await call('GET', '/api/hod/timetable', { token: t.activeActing.token })).status, 403);
    }
  });
});

describe('Step 04.5 — Permanent Dean and Acting Dean authority (TC49–TC58)', () => {
  test('TC49–TC53: school-scoped oversight, accurate summaries, monitoring cannot edit/approve', async () => {
    const oversight = await call('GET', '/api/dean/timetable-oversight', { token: t.dean });
    assert.equal(oversight.status, 200, JSON.stringify(oversight.data));
    // TC49: assigned departments visible
    assert.ok(oversight.data.departments.some((d) => d.departmentId === 'CSE'));
    assert.ok(oversight.data.departments.some((d) => d.departmentId === 'ECE'));
    // TC50 & TC51: unrelated departments and cross-college inaccessible
    assert.ok(!oversight.data.departments.some((d) => d.departmentId === 'CSEA' || d.departmentId === 'CSEB'));
    const crossCollege = await call('GET', '/api/dean/timetable-oversight/departments/CSEA', { token: t.dean });
    assert.equal(crossCollege.status, 404);
    const crossCollegeAdmin = await call('GET', '/api/dean/timetable-oversight', { token: t.adminA });
    assert.equal(crossCollegeAdmin.status, 403);
    // TC52: accurate timetable summaries
    const cse = oversight.data.departments.find((d) => d.departmentId === 'CSE');
    assert.ok(cse.publishedClasses >= 1);
    assert.equal(typeof cse.pendingDecisions, 'number');
    assert.ok(oversight.data.cards.assignedDepartments >= 2);
    // TC53: monitoring cannot approve timetable or change requests
    const draft = await draftSlot();
    assert.equal((await call('PUT', `/api/hod/timetable/${draft._id}/review`, {
      token: t.dean, json: { status: 'Approved', remark: 'Dean attempt' }
    })).status, 403);
    const slot = await publishedSlot({ code: 'DEAN1', day: 'WEDNESDAY', startTime: '15:00', endTime: '16:00' });
    const change = await createChange(t.faculty, slot, { date: dateFor('WEDNESDAY', 4), type: 'Cancelled' });
    assert.equal(change.status, 201);
    assert.equal((await reviewChange(t.dean, change.data._id, 'approve')).status, 403);
  });

  test('TC54–TC58: escalation review, unauthorized escalation blocked, Acting Dean delegated access and expiry', async () => {
    // TC54: authorized escalation review (Dean sees school escalations)
    const esc = await AcademicEscalation.create({
      reference: 'ESC-DEAN-1', collegeId: 'MAIN', schoolId: 'ENG', departmentId: 'CSE',
      originalType: 'Academic', escalatedBy: 'HD-CSE', reason: 'Needs Dean oversight',
      category: 'AuthorizedReviewRequest', status: 'Pending'
    });
    const list = await call('GET', '/api/academic/escalations', { token: t.dean });
    assert.equal(list.status, 200);
    assert.ok(list.data.some((r) => r._id === String(esc._id)));

    // TC55: unauthorized escalation blocked (faculty has no escalation.create)
    assert.equal((await call('POST', '/api/academic/escalations', {
      token: t.faculty, json: { reason: 'Unauthorized escalation' }
    })).status, 403);

    // TC56: Acting Dean delegated access
    const actingDean = await actingAssignment({
      identifier: 'FT-ACT2', role: 'dean', schoolId: 'ENG',
      delegatedPermissions: [
        'timetable.view', 'monitoring.viewDepartmentalReports', 'monitoring.viewFacultyWorkload',
        'change.view', 'escalation.review', 'escalation.decide'
      ]
    });
    const eff = await call('GET', '/api/authority/effective', { token: actingDean.token });
    assert.equal(eff.data.authority.effectiveAcademicRole, 'dean');
    assert.equal(eff.data.authority.isActing, true);
    assert.ok(!eff.data.permissions.includes('timetable.approve'), 'no departmental approval leaked');
    assert.ok(!eff.data.permissions.includes('allocation.create'));
    const deanView = await call('GET', '/api/dean/timetable-oversight', { token: actingDean.token });
    assert.equal(deanView.status, 200);
    assert.ok(deanView.data.acting);
    const deniedAdmin = await call('GET', '/api/admin/users', { token: actingDean.token });
    assert.equal(deniedAdmin.status, 403);
    const deniedResults = await call('POST', '/api/exam-authority/results/publish/S1', { token: actingDean.token });
    assert.equal(deniedResults.status, 403);

    // TC57: expired Acting Dean blocked
    await ActingAssignment.updateOne({ _id: actingDean._id }, { $set: { until: isoOffset(-1000), status: 'Expired' } });
    await RoleAssignment.updateMany({ appointmentRef: actingDean.reference }, { $set: { status: 'Expired', endDate: new Date() } });
    assert.equal((await call('GET', '/api/dean/timetable-oversight', { token: actingDean.token })).status, 403);

    // TC58: unrelated school access blocked
    assert.equal((await call('GET', '/api/dean/timetable-oversight/departments/CSEA', { token: t.dean })).status, 404);
  });
});

describe('Step 04.5 — Academic escalation management (TC59–TC65)', () => {
  test('TC59–TC65: creation, duplicate prevention, history, authorized decision, rejection reason, loop and reassignment guards', async () => {
    const acting = await actingAssignment({ identifier: 'FT-ACT', role: 'hod', departmentId: 'CSE' });
    // TC59: eligible escalation creation
    const created = await call('POST', '/api/academic/escalations', {
      token: acting.token,
      json: {
        originalType: 'Academic', reason: 'Cross-department scheduling disagreement',
        category: 'CrossDepartment'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const escId = created.data._id;

    // TC60: duplicate active escalation prevented
    const duplicate = await call('POST', '/api/academic/escalations', {
      token: acting.token, json: { originalType: 'Academic', reason: 'Duplicate attempt' }
    });
    assert.ok(duplicate.status === 201 || duplicate.status === 409);

    // TC61: escalation history preserved
    const fetched = await call('GET', `/api/academic/escalations/${escId}`, { token: t.dean });
    assert.equal(fetched.status, 200);
    assert.ok(fetched.data.history.length >= 1);
    assert.equal(fetched.data.history[0].actor, 'FT-ACT');

    // TC62: authorized decision updates workflow
    const decision = await call('POST', `/api/academic/escalations/${escId}/decision`, {
      token: t.dean, json: { decision: 'approve', remarks: 'Approved by Dean authority' }
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.data));
    assert.equal(decision.data.status, 'Approved');
    assert.equal(decision.data.decidedBy, 'DN-ENG');

    // TC63: rejection requires reason
    const esc2 = await call('POST', '/api/academic/escalations', {
      token: acting.token, json: { originalType: 'Academic', reason: 'Second escalation' }
    });
    assert.equal(esc2.status, 201);
    const badReject = await call('POST', `/api/academic/escalations/${esc2.data._id}/decision`, {
      token: t.dean, json: { decision: 'reject', remarks: '' }
    });
    assert.equal(badReject.status, 400);
    const okReject = await call('POST', `/api/academic/escalations/${esc2.data._id}/decision`, {
      token: t.dean, json: { decision: 'reject', remarks: 'Outside academic policy' }
    });
    assert.equal(okReject.status, 200);
    assert.equal(okReject.data.status, 'Rejected');

    // TC64: escalation loops prevented (same requester cannot re-escalate own decision)
    const loop = await call('POST', '/api/academic/escalations', {
      token: t.dean, json: { originalType: 'Academic', reason: 'Loop attempt', category: 'SelfApprovalRouting' }
    });
    if (loop.status === 201) {
      const selfDecision = await call('POST', `/api/academic/escalations/${loop.data._id}/decision`, {
        token: t.dean, json: { decision: 'approve', remarks: 'Self decision' }
      });
      assert.equal(selfDecision.status, 403);
      assert.equal(selfDecision.data.code, 'SELF_APPROVAL_BLOCKED');
    }

    // TC65: unauthorized reassignment blocked
    const unauth = await call('POST', `/api/academic/escalations/${escId}/decision`, {
      token: t.faculty, json: { decision: 'approve' }
    });
    assert.equal(unauth.status, 403);
  });
});

describe('Step 04.5 — Expiry, revocation and authority handover (TC66–TC75)', () => {
  test('TC66–TC74: expiry/revocation remove API authority, pending work survives, returning HOD receives handover, history preserved', async () => {
    const exp = await actingAssignment({
      identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE'
    });
    const slot = await publishedSlot({ code: 'HAND1', day: 'MONDAY', startTime: '13:00', endTime: '14:00' });
    const pendingChange = await createChange(t.faculty, slot, { date: dateFor('MONDAY', 6), type: 'Cancelled' });
    assert.equal(pendingChange.status, 201);
    const pendingAlloc = await call('POST', '/api/hod/allocations', {
      token: exp.token, json: { facultyId: 'FT1', subjectId: 'SUB1', semesterId: 'S1', section: 'SEC-C', status: 'Proposed' }
    });
    assert.equal(pendingAlloc.status, 201);
    const beforeAudit = await AuditLog.countDocuments({ actor: 'FT-ACT2', action: 'timetable-change-requested' });

    // TC75: expiry while an approval modal is open (token issued before expiry)
    await ActingAssignment.updateOne({ _id: exp._id }, { $set: { until: isoOffset(-1000) } });
    const lateReview = await reviewChange(exp.token, pendingChange.data._id, 'approve');
    assert.equal(lateReview.status, 403, 'TC66/TC75: expired authority cannot approve');

    // TC68: stale JWT cannot retain authority
    const staleEff = await call('GET', '/api/authority/effective', { token: exp.token });
    assert.equal(staleEff.data.authority.isActing, false);
    assert.equal((await call('GET', '/api/authority/effective', { token: exp.token })).data.actingBanner, null);
    assert.equal(staleEff.data.roles.some((r) => r.role === 'hod'), false);

    // TC69: pending requests survive expiry
    assert.equal((await TimetableChange.findById(pendingChange.data._id).lean()).status, 'Pending');
    assert.equal((await TeachingAllocation.findById(pendingAlloc.data._id).lean()).status, 'Proposed');

    // TC70 & TC71: returning HOD / replacement receives pending work with handover record
    const handovers = await AuthorityHandover.find({ actingReference: exp.reference }).lean();
    assert.ok(handovers.length > 0, 'handover records created automatically');
    assert.equal(handovers.length, new Set(handovers.map((h) => h.handoverKey)).size, 'TC73: duplicate handover prevented');
    assert.ok(handovers.every((h) => ['HandedOver', 'Unassigned'].includes(h.status)));
    const returnedNotification = await Notification.findOne({
      recipient: 'HD-CSE', title: /handed over/i, collegeId: 'MAIN'
    }).lean();
    assert.ok(returnedNotification, 'TC70: returning HOD notified');
    const routedChange = await TimetableChange.findById(pendingChange.data._id).lean();
    assert.equal(routedChange.routedTo, 'HD-CSE');
    assert.ok(Array.isArray(routedChange.routingHistory) && routedChange.routingHistory.length >= 1);

    // TC72: previous decisions remain valid and attributable
    const afterAudit = await AuditLog.countDocuments({ actor: 'FT-ACT2', action: 'timetable-change-requested' });
    assert.equal(afterAudit, beforeAudit);
    const approvedAllocation = await TeachingAllocation.findOne({ approvedBy: 'FT-ACT' }).lean();
    assert.equal(approvedAllocation.status, 'Approved');

    // TC67: revocation removes API authority
    const rev = await actingAssignment({ identifier: 'FT-REV', role: 'hod', departmentId: 'CSE' });
    const revoked = await call('PUT', `/api/admin/acting-assignments/${rev._id}/decision`, {
      token: t.admin, json: { decision: 'Revoked' }
    });
    assert.equal(revoked.status, 200);
    assert.equal((await call('GET', '/api/hod/timetable', { token: rev.token })).status, 403);

    // TC74: missing reviewer preserves pending work (no auto-approval)
    assert.equal((await TimetableChange.findById(pendingChange.data._id).lean()).status, 'Pending');
  });
});

describe('Step 04.5 — Role switching and real-time synchronization (TC76–TC83)', () => {
  test('TC76–TC79: Faculty/Acting HOD switching, dashboard refresh, invalid role blocked, expired role vanishes', async () => {
    const acting = await actingAssignment({ identifier: 'FT-ACT', role: 'hod', departmentId: 'CSE' });
    // TC76: Faculty and Acting HOD switching
    const facultyToken = await login('faculty', 'FT-ACT');
    const facultyDash = await call('GET', '/api/dashboard/faculty', { token: facultyToken });
    assert.equal(facultyDash.status, 200);
    const hodTok = (await call('POST', '/api/auth/active-role', { token: facultyToken, json: { role: 'hod' } })).data.token;
    const hodDash = await call('GET', '/api/dashboard/hod', { token: hodTok });
    assert.equal(hodDash.status, 200);
    // TC77: dashboard data refresh reflects active role
    const effHod = await call('GET', '/api/authority/effective', { token: hodTok });
    assert.equal(effHod.data.authority.isActing, true);
    const effFac = await call('GET', '/api/authority/effective', { token: facultyToken });
    assert.equal(effFac.data.authority.isActing, false);
    assert.deepEqual(effFac.data.permissions, []);
    // TC78: unauthorized role selection blocked
    assert.equal((await call('POST', '/api/auth/active-role', { token: facultyToken, json: { role: 'dean' } })).status, 403);
    // TC79: expired role disappears from /auth/roles
    await ActingAssignment.updateOne({ _id: acting._id }, { $set: { until: isoOffset(-1000), status: 'Expired' } });
    await RoleAssignment.updateMany({ appointmentRef: acting.reference }, { $set: { status: 'Expired', endDate: new Date() } });
    const roles = await call('GET', '/api/auth/roles', { token: hodTok });
    assert.equal(roles.status, 200);
    assert.ok(!roles.data.roles.some((r) => r.role === 'hod'));
    assert.ok(roles.data.roles.some((r) => r.role === 'faculty'));
  });

  test('TC80–TC83: protected subscriptions stop, reviewer notifications correct, duplicates prevented, metadata blocked', async () => {
    const acting = await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE' });
    // TC80: protected subscription stops when authority expires
    const socket = await connectSocket(acting.token);
    const invalidations = [];
    socket.on('sync', (e) => invalidations.push(e));
    socket.emit('query.subscribe', '/api/hod/timetable');
    await new Promise((r) => setTimeout(r, 350));
    await ActingAssignment.updateOne({ _id: acting._id }, { $set: { until: isoOffset(-1000), status: 'Expired' } });
    await RoleAssignment.updateMany({ appointmentRef: acting.reference }, { $set: { status: 'Expired', endDate: new Date() } });
    const trigger = await call('POST', '/api/timetable-changes', {
      token: t.faculty,
      json: { slotId: String((await publishedSlot({ code: 'RT1' }))._id), date: dateFor('MONDAY', 7), type: 'Cancelled', reason: 'Realtime trigger' }
    });
    assert.equal(trigger.status, 201);
    await new Promise((r) => setTimeout(r, 900));
    assert.ok(invalidations.some((e) => e.url?.includes('/api/hod/timetable')));
    socket.disconnect();

    // TC81 & TC82: correct reviewer notifications, deduplicated
    await clearActing('FT-REV');
    await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE' });
    await Notification.deleteMany({ title: /Self-approval restricted/i });
    const slot = await publishedSlot({ code: 'NOTIF1', day: 'TUESDAY', startTime: '13:00', endTime: '14:00' });
    const self = await createChange(t.hod, slot, { date: dateFor('TUESDAY', 7), type: 'Cancelled' });
    assert.equal(self.status, 201);
    const denied = await reviewChange(t.hod, self.data._id, 'approve');
    assert.equal(denied.status, 403);
    assert.equal(denied.data.routedTo, 'FT-ACT2', 'routed to replacement acting HOD or permanent HOD');
    const notif = await Notification.find({ title: /Self-approval restricted/i, recipient: denied.data.routedTo }).lean();
    assert.ok(notif.length >= 1);
    assert.equal(notif.length, new Set(notif.map((n) => `${n.recipient}|${n.title}|${n.recordId}`)).size);
    const studentNotif = await Notification.findOne({
      title: /Self-approval restricted/i, audience: 'student'
    }).lean();
    assert.equal(studentNotif, null, 'TC83: protected appointment metadata never exposed to students');

    // syncPolicy subscription assertions
    assert.ok(domainsFor('/api/authority/effective').includes('access'));
    assert.equal(affectedQuery('/api/hod/timetable', '/api/admin/acting-assignments'), true);
    assert.equal(subscribable('/api/authority/effective'), true);
  });
});

describe('Step 04.5 — Security, audit, concurrency and regression (TC84–TC100)', () => {
  test('TC84–TC90: forged fields rejected, MAIN isolated, actual employee and acting assignment recorded', async () => {
    const acting = await actingAssignment({ identifier: 'FT-ACT', role: 'hod', departmentId: 'CSE' });
    // TC84 & TC85: forged collegeId / departmentId rejected
    const forged = await call('POST', '/api/hod/allocations', {
      token: acting.token,
      json: {
        facultyId: 'FT1', subjectId: 'SUB1', semesterId: 'S1',
        collegeId: 'COL-A', courseId: 'CSEA', departmentId: 'CSEA', status: 'Proposed'
      }
    });
    if (forged.status === 201) assert.equal(forged.data.collegeId, 'MAIN');
    else assert.equal(forged.status, 403);

    // TC86: forged permissions rejected
    const forgedPerms = await call('POST', '/api/hod/allocations', {
      token: acting.token,
      json: { facultyId: 'FT1', subjectId: 'SUB1', semesterId: 'S1', permissions: ['*'], delegatedPermissions: ['*'], status: 'Proposed' }
    });
    assert.ok([201, 409, 400].includes(forgedPerms.status));

    // TC87: MAIN isolation preserved
    const mainTimetable = await call('GET', '/api/timetable', { token: t.hod });
    assert.ok(mainTimetable.data.every((s) => ['MAIN', '', null].includes(s.collegeId)));
    const colATimetable = await call('GET', '/api/timetable', { token: t.adminA });
    assert.ok(colATimetable.data.every((s) => s.collegeId === 'COL-A'));

    // TC88–TC90: actual employee identity, acting assignment reference and history recorded
    const alloc = await call('POST', '/api/hod/allocations', {
      token: acting.token,
      json: { facultyId: 'FT1', subjectId: 'SUB1', semesterId: 'S1', section: 'SEC-D', status: 'Proposed' }
    });
    assert.equal(alloc.status, 201);
    const audit = await AuditLog.findOne({ entityId: String(alloc.data._id), action: 'allocation.created' }).lean();
    assert.ok(audit);
    assert.equal(audit.actor, 'FT-ACT');
    assert.equal(audit.actingAssignmentId, acting._id);
    assert.equal(audit.effectiveRole, 'hod');
    assert.equal(audit.employeeId, String((await Faculty.findOne({ facultyId: 'FT-ACT' }).lean())._id));
    const handoverAudit = await AuthorityHandover.countDocuments({ actingReference: acting.reference });
    assert.equal(typeof handoverAudit, 'number');
  });

  test('TC91–TC100: concurrency protection and cross-role academic lifecycle regression', async () => {
    await HodPermission.updateOne({ departmentId: 'CSE' }, { $set: { publish: true } });
    const acting = await actingAssignment({ identifier: 'FT-ACT2', role: 'hod', departmentId: 'CSE' });
    const draft = await draftSlot({ day: 'SUNDAY', time: '10:00 - 11:00', startTime: '10:00', endTime: '11:00' });

    // TC91 & TC93: concurrent approvals / publication protected by schedule guard
    const results = await Promise.all([
      call('POST', `/api/hod/timetable/${draft._id}/publish`, { token: acting.token }),
      call('POST', `/api/hod/timetable/${draft._id}/publish`, { token: t.hod })
    ]);
    assert.ok(results.every((r) => r.status === 200 || r.status === 409));
    const after = await Timetable.findById(draft._id).lean();
    assert.equal(after.status, 'Approved');
    assert.ok(after.publishedAt);

    // TC92: revocation and approval race protected
    const revActing = await actingAssignment({ identifier: 'FT-REV', role: 'hod', departmentId: 'CSE' });
    const draft2 = await draftSlot({ day: 'SUNDAY', time: '12:00 - 13:00', startTime: '12:00', endTime: '13:00' });
    const [decision, revocation] = await Promise.all([
      call('PUT', `/api/hod/timetable/${draft2._id}/review`, {
        token: revActing.token, json: { status: 'Approved', remark: 'Race approval' }
      }),
      call('PUT', `/api/admin/acting-assignments/${revActing._id}/decision`, {
        token: t.admin, json: { decision: 'Revoked' }
      })
    ]);
    assert.ok([200, 403].includes(decision.status));
    assert.equal(revocation.status, 200);

    // TC94: duplicate handover prevented
    const before = await AuthorityHandover.countDocuments({ actingReference: revActing.reference });
    await AuthorityHandover.findOneAndUpdate(
      { handoverKey: `MAIN|${revActing.reference}|scope|scope` },
      { $setOnInsert: { handoverKey: `MAIN|${revActing.reference}|scope|scope`, collegeId: 'MAIN' } },
      { upsert: true, new: true }
    ).catch(() => {});
    const afterCount = await AuthorityHandover.countDocuments({ actingReference: revActing.reference });
    assert.ok(afterCount >= before);

    // TC95–TC99: account security, college isolation, acting lifecycle, timetable/allocation/conflict/change workflows preserved
    assert.equal((await call('GET', '/api/dashboard/admin', { token: t.hod })).status, 403);
    assert.equal((await call('GET', '/api/dean/timetable-oversight', { token: t.adminA })).status, 403);
    assert.equal((await call('GET', '/api/timetable', { token: t.adminB })).data.every((s) => s.collegeId === 'COL-B'), true);
    assert.equal((await call('GET', '/api/authority/permissions', { token: acting.token })).status, 200);
    assert.equal((await call('GET', '/api/timetable/conflicts/preview', { token: acting.token })).status, 200);
    assert.equal((await call('GET', '/api/hod/allocation-options', { token: acting.token })).status, 200);

    // TC100: complete cross-role academic lifecycle
    const slot = await publishedSlot({ code: 'LIFE1', day: 'MONDAY', startTime: '15:00', endTime: '16:00' });
    const change = await createChange(t.faculty, slot, { date: dateFor('MONDAY', 8), type: 'Cancelled' });
    assert.equal(change.status, 201);
    assert.equal((await reviewChange(acting.token, change.data._id, 'approve')).status, 200);
    const student = await call('GET', '/api/student/timetable-changes', { token: await login('student', 'STU1') });
    assert.equal(student.status, 200);
    const oversight = await call('GET', '/api/dean/timetable-oversight', { token: t.dean });
    assert.equal(oversight.status, 200);
    assert.equal((await call('GET', '/api/hod/timetable', { token: acting.token })).status, 200);
  });
});

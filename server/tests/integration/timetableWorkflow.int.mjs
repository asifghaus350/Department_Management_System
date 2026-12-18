// Phase 1 - Step 04.1 regression coverage (TC01-TC30):
// College-isolated timetable drafts, HOD review/approval/publication,
// rejection/correction, acting HOD/permissions, audit records, visibility,
// legacy ownership and protection of published schedules.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { signToken } = await import('../../src/middleware/auth.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Hod } = await import('../../src/models/Hod.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: ElectiveRegistration } = await import('../../src/models/ElectiveRegistration.js');
const { default: Timetable } = await import('../../src/models/Timetable.js');
const { default: TimetableChange } = await import('../../src/models/TimetableChange.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: ActingAssignment } = await import('../../src/models/ActingAssignment.js');
const { default: RoleAssignment } = await import('../../src/models/RoleAssignment.js');
const { default: HodPermission } = await import('../../src/models/HodPermission.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_timetable_workflow_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};

const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(base + url, { method, headers, body });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, text };
}

async function login(usertype, username) {
  const response = await call('POST', '/api/auth/login', {
    json: { usertype, username, password: 'pass1234' }
  });
  assert.equal(response.status, 200, `login ${usertype}/${username}: ${JSON.stringify(response.data)}`);
  return response.data.token;
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

function nextDateForDay(dayName, offsetWeeks = 0) {
  const target = DAYS.indexOf(dayName);
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  const delta = (target - date.getDay() + 7) % 7;
  date.setDate(date.getDate() + delta + offsetWeeks * 7);
  return ymd(date);
}

function addDaysYmd(value, days) {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d, 12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return ymd(date);
}

const slotPayload = (overrides = {}) => ({
  semesterId: 'CSE-S3',
  courseId: 'CSE',
  subjectId: 'DBMS-V1',
  day: 'MONDAY',
  time: '09:00 AM - 10:00 AM',
  startTime: '09:00 AM',
  endTime: '10:00 AM',
  roomno: '101',
  section: 'A',
  classType: 'Lecture',
  ...overrides
});

const draftSlot = (token, payload) =>
  call('POST', '/api/admin/academic/timetable/draft', { token, json: payload });
const reviewSlot = (token, id, status, remark = '') =>
  call('PUT', `/api/hod/timetable/${id}/review`, { token, json: { status, remark } });
const publishSlot = (token, id) =>
  call('POST', `/api/hod/timetable/${id}/publish`, { token });
const idsOf = (rows) => rows.map((row) => String(row._id));
const containsId = (rows, id) => rows.some((row) => String(row._id || row.slotId) === String(id));
const liveStudentSees = async (token, id) => {
  const generic = await call('GET', '/api/timetable', { token });
  const timetable = await call('GET', '/api/student/timetable', { token });
  assert.equal(generic.status, 200, JSON.stringify(generic.data));
  assert.equal(timetable.status, 200, JSON.stringify(timetable.data));
  const genericVisible = containsId(generic.data, id);
  const dedicatedVisible = containsId(timetable.data.weekly || [], id)
    || containsId(timetable.data.sessions || [], id);
  assert.equal(genericVisible, dedicatedVisible, 'generic and dedicated Student timetable views must agree');
  return genericVisible;
};
const liveFacultySees = async (token, id) => {
  const generic = await call('GET', '/api/timetable', { token });
  const dedicated = await call('GET', '/api/timetable/faculty', { token });
  assert.equal(generic.status, 200, JSON.stringify(generic.data));
  assert.equal(dedicated.status, 200, JSON.stringify(dedicated.data));
  const genericVisible = containsId(generic.data, id);
  const dedicatedVisible = containsId(dedicated.data, id);
  assert.equal(genericVisible, dedicatedVisible, 'generic and dedicated Faculty timetable views must agree');
  return genericVisible;
};

async function activeActingHodToken(facultyId, untilOffsetDays = 7) {
  const created = await call('POST', '/api/admin/acting-assignments', {
    token: tokens.admin,
    json: {
      identifier: facultyId,
      name: `Acting ${facultyId}`,
      role: 'hod',
      departmentId: 'CSE',
      from: new Date().toISOString(),
      until: new Date(Date.now() + untilOffsetDays * 864e5).toISOString(),
      reason: 'Timetable workflow coverage'
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const assignmentId = String(created.data._id);
  const reference = created.data.reference;
  const approved = await call('PUT', `/api/admin/acting-assignments/${assignmentId}/decision`, {
    token: tokens.admin,
    json: { decision: 'Approved' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const facultyToken = await login('faculty', facultyId);
  const accepted = await call('POST', `/api/acting-assignments/${assignmentId}/accept`, { token: facultyToken });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const relogin = await login('faculty', facultyId);
  const active = await call('POST', '/api/auth/active-role', {
    token: relogin,
    json: { role: 'hod' }
  });
  assert.equal(active.status, 200, JSON.stringify(active.data));
  return { assignmentId, reference, token: active.data.token, facultyToken };
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  const earlier = new Date(Date.now() - 30 * 864e5);

  await Admin.create([
    { username: 'ADM-MAIN', name: 'Main Admin', password, collegeId: 'MAIN' },
    { username: 'ADM-A', name: 'College A Admin', password, collegeId: 'COL-A' },
    { username: 'ADM-B', name: 'College B Admin', password, collegeId: 'COL-B' }
  ]);

  await Hod.create([
    { hodId: 'HD-CSE', name: 'CSE HOD', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-ECE', name: 'ECE HOD', password, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-REST', name: 'Restricted HOD', password, departmentId: 'RESTD', schoolId: 'ENG', collegeId: 'MAIN' },
    { hodId: 'HD-A', name: 'College A HOD', password, departmentId: 'CSEA', schoolId: 'ENG', collegeId: 'COL-A' },
    { hodId: 'HD-B', name: 'College B HOD', password, departmentId: 'CSEB', schoolId: 'ENG', collegeId: 'COL-B' }
  ]);

  await Faculty.create([
    { facultyId: 'FT1', name: 'Faculty One', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FT-ACT', name: 'Acting Faculty One', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FT-ACT2', name: 'Acting Faculty Two', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FT-EXPA', name: 'Expiring Acting Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FT-EXP', name: 'Expired Before Accept Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FT-REV', name: 'Revoked Acting Faculty', password, departmentId: 'CSE', collegeId: 'MAIN' },
    { facultyId: 'FT-A', name: 'Faculty A', password, departmentId: 'CSEA', collegeId: 'COL-A' },
    { facultyId: 'FT-B', name: 'Faculty B', password, departmentId: 'CSEB', collegeId: 'COL-B' }
  ]);

  await Student.create([
    {
      rollno: 'ST-A1', name: 'Student A1', password, collegeId: 'MAIN', courseId: 'CSE', semesterId: 'CSE-S3',
      section: 'A', labGroup: 'A1', batchId: 'BATCH-1', programmeApprovalId: 'PROG-1'
    },
    {
      rollno: 'ST-A2', name: 'Student A2', password, collegeId: 'MAIN', courseId: 'CSE', semesterId: 'CSE-S3',
      section: 'A', labGroup: 'A2', batchId: 'BATCH-1', programmeApprovalId: 'PROG-1'
    },
    {
      rollno: 'ST-B1', name: 'Student B1', password, collegeId: 'MAIN', courseId: 'CSE', semesterId: 'CSE-S3',
      section: 'B', labGroup: 'B1', batchId: 'BATCH-1', programmeApprovalId: 'PROG-1'
    },
    {
      rollno: 'STA1', name: 'College A Student', password, collegeId: 'COL-A', courseId: 'CSEA', semesterId: 'CSEA-S3',
      section: 'A', labGroup: 'A1', batchId: 'BATCH-A', programmeApprovalId: 'PROG-A'
    },
    {
      rollno: 'STB1', name: 'College B Student', password, collegeId: 'COL-B', courseId: 'CSEB', semesterId: 'CSEB-S3',
      section: 'A', labGroup: 'A1', batchId: 'BATCH-B', programmeApprovalId: 'PROG-B'
    }
  ]);

  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'Electronics', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'RESTD', name: 'Restricted Department', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEA', name: 'College A Computer Science', schoolId: 'ENG', collegeId: 'COL-A' },
    { courseId: 'CSEB', name: 'College B Computer Science', schoolId: 'ENG', collegeId: 'COL-B' }
  ]);

  await Semester.create([
    { semesterId: 'CSE-S3', name: 'CSE Semester 3', courseId: 'CSE' },
    { semesterId: 'ECE-S3', name: 'ECE Semester 3', courseId: 'ECE' },
    { semesterId: 'RESTD-S3', name: 'Restricted Semester 3', courseId: 'RESTD' },
    { semesterId: 'CSEA-S3', name: 'College A Semester 3', courseId: 'CSEA' },
    { semesterId: 'CSEB-S3', name: 'College B Semester 3', courseId: 'CSEB' }
  ]);

  await Subject.create([
    { subjectId: 'DBMS-V1', name: 'Database Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'LAB-V1', name: 'Database Lab', semesterId: 'CSE-S3', type: 'Lab', credits: 2 },
    { subjectId: 'OS-V1', name: 'Operating Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'ELEC-V1', name: 'Elective One', semesterId: 'CSE-S3', type: 'Elective', electiveGroup: 'G1', credits: 3 },
    { subjectId: 'ELEC-V2', name: 'Elective Two', semesterId: 'CSE-S3', type: 'Elective', electiveGroup: 'G1', credits: 3 },
    { subjectId: 'ECE-V1', name: 'ECE Subject', semesterId: 'ECE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'REST-V1', name: 'Restricted Subject', semesterId: 'RESTD-S3', type: 'Theory', credits: 4 },
    { subjectId: 'DBA-V1', name: 'College A Databases', semesterId: 'CSEA-S3', type: 'Theory', credits: 4 },
    { subjectId: 'DBB-V1', name: 'College B Databases', semesterId: 'CSEB-S3', type: 'Theory', credits: 4 }
  ]);

  await TeachingAllocation.create([
    {
      facultyId: 'FT1', facultyName: 'Faculty One', courseId: 'CSE', collegeId: 'MAIN', semesterId: 'CSE-S3',
      subjectId: 'DBMS-V1', subjectName: 'Database Systems', section: 'A', status: 'Approved',
      approvedBy: 'HD-CSE', approvalDate: earlier
    },
    {
      facultyId: 'FT1', facultyName: 'Faculty One', courseId: 'CSE', collegeId: 'MAIN', semesterId: 'CSE-S3',
      subjectId: 'LAB-V1', subjectName: 'Database Lab', section: 'A', labGroup: 'A2', teachingComponent: 'Lab',
      status: 'Approved', approvedBy: 'HD-CSE'
    },
    {
      facultyId: 'FT1', facultyName: 'Faculty One', courseId: 'CSE', collegeId: 'MAIN', semesterId: 'CSE-S3',
      subjectId: 'OS-V1', subjectName: 'Operating Systems', section: 'A', status: 'Pending',
      approvedBy: ''
    },
    {
      facultyId: 'FT-A', facultyName: 'Faculty A', courseId: 'CSEA', collegeId: 'COL-A', semesterId: 'CSEA-S3',
      subjectId: 'DBA-V1', subjectName: 'College A Databases', section: 'A', status: 'Approved',
      approvedBy: 'HD-A', startDate: earlier
    },
    {
      facultyId: 'FT-B', facultyName: 'Faculty B', courseId: 'CSEB', collegeId: 'COL-B', semesterId: 'CSEB-S3',
      subjectId: 'DBB-V1', subjectName: 'College B Databases', section: 'A', status: 'Approved',
      approvedBy: 'HD-B', startDate: earlier
    }
  ]);

  await ElectiveRegistration.create([
    {
      rollno: 'ST-A1', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'ELEC-V1',
      electiveGroup: 'G1', status: 'Approved'
    },
    {
      rollno: 'ST-A2', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'ELEC-V1',
      electiveGroup: 'G1', status: 'Pending'
    },
    {
      rollno: 'ST-A2', courseId: 'CSE', semesterId: 'CSE-S3', subjectId: 'ELEC-V2',
      electiveGroup: 'G1', status: 'Approved'
    }
  ]);

  await HodPermission.create([
    { departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'ECE', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'RESTD', view: true, assign: false, approve: false, publish: false, export: false },
    { departmentId: 'CSEA', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'CSEB', view: true, assign: true, approve: true, publish: true, export: true }
  ]);

  // Legacy records: a missing collegeId belongs to MAIN only. The second record
  // has an empty collegeId and COL-A-shaped fields, yet still belongs to MAIN.
  const now = new Date();
  const legacyMainId = new mongoose.Types.ObjectId();
  const legacyAId = new mongoose.Types.ObjectId();
  await Timetable.collection.insertOne({
    _id: legacyMainId,
    semesterId: 'CSE-S3', courseId: 'CSE', subjectId: 'DBMS-V1',
    day: 'SUNDAY', time: '06:00 AM - 07:00 AM', startTime: '06:00 AM', endTime: '07:00 AM',
    roomno: 'LEG-1', section: 'A', classType: 'Lecture',
    status: 'Approved', remark: '', approvedBy: 'LEGACY-HOD', approvedAt: now,
    publishedBy: 'LEGACY-HOD', publishedAt: now, createdBy: 'legacy'
  });
  await Timetable.collection.insertOne({
    _id: legacyAId,
    collegeId: '',
    semesterId: 'CSEA-S3', courseId: 'CSEA', subjectId: 'DBA-V1',
    day: 'SUNDAY', time: '07:00 AM - 08:00 AM', startTime: '07:00 AM', endTime: '08:00 AM',
    roomno: 'LEG-2', section: 'A', classType: 'Lecture',
    status: 'Approved', remark: '', approvedBy: 'LEGACY-HOD', approvedAt: now,
    publishedBy: 'LEGACY-HOD', publishedAt: now, createdBy: 'legacy'
  });
  ids.legacyMain = legacyMainId.toString();
  ids.legacyA = legacyAId.toString();

  const legacyChangeId = new mongoose.Types.ObjectId();
  await TimetableChange.collection.insertOne({
    _id: legacyChangeId,
    slotId: legacyMainId,
    courseId: 'CSE', semesterId: 'CSE-S3',
    date: nextDateForDay('SUNDAY'),
    type: 'Cancelled', roomno: '', substituteFacultyId: '', substituteFacultyName: '',
    newDate: '', newStartTime: '', newEndTime: '',
    reason: 'Legacy timetable change', createdBy: 'LEGACY-HOD'
  });
  ids.legacyChange = legacyChangeId.toString();

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  tokens.admin = await login('admin', 'ADM-MAIN');
  tokens.adminA = await login('admin', 'ADM-A');
  tokens.adminB = await login('admin', 'ADM-B');
  tokens.hod = await login('hod', 'HD-CSE');
  tokens.hodEce = await login('hod', 'HD-ECE');
  tokens.hodRest = await login('hod', 'HD-REST');
  tokens.hodA = await login('hod', 'HD-A');
  tokens.hodB = await login('hod', 'HD-B');
  tokens.faculty = await login('faculty', 'FT1');
  tokens.facA = await login('faculty', 'FT-A');
  tokens.facB = await login('faculty', 'FT-B');
  tokens.student = await login('student', 'ST-A1');
  tokens.studentA2 = await login('student', 'ST-A2');
  tokens.studentB = await login('student', 'ST-B1');
  tokens.studentColA = await login('student', 'STA1');
  tokens.studentColB = await login('student', 'STB1');
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('Step 04.1 timetable workflow and college isolation (TC01-TC30)', () => {
  test('TC01 generic creation always stores a Pending unpublished draft and ignores protected body fields', async () => {
    const poisoned = {
      ...slotPayload({ time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM', roomno: '101', batch: 'BATCH-1' }),
      status: 'Approved',
      publishedAt: new Date().toISOString(),
      publishedBy: 'FAKE-PUBLISHER',
      approvedBy: 'FAKE-APPROVER',
      approvedAt: new Date().toISOString(),
      collegeId: 'COL-B'
    };
    const created = await call('POST', '/api/timetable', { token: tokens.admin, json: poisoned });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    ids.mainDraft1 = String(created.data._id);
    assert.equal(created.data.status, 'Pending');
    assert.ok(!created.data.publishedAt, 'new draft must not be published');
    assert.equal(created.data.publishedBy, '');
    assert.equal(created.data.approvedBy, '');
    assert.ok(!created.data.approvedAt);
    assert.equal(created.data.collegeId, 'MAIN');

    const stored = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(stored.status, 'Pending');
    assert.ok(!stored.publishedAt);
    assert.equal(stored.publishedBy, '');
    assert.equal(stored.approvedBy, '');
    assert.ok(!stored.approvedAt);
    assert.equal(stored.collegeId, 'MAIN');
    assert.equal(await AuditLog.countDocuments({ action: 'timetable-draft', entityId: ids.mainDraft1, actor: 'ADM-MAIN' }), 1);
  });

  test('TC02 model default and draft endpoint default to Pending and ignore publication metadata', async () => {
    const modelDefault = new Timetable({
      semesterId: 'CSE-S3', day: 'MONDAY', time: '10:00 AM - 11:00 AM', subjectId: 'DBMS-V1'
    });
    assert.equal(modelDefault.status, 'Pending');
    assert.equal(modelDefault.collegeId, 'MAIN');

    const drafted = await draftSlot(tokens.admin, {
      ...slotPayload({ time: '10:00 AM - 11:00 AM', startTime: '10:00 AM', endTime: '11:00 AM', roomno: '102', batch: 'BATCH-1' }),
      status: 'Approved',
      publishedAt: new Date().toISOString(),
      publishedBy: 'FAKE-PUBLISHER',
      approvedBy: 'FAKE-APPROVER',
      approvedAt: new Date().toISOString(),
      collegeId: 'COL-B',
      remark: 'Initial draft'
    });
    assert.equal(drafted.status, 201, JSON.stringify(drafted.data));
    ids.mainDraft2 = String(drafted.data._id);
    assert.equal(drafted.data.status, 'Pending');
    assert.equal(drafted.data.publishedAt, null);
    assert.equal(drafted.data.publishedBy, '');
    assert.equal(drafted.data.approvedBy, '');
    assert.equal(drafted.data.approvedAt, null);
    assert.equal(drafted.data.collegeId, 'MAIN');
    assert.equal(drafted.data.remark, 'Initial draft');

    const stored = await Timetable.findById(ids.mainDraft2).lean();
    assert.equal(stored.status, 'Pending');
    assert.equal(stored.publishedAt, null);
    assert.equal(stored.publishedBy, '');
    assert.equal(stored.approvedBy, '');
    assert.equal(stored.approvedAt, null);
    assert.equal(stored.collegeId, 'MAIN');
  });

  test('TC03 admin draft edit stays Pending, clears approval metadata and uses trusted college', async () => {
    const edited = await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft1}`, {
      token: tokens.admin,
      json: {
        ...slotPayload({ time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM', roomno: '101', batch: 'BATCH-1' }),
        remark: 'Draft revised',
        status: 'Approved',
        publishedAt: new Date().toISOString(),
        publishedBy: 'FAKE-PUBLISHER-2',
        approvedBy: 'FAKE-APPROVER-2',
        approvedAt: new Date().toISOString(),
        collegeId: 'COL-A'
      }
    });
    assert.equal(edited.status, 201, JSON.stringify(edited.data));
    assert.equal(edited.data.status, 'Pending');
    assert.equal(edited.data.remark, 'Draft revised');
    assert.equal(edited.data.publishedAt, null);
    assert.equal(edited.data.publishedBy, '');
    assert.equal(edited.data.approvedBy, '');
    assert.equal(edited.data.approvedAt, null);
    assert.equal(edited.data.collegeId, 'MAIN');
    const stored = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(stored.status, 'Pending');
    assert.equal(stored.collegeId, 'MAIN');
  });

  test('TC04 creation takes collegeId from the authenticated account, not the body', async () => {
    const createdA = await call('POST', '/api/timetable', {
      token: tokens.adminA,
      json: {
        semesterId: 'CSEA-S3', courseId: 'CSEA', subjectId: 'DBA-V1',
        day: 'MONDAY', time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM',
        roomno: 'A-101', section: 'A', batch: 'BATCH-A', classType: 'Lecture',
        status: 'Approved', publishedAt: new Date().toISOString(), publishedBy: 'FAKE',
        approvedBy: 'FAKE', approvedAt: new Date().toISOString(), collegeId: 'MAIN'
      }
    });
    assert.equal(createdA.status, 201, JSON.stringify(createdA.data));
    ids.aDraft = String(createdA.data._id);
    assert.equal(createdA.data.status, 'Pending');
    assert.equal(createdA.data.collegeId, 'COL-A');
    assert.ok(!createdA.data.publishedAt);
    assert.equal(createdA.data.publishedBy, '');
    assert.equal(createdA.data.approvedBy, '');

    const createdB = await draftSlot(tokens.adminB, {
      semesterId: 'CSEB-S3', courseId: 'CSEB', subjectId: 'DBB-V1',
      day: 'MONDAY', time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM',
      roomno: 'B-101', section: 'A', batch: 'BATCH-B', classType: 'Lecture',
      status: 'Approved', publishedAt: new Date().toISOString(), publishedBy: 'FAKE',
      approvedBy: 'FAKE', approvedAt: new Date().toISOString(), collegeId: 'COL-A', remark: 'B draft'
    });
    assert.equal(createdB.status, 201, JSON.stringify(createdB.data));
    ids.bDraft = String(createdB.data._id);
    assert.equal(createdB.data.status, 'Pending');
    assert.equal(createdB.data.collegeId, 'COL-B');
    assert.equal(createdB.data.publishedAt, null);
    assert.equal(createdB.data.publishedBy, '');
    assert.equal(createdB.data.approvedBy, '');
    assert.equal(createdB.data.approvedAt, null);
  });

  test('TC05 Pending drafts are visible to authorized Admin/HOD but hidden from Student/Faculty live schedules', async () => {
    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft1), false);
    assert.equal(await liveStudentSees(tokens.studentA2, ids.mainDraft1), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.mainDraft1), false);

    const subjects = await call('GET', '/api/student/subjects', { token: tokens.student });
    assert.equal(subjects.status, 200, JSON.stringify(subjects.data));
    const dbms = subjects.data.subjects.find((subject) => subject.subjectId === 'DBMS-V1');
    assert.ok(dbms);
    assert.equal(dbms.sessions.some((session) => session.room === '101'), false);

    const adminList = await call('GET', '/api/timetable', { token: tokens.admin });
    assert.equal(adminList.status, 200, JSON.stringify(adminList.data));
    assert.ok(containsId(adminList.data, ids.mainDraft1), 'Admin sees own-college pending draft');
    assert.ok(containsId(adminList.data, ids.mainDraft2), 'Admin sees own-college pending draft');

    const hodList = await call('GET', '/api/hod/timetable', { token: tokens.hod });
    assert.equal(hodList.status, 200, JSON.stringify(hodList.data));
    assert.ok(containsId(hodList.data.slots, ids.mainDraft1), 'HOD sees department pending draft');
    assert.ok(containsId(hodList.data.slots, ids.mainDraft2), 'HOD sees department pending draft');
  });

  test('TC06 Admin cannot approve or publish through any HOD workflow endpoint', async () => {
    const review = await reviewSlot(tokens.admin, ids.mainDraft1, 'Approved');
    assert.equal(review.status, 403, JSON.stringify(review.data));
    const publish = await publishSlot(tokens.admin, ids.mainDraft1);
    assert.equal(publish.status, 403, JSON.stringify(publish.data));

    const stored = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(stored.status, 'Pending');
    assert.ok(!stored.publishedAt);
    assert.equal(stored.approvedBy, '');
  });

  test('TC07 Ordinary Faculty/Students and HODs cannot call unauthorized approval or admin-draft actions', async () => {
    for (const token of [tokens.faculty, tokens.student]) {
      assert.equal((await reviewSlot(token, ids.mainDraft1, 'Approved')).status, 403);
      assert.equal((await publishSlot(token, ids.mainDraft1)).status, 403);
      assert.equal((await call('POST', '/api/timetable', { token, json: slotPayload({ roomno: 'X1' }) })).status, 403);
      assert.equal((await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft1}`, {
        token, json: slotPayload({ remark: 'Unauthorized edit' })
      })).status, 403);
    }
    const hodAdminEdit = await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft1}`, {
      token: tokens.hod, json: slotPayload({ remark: 'HOD admin edit' })
    });
    assert.equal(hodAdminEdit.status, 403);
  });

  test('TC08 HOD review marks a Pending draft Approved with approval metadata but not published', async () => {
    const reviewed = await reviewSlot(tokens.hod, ids.mainDraft1, 'Approved');
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
    assert.equal(reviewed.data.status, 'Approved');
    assert.equal(reviewed.data.approvedBy, 'HD-CSE');
    assert.ok(reviewed.data.approvedAt);
    assert.ok(!reviewed.data.publishedAt);
    assert.equal(reviewed.data.publishedBy, '');
    ids.mainDraft1ApprovedAt = new Date(reviewed.data.approvedAt).toISOString();

    const stored = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(stored.status, 'Approved');
    assert.equal(stored.approvedBy, 'HD-CSE');
    assert.ok(stored.approvedAt);
    assert.ok(!stored.publishedAt);
    assert.equal(stored.publishedBy, '');

    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft1), false);
    assert.equal(await liveStudentSees(tokens.studentA2, ids.mainDraft1), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.mainDraft1), false);
  });

  test('TC09 Approved-unpublished slot is publishable by authorized HOD and records publisher', async () => {
    const published = await publishSlot(tokens.hod, ids.mainDraft1);
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.equal(published.data.status, 'Approved');
    assert.ok(published.data.publishedAt);
    assert.equal(published.data.publishedBy, 'HD-CSE');
    assert.equal(published.data.approvedBy, 'HD-CSE');
    assert.equal(new Date(published.data.approvedAt).toISOString(), ids.mainDraft1ApprovedAt);
    ids.mainDraft1PublishedAt = new Date(published.data.publishedAt).toISOString();

    const stored = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(stored.status, 'Approved');
    assert.ok(stored.publishedAt);
    assert.equal(stored.publishedBy, 'HD-CSE');
    assert.equal(stored.approvedBy, 'HD-CSE');
    assert.equal(new Date(stored.approvedAt).toISOString(), ids.mainDraft1ApprovedAt);
  });

  test('TC10 Published slot is visible to eligible Students/Faculty and isolated from other colleges', async () => {
    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft1), true);
    assert.equal(await liveStudentSees(tokens.studentA2, ids.mainDraft1), true);
    assert.equal(await liveStudentSees(tokens.studentB, ids.mainDraft1), false, 'Section B student must not see Section A class');
    assert.equal(await liveFacultySees(tokens.faculty, ids.mainDraft1), true);
    assert.equal(await liveFacultySees(tokens.facB, ids.mainDraft1), false);

    const subjects = await call('GET', '/api/student/subjects', { token: tokens.student });
    const dbms = subjects.data.subjects.find((subject) => subject.subjectId === 'DBMS-V1');
    assert.ok(dbms.sessions.some((session) => session.room === '101' && session.time.includes('09:00')));

    const adminA = await call('GET', '/api/timetable?semesterId=CSE-S3', { token: tokens.adminA });
    assert.equal(adminA.status, 200);
    assert.equal(containsId(adminA.data, ids.mainDraft1), false);
    const adminMain = await call('GET', '/api/timetable', { token: tokens.admin });
    assert.ok(containsId(adminMain.data, ids.mainDraft1));
  });

  test('TC11 HOD rejection requires a reason and records Rejected with cleared metadata', async () => {
    const withoutReason = await reviewSlot(tokens.hod, ids.mainDraft2, 'Rejected', '');
    assert.equal(withoutReason.status, 400, JSON.stringify(withoutReason.data));
    let stored = await Timetable.findById(ids.mainDraft2).lean();
    assert.equal(stored.status, 'Pending');

    const rejected = await reviewSlot(tokens.hod, ids.mainDraft2, 'Rejected', 'Wrong room allocation');
    assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
    assert.equal(rejected.data.status, 'Rejected');
    assert.equal(rejected.data.remark, 'Wrong room allocation');
    assert.equal(rejected.data.approvedBy, '');
    assert.ok(!rejected.data.approvedAt);
    assert.equal(rejected.data.publishedBy, '');
    assert.ok(!rejected.data.publishedAt);

    stored = await Timetable.findById(ids.mainDraft2).lean();
    assert.equal(stored.status, 'Rejected');
    assert.equal(stored.remark, 'Wrong room allocation');
    assert.equal(stored.approvedBy, '');
    assert.ok(!stored.publishedAt);
  });

  test('TC12 Rejected slots cannot be published, stay hidden, and cannot jump straight to Approved', async () => {
    const publish = await publishSlot(tokens.hod, ids.mainDraft2);
    assert.equal(publish.status, 400, JSON.stringify(publish.data));
    const directApprove = await reviewSlot(tokens.hod, ids.mainDraft2, 'Approved');
    assert.equal(directApprove.status, 409, JSON.stringify(directApprove.data));

    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft2), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.mainDraft2), false);

    const subjects = await call('GET', '/api/student/subjects', { token: tokens.student });
    const dbms = subjects.data.subjects.find((subject) => subject.subjectId === 'DBMS-V1');
    assert.equal(dbms.sessions.some((session) => session.room === '102'), false);

    const adminList = await call('GET', '/api/timetable', { token: tokens.admin });
    assert.ok(containsId(adminList.data, ids.mainDraft2));
    const hodList = await call('GET', '/api/hod/timetable', { token: tokens.hod });
    const row = hodList.data.slots.find((slot) => String(slot._id) === ids.mainDraft2);
    assert.ok(row);
    assert.equal(row.status, 'Rejected');
    assert.equal(row.remark, 'Wrong room allocation');
  });

  test('TC13 Admin corrects a Rejected slot back to Pending, then HOD can review and publish it', async () => {
    const corrected = await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft2}`, {
      token: tokens.admin,
      json: {
        ...slotPayload({ time: '10:00 AM - 11:00 AM', startTime: '10:00 AM', endTime: '11:00 AM', roomno: '102', batch: 'BATCH-1' }),
        remark: 'Corrected draft',
        status: 'Approved', publishedAt: new Date().toISOString(), publishedBy: 'FAKE',
        approvedBy: 'FAKE', approvedAt: new Date().toISOString(), collegeId: 'COL-B'
      }
    });
    assert.equal(corrected.status, 201, JSON.stringify(corrected.data));
    assert.equal(corrected.data.status, 'Pending');
    assert.equal(corrected.data.remark, 'Corrected draft');
    assert.equal(corrected.data.approvedBy, '');
    assert.equal(corrected.data.approvedAt, null);
    assert.equal(corrected.data.publishedBy, '');
    assert.equal(corrected.data.publishedAt, null);
    assert.equal(corrected.data.collegeId, 'MAIN');

    const reviewed = await reviewSlot(tokens.hod, ids.mainDraft2, 'Approved');
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
    assert.equal(reviewed.data.approvedBy, 'HD-CSE');
    assert.ok(reviewed.data.approvedAt);
    assert.ok(!reviewed.data.publishedAt);

    const published = await publishSlot(tokens.hod, ids.mainDraft2);
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.equal(published.data.status, 'Approved');
    assert.ok(published.data.publishedAt);
    assert.equal(published.data.publishedBy, 'HD-CSE');
    ids.mainDraft2PublishedAt = new Date(published.data.publishedAt).toISOString();
    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft2), true);
  });

  test('TC14 Published slots are protected from edit, delete and review changes', async () => {
    const edit = await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft1}`, {
      token: tokens.admin,
      json: { ...slotPayload({ roomno: '999' }), remark: 'Attempt edit published' }
    });
    assert.equal(edit.status, 409, JSON.stringify(edit.data));

    const remove = await call('DELETE', `/api/timetable/${ids.mainDraft1}`, { token: tokens.admin });
    assert.equal(remove.status, 409, JSON.stringify(remove.data));

    const review = await reviewSlot(tokens.hod, ids.mainDraft1, 'Rejected', 'Attempt review published');
    assert.equal(review.status, 409, JSON.stringify(review.data));

    const stored = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(stored.status, 'Approved');
    assert.ok(stored.publishedAt);
    assert.equal(stored.publishedBy, 'HD-CSE');
    assert.equal(stored.roomno, '101');
  });

  test('TC15 Repeated publication is idempotent and never creates duplicate timetable records', async () => {
    const again = await publishSlot(tokens.hod, ids.mainDraft1);
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(String(again.data._id), ids.mainDraft1);
    assert.equal(new Date(again.data.publishedAt).toISOString(), ids.mainDraft1PublishedAt);
    assert.equal(again.data.publishedBy, 'HD-CSE');
    assert.equal(again.data.approvedBy, 'HD-CSE');

    assert.equal(await Timetable.countDocuments({ _id: ids.mainDraft1 }), 1);
    assert.equal(await Timetable.countDocuments({
      semesterId: 'CSE-S3', courseId: 'CSE', collegeId: 'MAIN',
      day: 'MONDAY', time: '09:00 AM - 10:00 AM', roomno: '101'
    }), 1);
    assert.equal(await AuditLog.countDocuments({ action: 'timetable-published', entityId: ids.mainDraft1 }), 1);
  });

  test('TC16 Generic and dedicated reads isolate MAIN, COL-A and COL-B schedules for every role', async () => {
    const reviewedA = await reviewSlot(tokens.hodA, ids.aDraft, 'Approved');
    assert.equal(reviewedA.status, 200, JSON.stringify(reviewedA.data));
    assert.equal(reviewedA.data.approvedBy, 'HD-A');
    const publishedA = await publishSlot(tokens.hodA, ids.aDraft);
    assert.equal(publishedA.status, 200, JSON.stringify(publishedA.data));
    assert.equal(publishedA.data.publishedBy, 'HD-A');
    assert.ok(publishedA.data.publishedAt);

    const reviewedB = await reviewSlot(tokens.hodB, ids.bDraft, 'Approved');
    assert.equal(reviewedB.status, 200, JSON.stringify(reviewedB.data));
    assert.equal(reviewedB.data.approvedBy, 'HD-B');
    const publishedB = await publishSlot(tokens.hodB, ids.bDraft);
    assert.equal(publishedB.status, 200, JSON.stringify(publishedB.data));
    assert.equal(publishedB.data.publishedBy, 'HD-B');
    assert.ok(publishedB.data.publishedAt);

    const mainAdmin = await call('GET', '/api/timetable', { token: tokens.admin });
    assert.equal(mainAdmin.status, 200);
    assert.ok(containsId(mainAdmin.data, ids.mainDraft1));
    assert.ok(containsId(mainAdmin.data, ids.mainDraft2));
    assert.equal(containsId(mainAdmin.data, ids.aDraft), false);
    assert.equal(containsId(mainAdmin.data, ids.bDraft), false);
    assert.equal(mainAdmin.data.some((row) => ['COL-A', 'COL-B'].includes(row.collegeId)), false);

    const adminA = await call('GET', '/api/timetable?collegeId=COL-B', { token: tokens.adminA });
    assert.equal(adminA.status, 200);
    assert.ok(containsId(adminA.data, ids.aDraft));
    assert.equal(containsId(adminA.data, ids.mainDraft1), false);
    assert.equal(containsId(adminA.data, ids.bDraft), false);
    assert.equal(adminA.data.every((row) => row.collegeId === 'COL-A'), true);

    const adminB = await call('GET', '/api/timetable?collegeId=COL-A', { token: tokens.adminB });
    assert.equal(adminB.status, 200);
    assert.ok(containsId(adminB.data, ids.bDraft));
    assert.equal(containsId(adminB.data, ids.mainDraft1), false);
    assert.equal(containsId(adminB.data, ids.aDraft), false);
    assert.equal(adminB.data.every((row) => row.collegeId === 'COL-B'), true);

    const hodMain = await call('GET', '/api/hod/timetable', { token: tokens.hod });
    assert.equal(hodMain.status, 200);
    assert.ok(containsId(hodMain.data.slots, ids.mainDraft1));
    assert.equal(containsId(hodMain.data.slots, ids.aDraft), false);
    assert.equal(containsId(hodMain.data.slots, ids.bDraft), false);

    const hodA = await call('GET', '/api/hod/timetable', { token: tokens.hodA });
    assert.equal(hodA.status, 200);
    assert.ok(containsId(hodA.data.slots, ids.aDraft));
    assert.equal(containsId(hodA.data.slots, ids.mainDraft1), false);
    assert.equal(containsId(hodA.data.slots, ids.bDraft), false);

    const hodB = await call('GET', '/api/hod/timetable', { token: tokens.hodB });
    assert.equal(hodB.status, 200);
    assert.ok(containsId(hodB.data.slots, ids.bDraft));
    assert.equal(containsId(hodB.data.slots, ids.mainDraft1), false);
    assert.equal(containsId(hodB.data.slots, ids.aDraft), false);

    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft1), true);
    assert.equal(await liveStudentSees(tokens.student, ids.aDraft), false);
    assert.equal(await liveStudentSees(tokens.student, ids.bDraft), false);
    assert.equal(await liveStudentSees(tokens.studentColA, ids.aDraft), true);
    assert.equal(await liveStudentSees(tokens.studentColA, ids.mainDraft1), false);
    assert.equal(await liveStudentSees(tokens.studentColB, ids.bDraft), true);
    assert.equal(await liveStudentSees(tokens.studentColB, ids.mainDraft1), false);

    assert.equal(await liveFacultySees(tokens.faculty, ids.mainDraft1), true);
    assert.equal(await liveFacultySees(tokens.faculty, ids.aDraft), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.bDraft), false);
    assert.equal(await liveFacultySees(tokens.facA, ids.aDraft), true);
    assert.equal(await liveFacultySees(tokens.facA, ids.mainDraft1), false);
    assert.equal(await liveFacultySees(tokens.facB, ids.bDraft), true);
    assert.equal(await liveFacultySees(tokens.facB, ids.mainDraft1), false);

    const wrongSemester = await call('GET', '/api/timetable?semesterId=CSE-S3', { token: tokens.adminA });
    assert.equal(wrongSemester.status, 200);
    assert.equal(containsId(wrongSemester.data, ids.mainDraft1), false);
    assert.equal(containsId(wrongSemester.data, ids.mainDraft2), false);
    const mainWrongSemester = await call('GET', '/api/timetable?semesterId=CSEA-S3', { token: tokens.admin });
    assert.equal(mainWrongSemester.status, 200);
    assert.equal(containsId(mainWrongSemester.data, ids.aDraft), false);
    assert.equal(containsId(mainWrongSemester.data, ids.bDraft), false);
  });

  test('TC17 Cross-college edit, delete, create, review and publish attempts are rejected', async () => {
    const editForeign = await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft1}`, {
      token: tokens.adminA,
      json: { ...slotPayload({ day: 'FRIDAY', time: '08:00 AM - 09:00 AM', roomno: 'X1', section: 'X' }), remark: 'Foreign edit' }
    });
    assert.equal(editForeign.status, 404, JSON.stringify(editForeign.data));
    const editBFromA = await call('PUT', `/api/admin/academic/timetable/draft/${ids.bDraft}`, {
      token: tokens.adminA, json: slotPayload({ remark: 'Foreign B edit' })
    });
    assert.equal(editBFromA.status, 404, JSON.stringify(editBFromA.data));
    const editAFromB = await call('PUT', `/api/admin/academic/timetable/draft/${ids.aDraft}`, {
      token: tokens.adminB, json: slotPayload({ remark: 'Foreign A edit' })
    });
    assert.equal(editAFromB.status, 404, JSON.stringify(editAFromB.data));

    assert.equal((await call('DELETE', `/api/timetable/${ids.mainDraft1}`, { token: tokens.adminA })).status, 404);
    assert.equal((await call('DELETE', `/api/timetable/${ids.bDraft}`, { token: tokens.adminA })).status, 404);
    assert.equal((await call('DELETE', `/api/timetable/${ids.mainDraft1}`, { token: tokens.adminB })).status, 404);

    const createMainCourseAsA = await call('POST', '/api/timetable', {
      token: tokens.adminA,
      json: { ...slotPayload({ day: 'FRIDAY', time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM', roomno: 'X2', section: 'X' }), collegeId: 'MAIN' }
    });
    assert.equal(createMainCourseAsA.status, 403, JSON.stringify(createMainCourseAsA.data));
    const draftMainCourseAsB = await draftSlot(tokens.adminB, {
      ...slotPayload({ day: 'FRIDAY', time: '10:00 AM - 11:00 AM', startTime: '10:00 AM', endTime: '11:00 AM', roomno: 'X3', section: 'X' }),
      collegeId: 'COL-A'
    });
    assert.equal(draftMainCourseAsB.status, 403, JSON.stringify(draftMainCourseAsB.data));

    assert.equal((await reviewSlot(tokens.hodA, ids.mainDraft1, 'Pending', 'Cross review')).status, 404);
    assert.equal((await publishSlot(tokens.hodA, ids.mainDraft1)).status, 404);
    assert.equal((await reviewSlot(tokens.hodB, ids.mainDraft2, 'Pending', 'Cross review')).status, 404);
    assert.equal((await publishSlot(tokens.hodB, ids.mainDraft2)).status, 404);
    assert.equal((await reviewSlot(tokens.hodA, ids.bDraft, 'Pending', 'Cross review')).status, 404);
    assert.equal((await publishSlot(tokens.hodA, ids.bDraft)).status, 404);
    assert.equal((await reviewSlot(tokens.hodB, ids.aDraft, 'Pending', 'Cross review')).status, 404);
    assert.equal((await publishSlot(tokens.hodB, ids.aDraft)).status, 404);

    const stillMain = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(stillMain.status, 'Approved');
    assert.ok(stillMain.publishedAt);
    assert.equal(stillMain.collegeId, 'MAIN');
  });

  test('TC18 Legacy records without collegeId belong only to MAIN and cannot be touched from COL-A/B', async () => {
    const mainAdmin = await call('GET', '/api/timetable', { token: tokens.admin });
    assert.equal(mainAdmin.status, 200);
    assert.ok(containsId(mainAdmin.data, ids.legacyMain), 'MAIN admin owns missing-collegeId legacy record');
    assert.ok(containsId(mainAdmin.data, ids.legacyA), 'MAIN admin owns empty-collegeId legacy record');

    const adminA = await call('GET', '/api/timetable', { token: tokens.adminA });
    assert.equal(adminA.status, 200);
    assert.equal(containsId(adminA.data, ids.legacyMain), false);
    assert.equal(containsId(adminA.data, ids.legacyA), false);
    const adminB = await call('GET', '/api/timetable', { token: tokens.adminB });
    assert.equal(adminB.status, 200);
    assert.equal(containsId(adminB.data, ids.legacyMain), false);
    assert.equal(containsId(adminB.data, ids.legacyA), false);

    const hodMain = await call('GET', '/api/hod/timetable', { token: tokens.hod });
    assert.equal(hodMain.status, 200);
    assert.ok(containsId(hodMain.data.slots, ids.legacyMain));
    assert.equal(containsId(hodMain.data.slots, ids.legacyA), false);

    const hodA = await call('GET', '/api/hod/timetable', { token: tokens.hodA });
    assert.equal(hodA.status, 200);
    assert.equal(containsId(hodA.data.slots, ids.legacyMain), false);
    assert.equal(containsId(hodA.data.slots, ids.legacyA), false, 'COL-A must not inherit empty-collegeId legacy row');
    const hodB = await call('GET', '/api/hod/timetable', { token: tokens.hodB });
    assert.equal(hodB.status, 200);
    assert.equal(containsId(hodB.data.slots, ids.legacyMain), false);
    assert.equal(containsId(hodB.data.slots, ids.legacyA), false);

    assert.equal(await liveStudentSees(tokens.student, ids.legacyMain), true);
    assert.equal(await liveStudentSees(tokens.studentColA, ids.legacyA), false);
    assert.equal(await liveStudentSees(tokens.studentColA, ids.legacyMain), false);
    assert.equal(await liveFacultySees(tokens.facA, ids.legacyA), false);
    assert.equal(await liveFacultySees(tokens.facA, ids.legacyMain), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.legacyA), false);

    const editLegacyAFromA = await call('PUT', `/api/admin/academic/timetable/draft/${ids.legacyA}`, {
      token: tokens.adminA, json: slotPayload({ remark: 'Foreign legacy edit' })
    });
    assert.equal(editLegacyAFromA.status, 404, JSON.stringify(editLegacyAFromA.data));
    const editLegacyFromB = await call('PUT', `/api/admin/academic/timetable/draft/${ids.legacyMain}`, {
      token: tokens.adminB, json: slotPayload({ remark: 'Foreign legacy edit' })
    });
    assert.equal(editLegacyFromB.status, 404);
    assert.equal((await call('DELETE', `/api/timetable/${ids.legacyA}`, { token: tokens.adminA })).status, 404);
    assert.equal((await call('DELETE', `/api/timetable/${ids.legacyMain}`, { token: tokens.adminA })).status, 404);
    assert.equal((await call('DELETE', `/api/timetable/${ids.legacyMain}`, { token: tokens.adminB })).status, 404);

    assert.equal((await reviewSlot(tokens.hodA, ids.legacyA, 'Pending', 'Cross review legacy')).status, 404);
    assert.equal((await publishSlot(tokens.hodA, ids.legacyA)).status, 404);
    assert.equal((await reviewSlot(tokens.hodA, ids.legacyMain, 'Pending', 'Cross review legacy')).status, 404);

    const editLegacyMainFromMain = await call('PUT', `/api/admin/academic/timetable/draft/${ids.legacyMain}`, {
      token: tokens.admin, json: slotPayload({ remark: 'MAIN legacy edit' })
    });
    assert.equal(editLegacyMainFromMain.status, 409, 'MAIN owns the legacy row, so published-lock 409 applies');
    assert.equal((await call('DELETE', `/api/timetable/${ids.legacyMain}`, { token: tokens.admin })).status, 409);
    assert.equal((await reviewSlot(tokens.hod, ids.legacyMain, 'Pending', 'Return published legacy')).status, 409);
    assert.equal((await publishSlot(tokens.hod, ids.legacyMain)).status, 200);
  });

  test('TC19 Client-supplied collegeId and missing college context never widen access', async () => {
    const aTrust = await call('POST', '/api/timetable', {
      token: tokens.adminA,
      json: {
        semesterId: 'CSEA-S3', courseId: 'CSEA', subjectId: 'DBA-V1',
        day: 'TUESDAY', time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM',
        roomno: 'A-102', section: 'A', batch: 'BATCH-A', classType: 'Lecture', collegeId: 'COL-B'
      }
    });
    assert.equal(aTrust.status, 201, JSON.stringify(aTrust.data));
    assert.equal(aTrust.data.collegeId, 'COL-A');
    ids.aTrustDraft = String(aTrust.data._id);

    const aTrustEdit = await call('PUT', `/api/admin/academic/timetable/draft/${ids.aTrustDraft}`, {
      token: tokens.adminA,
      json: {
        semesterId: 'CSEA-S3', courseId: 'CSEA', subjectId: 'DBA-V1',
        day: 'TUESDAY', time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM',
        roomno: 'A-102', section: 'A', batch: 'BATCH-A', classType: 'Lecture',
        remark: 'Trusted edit', collegeId: 'MAIN'
      }
    });
    assert.equal(aTrustEdit.status, 201, JSON.stringify(aTrustEdit.data));
    assert.equal(aTrustEdit.data.collegeId, 'COL-A');
    assert.equal(aTrustEdit.data.remark, 'Trusted edit');
    assert.equal((await call('DELETE', `/api/timetable/${ids.aTrustDraft}`, { token: tokens.adminA })).status, 200);

    const mainTrust = await draftSlot(tokens.admin, {
      semesterId: 'ECE-S3', courseId: 'ECE', subjectId: 'ECE-V1',
      day: 'TUESDAY', time: '10:00 AM - 11:00 AM', startTime: '10:00 AM', endTime: '11:00 AM',
      roomno: 'E-101', section: 'E', classType: 'Lecture', remark: 'Main trusted draft', collegeId: 'COL-B'
    });
    assert.equal(mainTrust.status, 201, JSON.stringify(mainTrust.data));
    assert.equal(mainTrust.data.collegeId, 'MAIN');
    assert.equal((await call('DELETE', `/api/timetable/${mainTrust.data._id}`, { token: tokens.admin })).status, 200);

    const queryA = await call('GET', '/api/timetable?collegeId=COL-B', { token: tokens.adminA });
    assert.equal(queryA.status, 200);
    assert.ok(containsId(queryA.data, ids.aDraft));
    assert.equal(containsId(queryA.data, ids.mainDraft1), false);
    assert.equal(containsId(queryA.data, ids.bDraft), false);
    assert.equal(queryA.data.every((row) => row.collegeId === 'COL-A'), true);

    const queryB = await call('GET', '/api/timetable?collegeId=MAIN', { token: tokens.adminB });
    assert.equal(queryB.status, 200);
    assert.ok(containsId(queryB.data, ids.bDraft));
    assert.equal(containsId(queryB.data, ids.mainDraft1), false);
    assert.equal(queryB.data.every((row) => row.collegeId === 'COL-B'), true);

    const queryMain = await call('GET', '/api/timetable?collegeId=COL-A', { token: tokens.admin });
    assert.equal(queryMain.status, 200);
    assert.ok(containsId(queryMain.data, ids.mainDraft1));
    assert.equal(containsId(queryMain.data, ids.aDraft), false);
    assert.equal(containsId(queryMain.data, ids.bDraft), false);
    assert.equal(queryMain.data.some((row) => ['COL-A', 'COL-B'].includes(row.collegeId)), false);

    const ghostAdminToken = signToken({
      id: new mongoose.Types.ObjectId().toString(),
      role: 'admin',
      identifier: 'GHOST-ADMIN',
      name: 'Ghost Admin',
      collegeId: '',
      roles: [{ role: 'admin', scopeType: 'college', scopeId: '' }],
      activeRole: 'admin'
    });
    const ghostList = await call('GET', '/api/timetable', { token: ghostAdminToken });
    assert.equal(ghostList.status, 200, JSON.stringify(ghostList.data));
    assert.ok(containsId(ghostList.data, ids.mainDraft1), 'missing college context falls back to MAIN only');
    assert.equal(containsId(ghostList.data, ids.aDraft), false);
    assert.equal(containsId(ghostList.data, ids.bDraft), false);
    assert.equal(ghostList.data.some((row) => ['COL-A', 'COL-B'].includes(row.collegeId)), false);

    const ghostHodToken = signToken({
      id: new mongoose.Types.ObjectId().toString(),
      role: 'hod',
      identifier: 'GHOST-HOD',
      name: 'Ghost HOD',
      departmentId: 'CSE',
      collegeId: '',
      roles: [{ role: 'hod', scopeType: 'department', scopeId: 'CSE' }],
      activeRole: 'hod'
    });
    const ghostHodList = await call('GET', '/api/hod/timetable', { token: ghostHodToken });
    assert.equal(ghostHodList.status, 200, JSON.stringify(ghostHodList.data));
    assert.ok(containsId(ghostHodList.data.slots, ids.mainDraft1));
    assert.equal(containsId(ghostHodList.data.slots, ids.aDraft), false);
    assert.equal(containsId(ghostHodList.data.slots, ids.bDraft), false);
    assert.equal(ghostHodList.data.slots.some((row) => ['COL-A', 'COL-B'].includes(row.collegeId)), false);
  });

  test('TC20 Timetable changes are college-scoped for listing, saving and removal', async () => {
    const monday = nextDateForDay('MONDAY');
    const saved = await call('POST', `/api/hod/timetable/${ids.mainDraft1}/changes`, {
      token: tokens.hod,
      json: { date: monday, type: 'Cancelled', reason: 'Faculty on duty leave' }
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    ids.mainChange = String(saved.data._id);
    assert.equal(saved.data.collegeId, 'MAIN');
    assert.equal(saved.data.courseId, 'CSE');
    assert.equal(String(saved.data.slotId), ids.mainDraft1);

    const hodACrossSave = await call('POST', `/api/hod/timetable/${ids.mainDraft1}/changes`, {
      token: tokens.hodA, json: { date: monday, type: 'Cancelled', reason: 'Cross-college attempt' }
    });
    assert.equal(hodACrossSave.status, 404, JSON.stringify(hodACrossSave.data));
    const adminACrossSave = await call('POST', `/api/admin/timetable/${ids.mainDraft1}/changes`, {
      token: tokens.adminA, json: { date: monday, type: 'Cancelled', reason: 'Cross-college attempt' }
    });
    assert.equal(adminACrossSave.status, 404);
    const adminBCrossSave = await call('POST', `/api/admin/timetable/${ids.mainDraft1}/changes`, {
      token: tokens.adminB, json: { date: monday, type: 'Cancelled', reason: 'Cross-college attempt' }
    });
    assert.equal(adminBCrossSave.status, 404);

    const mainHodList = await call('GET', '/api/hod/timetable-changes', { token: tokens.hod });
    assert.equal(mainHodList.status, 200);
    assert.ok(containsId(mainHodList.data, ids.mainChange));
    assert.ok(containsId(mainHodList.data, ids.legacyChange), 'legacy missing-collegeId change belongs to MAIN');
    const mainAdminList = await call('GET', '/api/admin/timetable-changes', { token: tokens.admin });
    assert.equal(mainAdminList.status, 200);
    assert.ok(containsId(mainAdminList.data, ids.mainChange));
    assert.ok(containsId(mainAdminList.data, ids.legacyChange));

    const adminAList = await call('GET', '/api/admin/timetable-changes', { token: tokens.adminA });
    assert.equal(adminAList.status, 200);
    assert.equal(containsId(adminAList.data, ids.mainChange), false);
    assert.equal(containsId(adminAList.data, ids.legacyChange), false);
    const adminBList = await call('GET', '/api/admin/timetable-changes', { token: tokens.adminB });
    assert.equal(adminBList.status, 200);
    assert.equal(containsId(adminBList.data, ids.mainChange), false);
    const hodAList = await call('GET', '/api/hod/timetable-changes', { token: tokens.hodA });
    assert.equal(hodAList.status, 200);
    assert.equal(containsId(hodAList.data, ids.mainChange), false);
    assert.equal(containsId(hodAList.data, ids.legacyChange), false);
    const hodBList = await call('GET', '/api/hod/timetable-changes', { token: tokens.hodB });
    assert.equal(hodBList.status, 200);
    assert.equal(containsId(hodBList.data, ids.mainChange), false);

    assert.equal((await call('DELETE', `/api/admin/timetable-changes/${ids.mainChange}`, { token: tokens.adminA })).status, 404);
    assert.equal((await call('DELETE', `/api/admin/timetable-changes/${ids.legacyChange}`, { token: tokens.adminA })).status, 404);
    assert.equal((await call('DELETE', `/api/hod/timetable-changes/${ids.mainChange}`, { token: tokens.hodB })).status, 404);
    assert.equal((await call('DELETE', `/api/admin/timetable-changes/${ids.legacyChange}`, { token: tokens.adminB })).status, 404);

    const removed = await call('DELETE', `/api/hod/timetable-changes/${ids.mainChange}`, { token: tokens.hod });
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    const afterRemove = await call('GET', '/api/hod/timetable-changes', { token: tokens.hod });
    assert.equal(containsId(afterRemove.data, ids.mainChange), false);
    assert.equal(containsId(afterRemove.data, ids.legacyChange), true);
    const mainRemovedLegacy = await call('DELETE', `/api/admin/timetable-changes/${ids.legacyChange}`, { token: tokens.admin });
    assert.equal(mainRemovedLegacy.status, 200, JSON.stringify(mainRemovedLegacy.data));
  });

  test('TC21 Unrelated department HOD is denied review, publish, edit, delete and change access', async () => {
    const eceList = await call('GET', '/api/hod/timetable', { token: tokens.hodEce });
    assert.equal(eceList.status, 200);
    assert.equal(containsId(eceList.data.slots, ids.mainDraft1), false);
    assert.equal(containsId(eceList.data.slots, ids.mainDraft2), false);

    for (const id of [ids.mainDraft1, ids.mainDraft2]) {
      assert.equal((await reviewSlot(tokens.hodEce, id, 'Pending', 'Outside department')).status, 403);
      assert.equal((await publishSlot(tokens.hodEce, id)).status, 403);
    }
    assert.equal((await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft1}`, {
      token: tokens.hodEce, json: slotPayload({ remark: 'Outside department' })
    })).status, 403);
    assert.equal((await call('DELETE', `/api/timetable/${ids.mainDraft1}`, { token: tokens.hodEce })).status, 403);

    const crossChange = await call('POST', `/api/hod/timetable/${ids.mainDraft1}/changes`, {
      token: tokens.hodEce,
      json: { date: nextDateForDay('MONDAY'), type: 'Cancelled', reason: 'Outside department' }
    });
    assert.equal(crossChange.status, 404, JSON.stringify(crossChange.data));
  });

  test('TC22 Ordinary Faculty and Students are denied every HOD approval and Admin write endpoint', async () => {
    const monday = nextDateForDay('MONDAY');
    const requests = [
      ['PUT', `/api/hod/timetable/${ids.mainDraft2}/review`, { status: 'Pending', remark: 'Nope' }],
      ['POST', `/api/hod/timetable/${ids.mainDraft2}/publish`, undefined],
      ['POST', `/api/hod/timetable/${ids.mainDraft2}/changes`, { date: monday, type: 'Cancelled', reason: 'Nope' }],
      ['POST', '/api/admin/academic/timetable/draft', slotPayload({
        day: 'FRIDAY', time: '08:00 AM - 09:00 AM', startTime: '08:00 AM', endTime: '09:00 AM', roomno: 'X9', section: 'X'
      })],
      ['PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft2}`, slotPayload({ remark: 'Nope' })],
      ['POST', '/api/timetable', slotPayload({
        day: 'FRIDAY', time: '08:00 AM - 09:00 AM', startTime: '08:00 AM', endTime: '09:00 AM', roomno: 'X9', section: 'X'
      })],
      ['DELETE', `/api/timetable/${ids.mainDraft2}`, undefined],
      ['POST', '/api/admin/acting-assignments', {
        identifier: 'FT1', role: 'hod', departmentId: 'CSE',
        until: new Date(Date.now() + 864e5).toISOString()
      }],
      ['PUT', '/api/hod/permissions', { departmentId: 'CSE', approve: false, publish: false }],
      ['POST', `/api/admin/timetable/${ids.mainDraft2}/changes`, { date: monday, type: 'Cancelled', reason: 'Nope' }]
    ];
    for (const token of [tokens.faculty, tokens.student]) {
      for (const [method, url, json] of requests) {
        const response = await call(method, url, { token, json });
        assert.equal(response.status, 403, `${method} ${url} => ${response.status} ${JSON.stringify(response.data)}`);
      }
    }
    assert.equal((await call('PUT', `/api/admin/academic/timetable/draft/${ids.mainDraft2}`, {
      token: tokens.hod, json: slotPayload({ remark: 'HOD admin write' })
    })).status, 403);
    assert.equal((await call('DELETE', `/api/timetable/${ids.mainDraft2}`, { token: tokens.hod })).status, 403);

    const mainStill = await Timetable.findById(ids.mainDraft2).lean();
    assert.equal(mainStill.status, 'Approved');
    assert.ok(mainStill.publishedAt);
  });

  test('TC23 Unapproved revision draft cannot replace the live published schedule or its history', async () => {
    const liveBefore = await Timetable.findById(ids.mainDraft1).lean();
    const revision = await draftSlot(tokens.admin, {
      ...slotPayload({ day: 'WEDNESDAY', time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM', roomno: '104', batch: 'BATCH-1' }),
      remark: 'Revision draft pending review'
    });
    assert.equal(revision.status, 201, JSON.stringify(revision.data));
    ids.revisionDraft = String(revision.data._id);
    assert.equal(revision.data.status, 'Pending');
    assert.equal(revision.data.publishedAt, null);

    const liveAfter = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(liveAfter.status, 'Approved');
    assert.ok(liveAfter.publishedAt);
    assert.equal(new Date(liveAfter.publishedAt).toISOString(), new Date(liveBefore.publishedAt).toISOString());
    assert.equal(liveAfter.publishedBy, 'HD-CSE');
    assert.equal(liveAfter.approvedBy, 'HD-CSE');
    assert.equal(new Date(liveAfter.approvedAt).toISOString(), new Date(liveBefore.approvedAt).toISOString());
    assert.equal(liveAfter.roomno, '101');

    assert.equal(await liveStudentSees(tokens.student, ids.revisionDraft), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.revisionDraft), false);
    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft1), true);
    assert.equal(await liveFacultySees(tokens.faculty, ids.mainDraft1), true);

    const adminList = await call('GET', '/api/timetable', { token: tokens.admin });
    assert.ok(containsId(adminList.data, ids.revisionDraft));
    const hodList = await call('GET', '/api/hod/timetable', { token: tokens.hod });
    assert.ok(containsId(hodList.data.slots, ids.revisionDraft));
    const adminById = adminList.data.find((row) => String(row._id) === ids.revisionDraft);
    assert.equal(adminById.status, 'Pending');

    assert.equal(await AuditLog.countDocuments({ action: 'timetable-approved', entityId: ids.mainDraft1 }), 1);
    assert.equal(await AuditLog.countDocuments({ action: 'timetable-published', entityId: ids.mainDraft1 }), 1);

    const removed = await call('DELETE', `/api/timetable/${ids.revisionDraft}`, { token: tokens.admin });
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.equal(await Timetable.exists({ _id: ids.revisionDraft }), null);
    const liveFinal = await Timetable.findById(ids.mainDraft1).lean();
    assert.equal(liveFinal.status, 'Approved');
    assert.ok(liveFinal.publishedAt);
    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft1), true);
  });

  test('TC24 Approved-unpublished publication preserves earlier approver and audits the actual publisher', async () => {
    const draft = await draftSlot(tokens.admin, {
      ...slotPayload({
        subjectId: 'OS-V1', day: 'TUESDAY', time: '10:00 AM - 11:00 AM',
        startTime: '10:00 AM', endTime: '11:00 AM', roomno: '203', batch: 'BATCH-1'
      }),
      remark: 'Awaiting HOD publication'
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.data));
    ids.handoverDraft = String(draft.data._id);

    const reviewed = await reviewSlot(tokens.hod, ids.handoverDraft, 'Approved');
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
    assert.equal(reviewed.data.approvedBy, 'HD-CSE');
    const approvedAt = new Date(reviewed.data.approvedAt).toISOString();

    const acting = await activeActingHodToken('FT-ACT');
    const published = await publishSlot(acting.token, ids.handoverDraft);
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.equal(published.data.status, 'Approved');
    assert.equal(published.data.approvedBy, 'HD-CSE');
    assert.equal(new Date(published.data.approvedAt).toISOString(), approvedAt);
    assert.equal(published.data.publishedBy, 'FT-ACT');
    assert.ok(published.data.publishedAt);

    const stored = await Timetable.findById(ids.handoverDraft).lean();
    assert.equal(stored.approvedBy, 'HD-CSE');
    assert.equal(new Date(stored.approvedAt).toISOString(), approvedAt);
    assert.equal(stored.publishedBy, 'FT-ACT');
    assert.ok(stored.publishedAt);

    const approvalAudits = await AuditLog.find({ action: 'timetable-approved', entityId: ids.handoverDraft }).lean();
    assert.equal(approvalAudits.length, 1);
    assert.equal(approvalAudits[0].actor, 'HD-CSE');
    assert.equal(approvalAudits[0].decisionBy, 'HD-CSE');
    assert.equal(approvalAudits[0].fromStatus, 'Pending');
    assert.equal(approvalAudits[0].toStatus, 'Approved');

    const publicationAudits = await AuditLog.find({ action: 'timetable-published', entityId: ids.handoverDraft }).lean();
    assert.equal(publicationAudits.length, 1);
    const audit = publicationAudits[0];
    assert.equal(audit.actor, 'FT-ACT');
    assert.equal(audit.decisionBy, 'FT-ACT');
    assert.equal(audit.role, 'hod');
    assert.equal(audit.actingRole, 'hod');
    assert.equal(audit.collegeId, 'MAIN');
    assert.equal(audit.entityType, 'Timetable');
    assert.equal(audit.fromStatus, 'Approved');
    assert.equal(audit.toStatus, 'Approved');
    assert.ok(String(audit.comment).includes('approved by HD-CSE'));
  });

  test('TC25 Valid Acting HOD can review, approve and publish with actual actor recorded', async () => {
    const acting = await activeActingHodToken('FT-ACT2');

    const combinedDraft = await draftSlot(tokens.admin, {
      ...slotPayload({
        day: 'WEDNESDAY', time: '10:00 AM - 11:00 AM', startTime: '10:00 AM', endTime: '11:00 AM',
        roomno: '204', batch: 'BATCH-1'
      }),
      remark: 'Combined approve and publish'
    });
    assert.equal(combinedDraft.status, 201, JSON.stringify(combinedDraft.data));
    ids.actingCombined = String(combinedDraft.data._id);

    const combinedPublished = await publishSlot(acting.token, ids.actingCombined);
    assert.equal(combinedPublished.status, 200, JSON.stringify(combinedPublished.data));
    assert.equal(combinedPublished.data.status, 'Approved');
    assert.equal(combinedPublished.data.approvedBy, 'FT-ACT2');
    assert.ok(combinedPublished.data.approvedAt);
    assert.equal(combinedPublished.data.publishedBy, 'FT-ACT2');
    assert.ok(combinedPublished.data.publishedAt);

    const combinedApprovals = await AuditLog.find({ action: 'timetable-approved', entityId: ids.actingCombined }).lean();
    assert.equal(combinedApprovals.length, 1);
    assert.equal(combinedApprovals[0].actor, 'FT-ACT2');
    assert.equal(combinedApprovals[0].decisionBy, 'FT-ACT2');
    assert.equal(combinedApprovals[0].role, 'hod');
    assert.equal(combinedApprovals[0].collegeId, 'MAIN');
    assert.equal(combinedApprovals[0].fromStatus, 'Pending');
    assert.equal(combinedApprovals[0].toStatus, 'Approved');
    const combinedPublishes = await AuditLog.find({ action: 'timetable-published', entityId: ids.actingCombined }).lean();
    assert.equal(combinedPublishes.length, 1);
    assert.equal(combinedPublishes[0].actor, 'FT-ACT2');
    assert.equal(combinedPublishes[0].decisionBy, 'FT-ACT2');
    assert.equal(combinedPublishes[0].role, 'hod');
    assert.equal(combinedPublishes[0].collegeId, 'MAIN');
    assert.equal(combinedPublishes[0].fromStatus, 'Pending');
    assert.equal(combinedPublishes[0].toStatus, 'Approved');
    assert.ok(String(combinedPublishes[0].comment).includes('published by FT-ACT2'));

    const reviewedDraft = await draftSlot(tokens.admin, {
      ...slotPayload({
        subjectId: 'OS-V1', day: 'WEDNESDAY', time: '11:00 AM - 12:00 PM',
        startTime: '11:00 AM', endTime: '12:00 PM', roomno: '205', batch: 'BATCH-1'
      }),
      remark: 'Sequential acting review and publish'
    });
    assert.equal(reviewedDraft.status, 201, JSON.stringify(reviewedDraft.data));
    ids.actingReviewed = String(reviewedDraft.data._id);

    const reviewed = await reviewSlot(acting.token, ids.actingReviewed, 'Approved');
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
    assert.equal(reviewed.data.status, 'Approved');
    assert.equal(reviewed.data.approvedBy, 'FT-ACT2');
    assert.ok(reviewed.data.approvedAt);
    assert.ok(!reviewed.data.publishedAt);
    assert.equal(reviewed.data.publishedBy, '');
    const approvedAt = new Date(reviewed.data.approvedAt).toISOString();

    const published = await publishSlot(acting.token, ids.actingReviewed);
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.equal(published.data.approvedBy, 'FT-ACT2');
    assert.equal(new Date(published.data.approvedAt).toISOString(), approvedAt);
    assert.equal(published.data.publishedBy, 'FT-ACT2');
    assert.ok(published.data.publishedAt);

    const sequentialApproval = await AuditLog.findOne({
      action: 'timetable-approved', entityId: ids.actingReviewed
    }).lean();
    assert.ok(sequentialApproval);
    assert.equal(sequentialApproval.actor, 'FT-ACT2');
    assert.equal(sequentialApproval.decisionBy, 'FT-ACT2');
    assert.equal(sequentialApproval.fromStatus, 'Pending');
    assert.equal(sequentialApproval.toStatus, 'Approved');
    const sequentialPublish = await AuditLog.findOne({
      action: 'timetable-published', entityId: ids.actingReviewed
    }).lean();
    assert.ok(sequentialPublish);
    assert.equal(sequentialPublish.actor, 'FT-ACT2');
    assert.equal(sequentialPublish.decisionBy, 'FT-ACT2');
    assert.equal(sequentialPublish.fromStatus, 'Approved');
    assert.equal(sequentialPublish.toStatus, 'Approved');
  });

  test('TC26 Expired Acting HOD authorization is denied and cannot approve or publish', async () => {
    const acting = await activeActingHodToken('FT-EXPA');
    const beforeExpiry = await call('GET', '/api/hod/timetable', { token: acting.token });
    assert.equal(beforeExpiry.status, 200, JSON.stringify(beforeExpiry.data));

    const past = new Date(Date.now() - 864e5);
    await ActingAssignment.updateOne({ _id: acting.assignmentId }, { $set: { until: past, status: 'Expired' } });
    await RoleAssignment.updateMany(
      { appointmentRef: acting.reference, identifier: 'FT-EXPA', role: 'hod' },
      { $set: { endDate: past } }
    );

    const afterExpiry = await call('GET', '/api/hod/timetable', { token: acting.token });
    assert.equal(afterExpiry.status, 403, JSON.stringify(afterExpiry.data));

    const expDraft = await draftSlot(tokens.admin, {
      ...slotPayload({
        subjectId: 'OS-V1', day: 'THURSDAY', time: '10:00 AM - 11:00 AM',
        startTime: '10:00 AM', endTime: '11:00 AM', roomno: '206', batch: 'BATCH-1'
      }),
      remark: 'Expired acting test'
    });
    assert.equal(expDraft.status, 201, JSON.stringify(expDraft.data));
    ids.expDraft = String(expDraft.data._id);
    assert.equal((await reviewSlot(acting.token, ids.expDraft, 'Approved')).status, 403);
    assert.equal((await publishSlot(acting.token, ids.expDraft)).status, 403);
    const untouched = await Timetable.findById(ids.expDraft).lean();
    assert.equal(untouched.status, 'Pending');
    assert.ok(!untouched.publishedAt);
    assert.equal(untouched.approvedBy, '');
    assert.equal((await call('DELETE', `/api/timetable/${ids.expDraft}`, { token: tokens.admin })).status, 200);

    const future = new Date(Date.now() + 2 * 864e5).toISOString();
    const expiringBeforeAccept = await call('POST', '/api/admin/acting-assignments', {
      token: tokens.admin,
      json: {
        identifier: 'FT-EXP', name: 'Expired Before Accept Faculty', role: 'hod',
        departmentId: 'CSE', from: new Date().toISOString(), until: future,
        reason: 'Expired assignment test'
      }
    });
    assert.equal(expiringBeforeAccept.status, 201, JSON.stringify(expiringBeforeAccept.data));
    const expId = String(expiringBeforeAccept.data._id);
    assert.equal((await call('PUT', `/api/admin/acting-assignments/${expId}/decision`, {
      token: tokens.admin, json: { decision: 'Approved' }
    })).status, 200);
    await ActingAssignment.updateOne({ _id: expId }, { $set: { until: past } });
    const expFacultyToken = await login('faculty', 'FT-EXP');
    const expiredAccept = await call('POST', `/api/acting-assignments/${expId}/accept`, {
      token: expFacultyToken
    });
    assert.equal(expiredAccept.status, 410, JSON.stringify(expiredAccept.data));
    const expStored = await ActingAssignment.findById(expId).lean();
    assert.equal(expStored.status, 'Expired');
    const expRelogin = await login('faculty', 'FT-EXP');
    const expActivate = await call('POST', '/api/auth/active-role', {
      token: expRelogin, json: { role: 'hod' }
    });
    assert.equal(expActivate.status, 403, JSON.stringify(expActivate.data));
    assert.equal((await call('GET', '/api/hod/timetable', { token: expRelogin })).status, 403);
  });

  test('TC27 Revoked Acting HOD token is denied immediately and cannot regain HOD role', async () => {
    const acting = await activeActingHodToken('FT-REV');
    const beforeRevoke = await call('GET', '/api/hod/timetable', { token: acting.token });
    assert.equal(beforeRevoke.status, 200, JSON.stringify(beforeRevoke.data));

    const revoked = await call('PUT', `/api/admin/acting-assignments/${acting.assignmentId}/decision`, {
      token: tokens.admin,
      json: { decision: 'Revoked' }
    });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
    assert.equal(revoked.data.status, 'Revoked');
    const closedRole = await RoleAssignment.findOne({ identifier: 'FT-REV', role: 'hod' }).lean();
    assert.ok(closedRole);
    assert.equal(closedRole.status, 'Revoked');

    const oldTokenAccess = await call('GET', '/api/hod/timetable', { token: acting.token });
    assert.equal(oldTokenAccess.status, 403, JSON.stringify(oldTokenAccess.data));
    assert.equal((await publishSlot(acting.token, ids.mainDraft1)).status, 403);

    const facultyRelogin = await login('faculty', 'FT-REV');
    const reactivate = await call('POST', '/api/auth/active-role', {
      token: facultyRelogin, json: { role: 'hod' }
    });
    assert.equal(reactivate.status, 403, JSON.stringify(reactivate.data));
    assert.equal((await call('GET', '/api/hod/timetable', { token: facultyRelogin })).status, 403);
    assert.equal((await call('GET', '/api/timetable/faculty', { token: facultyRelogin })).status, 200);
  });

  test('TC28 HodPermission settings allow or deny approve/publish independently for the department', async () => {
    const draft = await draftSlot(tokens.admin, {
      semesterId: 'RESTD-S3', courseId: 'RESTD', subjectId: 'REST-V1',
      day: 'FRIDAY', time: '09:00 AM - 10:00 AM', startTime: '09:00 AM', endTime: '10:00 AM',
      roomno: 'R-101', section: 'A', classType: 'Lecture', remark: 'Restricted permission test'
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.data));
    ids.restDraft = String(draft.data._id);
    assert.equal(draft.data.collegeId, 'MAIN');

    const hodView = await call('GET', '/api/hod/timetable', { token: tokens.hodRest });
    assert.equal(hodView.status, 200, JSON.stringify(hodView.data));
    assert.ok(containsId(hodView.data.slots, ids.restDraft));

    const deniedReview = await reviewSlot(tokens.hodRest, ids.restDraft, 'Approved');
    assert.equal(deniedReview.status, 403, JSON.stringify(deniedReview.data));
    const deniedPublish = await publishSlot(tokens.hodRest, ids.restDraft);
    assert.equal(deniedPublish.status, 403, JSON.stringify(deniedPublish.data));
    let stored = await Timetable.findById(ids.restDraft).lean();
    assert.equal(stored.status, 'Pending');
    assert.ok(!stored.publishedAt);

    const approveOnly = await call('PUT', '/api/hod/permissions', {
      token: tokens.admin,
      json: { departmentId: 'RESTD', view: true, approve: true, publish: false }
    });
    assert.equal(approveOnly.status, 200, JSON.stringify(approveOnly.data));
    assert.equal(approveOnly.data.approve, true);
    assert.equal(approveOnly.data.publish, false);

    const allowedReview = await reviewSlot(tokens.hodRest, ids.restDraft, 'Approved');
    assert.equal(allowedReview.status, 200, JSON.stringify(allowedReview.data));
    assert.equal(allowedReview.data.status, 'Approved');
    assert.equal(allowedReview.data.approvedBy, 'HD-REST');
    assert.ok(allowedReview.data.approvedAt);
    assert.ok(!allowedReview.data.publishedAt);
    const stillDeniedPublish = await publishSlot(tokens.hodRest, ids.restDraft);
    assert.equal(stillDeniedPublish.status, 403, JSON.stringify(stillDeniedPublish.data));
    stored = await Timetable.findById(ids.restDraft).lean();
    assert.equal(stored.status, 'Approved');
    assert.ok(!stored.publishedAt);

    const allowPublish = await call('PUT', '/api/hod/permissions', {
      token: tokens.admin,
      json: { departmentId: 'RESTD', view: true, approve: true, publish: true }
    });
    assert.equal(allowPublish.status, 200, JSON.stringify(allowPublish.data));
    assert.equal(allowPublish.data.publish, true);
    const published = await publishSlot(tokens.hodRest, ids.restDraft);
    assert.equal(published.status, 200, JSON.stringify(published.data));
    assert.equal(published.data.status, 'Approved');
    assert.equal(published.data.approvedBy, 'HD-REST');
    assert.equal(published.data.publishedBy, 'HD-REST');
    assert.ok(published.data.publishedAt);
    stored = await Timetable.findById(ids.restDraft).lean();
    assert.equal(stored.publishedBy, 'HD-REST');
    const publishAudit = await AuditLog.findOne({
      action: 'timetable-published', entityId: ids.restDraft
    }).lean();
    assert.ok(publishAudit);
    assert.equal(publishAudit.actor, 'HD-REST');
    assert.equal(publishAudit.decisionBy, 'HD-REST');
  });

  test('TC29 Workflow lifecycle writes decision-authority audit records and exposes them in the audit trail', async () => {
    const pending = await draftSlot(tokens.admin, {
      ...slotPayload({
        subjectId: 'OS-V1', day: 'THURSDAY', time: '09:00 AM - 10:00 AM',
        startTime: '09:00 AM', endTime: '10:00 AM', roomno: '207', batch: 'BATCH-1'
      }),
      remark: 'Pending visibility fixture'
    });
    assert.equal(pending.status, 201, JSON.stringify(pending.data));
    ids.pendingVisibleDraft = String(pending.data._id);
    const returned = await reviewSlot(tokens.hod, ids.pendingVisibleDraft, 'Pending', 'Please add room details');
    assert.equal(returned.status, 200, JSON.stringify(returned.data));
    assert.equal(returned.data.status, 'Pending');
    assert.equal(returned.data.approvedBy, '');
    assert.equal(returned.data.approvedAt, null);
    assert.equal(returned.data.publishedBy, '');
    assert.equal(returned.data.publishedAt, null);
    assert.equal(returned.data.remark, 'Please add room details');

    const mainDraft1DraftAudits = await AuditLog.find({ action: 'timetable-draft', entityId: ids.mainDraft1 }).lean();
    assert.ok(mainDraft1DraftAudits.length >= 2, 'create and edit each audited');
    for (const audit of mainDraft1DraftAudits) {
      assert.equal(audit.actor, 'ADM-MAIN');
      assert.equal(audit.role, 'admin');
      assert.equal(audit.collegeId, 'MAIN');
      assert.equal(audit.entityType, 'Timetable');
      assert.equal(audit.toStatus, 'Pending');
    }
    const mainDraft2DraftAudits = await AuditLog.find({ action: 'timetable-draft', entityId: ids.mainDraft2 }).lean();
    assert.ok(mainDraft2DraftAudits.length >= 2, 'initial draft + reject correction audited');

    const approvedAudit = await AuditLog.findOne({ action: 'timetable-approved', entityId: ids.mainDraft1 }).lean();
    assert.ok(approvedAudit);
    assert.equal(approvedAudit.actor, 'HD-CSE');
    assert.equal(approvedAudit.decisionBy, 'HD-CSE');
    assert.equal(approvedAudit.role, 'hod');
    assert.equal(approvedAudit.collegeId, 'MAIN');
    assert.equal(approvedAudit.fromStatus, 'Pending');
    assert.equal(approvedAudit.toStatus, 'Approved');
    const publishedAudit = await AuditLog.findOne({ action: 'timetable-published', entityId: ids.mainDraft1 }).lean();
    assert.ok(publishedAudit);
    assert.equal(publishedAudit.actor, 'HD-CSE');
    assert.equal(publishedAudit.decisionBy, 'HD-CSE');
    assert.equal(publishedAudit.enteredBy, 'HD-CSE');
    assert.equal(publishedAudit.role, 'hod');
    assert.equal(publishedAudit.collegeId, 'MAIN');
    assert.equal(publishedAudit.fromStatus, 'Approved');
    assert.equal(publishedAudit.toStatus, 'Approved');

    const rejectedAudit = await AuditLog.findOne({ action: 'timetable-rejected', entityId: ids.mainDraft2 }).lean();
    assert.ok(rejectedAudit);
    assert.equal(rejectedAudit.actor, 'HD-CSE');
    assert.equal(rejectedAudit.decisionBy, 'HD-CSE');
    assert.equal(rejectedAudit.fromStatus, 'Pending');
    assert.equal(rejectedAudit.toStatus, 'Rejected');
    assert.equal(rejectedAudit.comment, 'Wrong room allocation');
    assert.equal(await AuditLog.countDocuments({ action: 'timetable-approved', entityId: ids.mainDraft2 }), 1);
    assert.equal(await AuditLog.countDocuments({ action: 'timetable-published', entityId: ids.mainDraft2 }), 1);

    const returnedAudit = await AuditLog.findOne({ action: 'timetable-returned', entityId: ids.pendingVisibleDraft }).lean();
    assert.ok(returnedAudit);
    assert.equal(returnedAudit.actor, 'HD-CSE');
    assert.equal(returnedAudit.decisionBy, 'HD-CSE');
    assert.equal(returnedAudit.fromStatus, 'Pending');
    assert.equal(returnedAudit.toStatus, 'Pending');
    assert.equal(returnedAudit.comment, 'Please add room details');
    assert.equal(returnedAudit.collegeId, 'MAIN');
    assert.ok(await AuditLog.exists({ action: 'timetable-draft', entityId: ids.revisionDraft }));

    const trail = await call('GET', '/api/admin/audit?limit=500', { token: tokens.admin });
    assert.equal(trail.status, 200, JSON.stringify(trail.data));
    const trailPublished = trail.data.find((row) =>
      row.action === 'timetable-published' && String(row.entityId) === ids.mainDraft1
    );
    assert.ok(trailPublished);
    assert.equal(trailPublished.decisionAuthority, 'HD-CSE');
    assert.equal(trailPublished.enteredBy, 'HD-CSE');
  });

  test('TC30 Visibility is enforced consistently by generic and dedicated APIs for status, placement, electives and allocations', async () => {
    const now = new Date();
    const baseSlot = {
      semesterId: 'CSE-S3', courseId: 'CSE', collegeId: 'MAIN', classType: 'Lecture',
      remark: 'TC30 visibility fixture', createdBy: 'ADM-MAIN',
      status: 'Approved', approvedBy: 'HD-CSE', approvedAt: now,
      publishedBy: 'HD-CSE', publishedAt: now
    };
    const seed = async (overrides) => String((await Timetable.create({ ...baseSlot, ...overrides }))._id);

    await Subject.create({
      subjectId: 'NOALLOC-V1', name: 'Unallocated Subject', semesterId: 'CSE-S3', type: 'Theory', credits: 3
    });

    const pendingDbms = await seed({
      subjectId: 'DBMS-V1', section: 'A', day: 'FRIDAY', time: '05:00 PM - 06:00 PM',
      roomno: '326', status: 'Pending', approvedBy: '', approvedAt: null,
      publishedBy: '', publishedAt: null
    });
    const approvedUnpublished = await seed({
      subjectId: 'DBMS-V1', section: 'A', day: 'FRIDAY', time: '02:00 PM - 03:00 PM',
      roomno: '310', status: 'Approved', publishedBy: '', publishedAt: null
    });
    const pendingWithPublishedAt = await seed({
      subjectId: 'DBMS-V1', section: 'A', day: 'FRIDAY', time: '03:00 PM - 04:00 PM',
      roomno: '311', status: 'Pending', approvedBy: '', approvedAt: null,
      publishedBy: 'FAKE-PUBLISHER', publishedAt: now
    });
    const rejectedWithPublishedAt = await seed({
      subjectId: 'DBMS-V1', section: 'A', day: 'FRIDAY', time: '04:00 PM - 05:00 PM',
      roomno: '312', status: 'Rejected', approvedBy: '', approvedAt: null,
      publishedBy: 'FAKE-PUBLISHER', publishedAt: now, remark: 'Rejected must stay hidden'
    });

    // Status gating: only Approved + publishedAt goes live in either API.
    assert.equal(await liveStudentSees(tokens.student, pendingDbms), false);
    assert.equal(await liveFacultySees(tokens.faculty, pendingDbms), false);
    assert.equal(await liveStudentSees(tokens.student, approvedUnpublished), false);
    assert.equal(await liveFacultySees(tokens.faculty, approvedUnpublished), false);
    assert.equal(await liveStudentSees(tokens.student, pendingWithPublishedAt), false);
    assert.equal(await liveFacultySees(tokens.faculty, pendingWithPublishedAt), false);
    assert.equal(await liveStudentSees(tokens.student, rejectedWithPublishedAt), false);
    assert.equal(await liveFacultySees(tokens.faculty, rejectedWithPublishedAt), false);
    assert.equal(await liveStudentSees(tokens.student, ids.pendingVisibleDraft), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.pendingVisibleDraft), false);
    assert.equal(await liveStudentSees(tokens.student, ids.mainDraft1), true);
    assert.equal(await liveFacultySees(tokens.faculty, ids.mainDraft1), true);

    // Placement: section, lab group, batch and programme.
    const sectionB = await seed({
      subjectId: 'DBMS-V1', section: 'B', day: 'SATURDAY', time: '09:00 AM - 10:00 AM', roomno: '313'
    });
    assert.equal(await liveStudentSees(tokens.studentB, sectionB), true);
    assert.equal(await liveStudentSees(tokens.student, sectionB), false);
    assert.equal(await liveStudentSees(tokens.studentA2, sectionB), false);
    assert.equal(await liveFacultySees(tokens.faculty, sectionB), false, 'Section A allocation must not see Section B');

    const labA2 = await seed({
      subjectId: 'LAB-V1', section: 'A', labGroup: 'A2', day: 'SATURDAY',
      time: '10:00 AM - 11:00 AM', roomno: '314', classType: 'Lab'
    });
    const labA1 = await seed({
      subjectId: 'LAB-V1', section: 'A', labGroup: 'A1', day: 'SATURDAY',
      time: '11:00 AM - 12:00 PM', roomno: '315', classType: 'Lab'
    });
    assert.equal(await liveStudentSees(tokens.studentA2, labA2), true);
    assert.equal(await liveStudentSees(tokens.student, labA2), false);
    assert.equal(await liveStudentSees(tokens.student, labA1), true);
    assert.equal(await liveStudentSees(tokens.studentA2, labA1), false);
    assert.equal(await liveFacultySees(tokens.faculty, labA2), true, 'Approved Lab allocation for A2 is visible');
    assert.equal(await liveFacultySees(tokens.faculty, labA1), false, 'Approved A2 Lab allocation must not cover A1');

    const batchMatch = await seed({
      subjectId: 'DBMS-V1', section: 'A', batch: 'BATCH-1', day: 'SUNDAY',
      time: '09:00 AM - 10:00 AM', roomno: '316'
    });
    const batchMismatch = await seed({
      subjectId: 'DBMS-V1', section: 'A', batch: 'BATCH-2', day: 'SUNDAY',
      time: '10:00 AM - 11:00 AM', roomno: '317'
    });
    assert.equal(await liveStudentSees(tokens.student, batchMatch), true);
    assert.equal(await liveStudentSees(tokens.student, batchMismatch), false);

    const programmeMatch = await seed({
      subjectId: 'DBMS-V1', section: 'A', programmeId: 'PROG-1', day: 'SUNDAY',
      time: '11:00 AM - 12:00 PM', roomno: '318'
    });
    const programmeMismatch = await seed({
      subjectId: 'DBMS-V1', section: 'A', programmeId: 'PROG-2', day: 'SUNDAY',
      time: '12:00 PM - 01:00 PM', roomno: '319'
    });
    assert.equal(await liveStudentSees(tokens.student, programmeMatch), true);
    assert.equal(await liveStudentSees(tokens.student, programmeMismatch), false);

    // Electives are visible only against the student's approved registration.
    const electiveOne = await seed({
      subjectId: 'ELEC-V1', section: 'A', day: 'MONDAY', time: '11:00 AM - 12:00 PM', roomno: '320'
    });
    const electiveTwo = await seed({
      subjectId: 'ELEC-V2', section: 'A', day: 'MONDAY', time: '12:00 PM - 01:00 PM', roomno: '321'
    });
    assert.equal(await liveStudentSees(tokens.student, electiveOne), true);
    assert.equal(await liveStudentSees(tokens.student, electiveTwo), false);
    assert.equal(await liveStudentSees(tokens.studentA2, electiveOne), false, 'Pending elective registration must not expose the class');
    assert.equal(await liveStudentSees(tokens.studentA2, electiveTwo), true);

    // Semester and college isolation plus approved teaching-allocation scope.
    const otherSemester = await seed({
      semesterId: 'ECE-S3', courseId: 'ECE', subjectId: 'ECE-V1', section: 'A',
      day: 'MONDAY', time: '02:00 PM - 03:00 PM', roomno: '322'
    });
    assert.equal(await liveStudentSees(tokens.student, otherSemester), false);
    assert.equal(await liveFacultySees(tokens.faculty, otherSemester), false);

    const crossCollegeMainSemester = await seed({
      collegeId: 'COL-A', semesterId: 'CSE-S3', courseId: 'CSE', subjectId: 'DBMS-V1',
      section: 'A', day: 'TUESDAY', time: '02:00 PM - 03:00 PM', roomno: '323'
    });
    const crossCollegeForA = await seed({
      collegeId: 'MAIN', semesterId: 'CSEA-S3', courseId: 'CSEA', subjectId: 'DBA-V1',
      section: 'A', day: 'TUESDAY', time: '03:00 PM - 04:00 PM', roomno: '324'
    });
    assert.equal(await liveStudentSees(tokens.student, crossCollegeMainSemester), false);
    assert.equal(await liveFacultySees(tokens.faculty, crossCollegeMainSemester), false);
    assert.equal(await liveStudentSees(tokens.studentColA, crossCollegeForA), false);
    assert.equal(await liveStudentSees(tokens.studentColA, crossCollegeMainSemester), false);
    assert.equal(await liveStudentSees(tokens.student, crossCollegeForA), false);

    const unallocatedSlot = await seed({
      subjectId: 'NOALLOC-V1', section: 'A', day: 'TUESDAY', time: '04:00 PM - 05:00 PM', roomno: '325'
    });
    assert.equal(await liveStudentSees(tokens.student, unallocatedSlot), true);
    assert.equal(await liveFacultySees(tokens.faculty, unallocatedSlot), false, 'Unallocated subject must be hidden from Faculty');

    // Published OS slots exist for MAIN, but FT1 has only a Pending OS allocation.
    // actingCombined is DBMS-V1, which FT1 does have an approved allocation for.
    assert.equal(await liveFacultySees(tokens.faculty, ids.handoverDraft), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.actingReviewed), false);
    assert.equal(await liveFacultySees(tokens.faculty, ids.actingCombined), true);

    // A student cannot widen their semester with a query parameter in either API.
    const genericWidened = await call('GET', '/api/timetable?semesterId=ECE-S3', { token: tokens.student });
    assert.equal(genericWidened.status, 200, JSON.stringify(genericWidened.data));
    assert.equal(containsId(genericWidened.data, otherSemester), false);
    assert.equal(containsId(genericWidened.data, crossCollegeMainSemester), false);
    const dedicatedWidened = await call('GET', '/api/student/timetable?semesterId=ECE-S3', { token: tokens.student });
    assert.equal(dedicatedWidened.status, 200, JSON.stringify(dedicatedWidened.data));
    assert.equal(containsId(dedicatedWidened.data.weekly || [], otherSemester), false);
    assert.equal(containsId(dedicatedWidened.data.sessions || [], otherSemester), false);

    // Dedicated subject overview follows the same visibility and elective rules.
    const studentOneSubjects = await call('GET', '/api/student/subjects', { token: tokens.student });
    assert.equal(studentOneSubjects.status, 200, JSON.stringify(studentOneSubjects.data));
    const dbmsOne = studentOneSubjects.data.subjects.find((subject) => subject.subjectId === 'DBMS-V1');
    assert.ok(dbmsOne);
    const dbmsRooms = dbmsOne.sessions.map((session) => session.room);
    assert.ok(dbmsRooms.includes('101'), 'published main slot is visible');
    assert.ok(dbmsRooms.includes('316'), 'matching batch slot is visible');
    assert.ok(dbmsRooms.includes('318'), 'matching programme slot is visible');
    for (const hiddenRoom of ['310', '311', '312', '317', '319']) {
      assert.equal(dbmsRooms.includes(hiddenRoom), false, `hidden DBMS room ${hiddenRoom} must not appear`);
    }
    const electiveOneSubject = studentOneSubjects.data.subjects.find((subject) => subject.subjectId === 'ELEC-V1');
    assert.ok(electiveOneSubject);
    assert.ok(electiveOneSubject.sessions.some((session) => session.room === '320'));
    assert.equal(studentOneSubjects.data.subjects.some((subject) => subject.subjectId === 'ELEC-V2'), false);

    const studentTwoSubjects = await call('GET', '/api/student/subjects', { token: tokens.studentA2 });
    assert.equal(studentTwoSubjects.status, 200, JSON.stringify(studentTwoSubjects.data));
    const electiveTwoSubject = studentTwoSubjects.data.subjects.find((subject) => subject.subjectId === 'ELEC-V2');
    assert.ok(electiveTwoSubject);
    assert.ok(electiveTwoSubject.sessions.some((session) => session.room === '321'));
    assert.equal(studentTwoSubjects.data.subjects.some((subject) => subject.subjectId === 'ELEC-V1'), false);

    // Aggregate Admin dashboard timetable counts stay inside each college too.
    const slotsFor = (college) => Timetable.countDocuments(
      college === 'MAIN' ? { collegeId: { $in: ['MAIN', '', null] } } : { collegeId: college }
    );
    for (const [token, college] of [[tokens.admin, 'MAIN'], [tokens.adminA, 'COL-A'], [tokens.adminB, 'COL-B']]) {
      const dashboard = await call('GET', '/api/dashboard/admin', { token });
      assert.equal(dashboard.status, 200, JSON.stringify(dashboard.data));
      assert.equal(dashboard.data.stats.slots, await slotsFor(college), `${college} slot count must be isolated`);
    }
  });
});

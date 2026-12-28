// Step 04.8 end-to-end timetable regression.
//  E1  Workload calculation example from the Step 04.8 specification:
//      Faculty A has 10 classes in the period: 6 delivered, 2 cancelled,
//      1 taken (and delivered) by substitute B, 1 still pending.
//      Expected: A 6 delivered hours, B 1 hour, 7 delivered hours in total,
//      2 cancelled, 1 pending. Verified via the API and by parsing the
//      CSV, XLSX and PDF exports (not only HTTP 200).
//  E2  The workload summary honours the subject filter (audit finding 9).
//  E3  Dean timetable oversight: conflict counts computed (not read from a
//      missing field), date filters compare real dates, faculty filter applied,
//      filter lists scoped to the dean's school (audit findings 4-6).
//  E4  Legacy HOD change list/undo only handles effective changes (finding 3).
//  E5  Acting HOD/Dean lifecycle reachable end to end: admin list, approve,
//      appointee list, accept (finding 1).
//  E6  Attendance-correction notifications link to routes that exist (finding 8).
// Isolated database: dms_tte2e048_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Hod = await model('Hod');
const Dean = await model('Dean');
const Faculty = await model('Faculty');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const HodPermission = await model('HodPermission');
const DeanPermission = await model('DeanPermission');
const Timetable = await model('Timetable');
const TimetableChange = await model('TimetableChange');
const TeachingAllocation = await model('TeachingAllocation');
const Attendance = await model('Attendance');
const AttendanceSession = await model('AttendanceSession');
const Notification = await model('Notification');
const ActingAssignment = await model('ActingAssignment');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_tte2e048_${process.pid}_${Date.now()}`;
let server;
let base;
const tokens = {};
const ids = {};

const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const ymdUTC = (d) => d.toISOString().slice(0, 10);
const todayKey = ymdUTC(new Date());
const dayKey = (offset) => ymdUTC(new Date(Date.parse(`${todayKey}T00:00:00Z`) + offset * 86400000));
const weekdayOf = (key) => DAYS[new Date(`${key}T00:00:00Z`).getUTCDay()];
// Period: 10 consecutive days ending today -> exactly one DBMS class per day.
const PERIOD = Array.from({ length: 10 }, (_, i) => dayKey(i - 9));
const FROM = PERIOD[0];
const TO = PERIOD[9];

async function call(method, url, { token, json, raw = false } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(base + url, { method, headers, body });
  const buffer = Buffer.from(await res.arrayBuffer());
  const text = buffer.toString('utf8');
  let data;
  if (!raw) { try { data = JSON.parse(text); } catch { data = text; } }
  return { status: res.status, data, text, buffer, headers: res.headers };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${res.text}`);
  return res.data.token;
}

const qs = (query) => new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '')).toString();
const report = (token, type, query = {}) => call('GET', `/api/step047/reports/${type}?${qs(query)}`, { token });
const exportReport = (token, type, query, format) =>
  call('GET', `/api/step047/reports/${type}/export?${qs({ ...query, format })}`, { token, raw: true });

// ---- Export parsers (content, not just status) ----
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ''));
}

// Minimal reader for the stored (uncompressed) ZIP the XLSX writer produces.
function unzipStored(buffer) {
  const files = {};
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.slice(offset + 30, offset + 30 + nameLength).toString('utf8');
    const start = offset + 30 + nameLength + extraLength;
    assert.equal(method, 0, `${name} expected stored entry`);
    files[name] = buffer.slice(start, start + size).toString('utf8');
    offset = start + size;
  }
  return files;
}

function xlsxRows(buffer) {
  const files = unzipStored(buffer);
  const sheetName = Object.keys(files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  assert.ok(sheetName, `worksheet missing; entries: ${Object.keys(files)}`);
  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return [...files[sheetName].matchAll(/<row r="\d+">(.*?)<\/row>/g)].map(([, rowXml]) =>
    [...rowXml.matchAll(/<c r="[A-Z]+\d+"([^>]*)>(.*?)<\/c>/g)].map(([, attrs, inner]) => {
      if (/t="inlineStr"/.test(attrs)) return unescape(inner.match(/<t[^>]*>(.*?)<\/t>/)?.[1] || '');
      const v = inner.match(/<v>(.*?)<\/v>/)?.[1];
      return /t="b"/.test(attrs) ? v === '1' : Number(v);
    }));
}

const pdfStrings = (buffer) => [...buffer.toString('latin1').matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)]
  .map(([, s]) => s.replace(/\\([()\\])/g, '$1'));

// Column lookup by header label so the assertions survive column reordering.
const byHeader = (rows, key) => {
  const [header, ...body] = rows;
  const keyIndex = header.indexOf(key);
  return (label, rowKey) => {
    const row = body.find((r) => r[keyIndex] === rowKey);
    assert.ok(row, `row ${rowKey} missing`);
    const i = header.indexOf(label);
    assert.ok(i >= 0, `column ${label} missing in ${header}`);
    return row[i];
  };
};

const span = (startTime, endTime) => ({ startTime, endTime, time: `${startTime} - ${endTime}` });

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Promise.all([Timetable.init(), TimetableChange.init(), TeachingAllocation.init(), AttendanceSession.init(), Attendance.init()]);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global', attendanceLockDays: 30, minAttendance: 75 });
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'ECE', name: 'Electronics', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS College B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'ECE-S3', name: 'S3', courseId: 'ECE' },
    { semesterId: 'CSEB-S3', name: 'S3', courseId: 'CSEB' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Databases', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'OS', name: 'Operating Systems', semesterId: 'CSE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'SIG', name: 'Signals', semesterId: 'ECE-S3', type: 'Theory', credits: 4 },
    { subjectId: 'DBB', name: 'OTHERCOLLEGE Databases', semesterId: 'CSEB-S3', type: 'Theory', credits: 4 }
  ]);
  await Admin.create([{ username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' }]);
  await Hod.create([{ hodId: 'HD-CSE', name: 'Hod CSE', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN' }]);
  await Dean.create([{ deanId: 'DN-ENG', name: 'Dean ENG', password, schoolId: 'ENG', collegeId: 'MAIN' }]);
  await Faculty.create([
    { facultyId: 'FA', name: 'Faculty A', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' },
    { facultyId: 'FB', name: 'Faculty B', password, departmentId: 'CSE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' },
    { facultyId: 'FD', name: 'Faculty D', password, departmentId: 'ECE', schoolId: 'ENG', collegeId: 'MAIN', accountStatus: 'Active' }
  ]);
  await Student.create([
    { rollno: 'S1', name: 'Student One', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' }
  ]);
  await HodPermission.create([{ departmentId: 'CSE', view: true, assign: true, approve: true, publish: true, export: true }]);
  await DeanPermission.create([{ schoolId: 'ENG', view: true, review: true, approve: true, export: true }]);

  const identity = (facultyId) => ['MAIN', 'ENG', 'CSE', '', '', 'CSE-S3', 'A', '', 'DBMS', facultyId, 'THEORY'];
  for (const facultyId of ['FA', 'FB']) {
    await TeachingAllocation.create({
      facultyId, facultyName: facultyId, courseId: 'CSE', collegeId: 'MAIN', schoolId: 'ENG', semesterId: 'CSE-S3',
      subjectId: 'DBMS', subjectName: 'Databases', section: 'A', labGroup: '', batch: '', status: 'Approved',
      startDate: new Date('2020-01-01'), endDate: null, approvedBy: 'HD-CSE', approvedAt: new Date(),
      teachingComponent: 'Theory', identityCore: identity(facultyId).join('|'), identityKey: [...identity(facultyId), '2020-01-01'].join('|')
    });
  }

  // One published 09:00-10:00 DBMS class for Faculty A on every weekday.
  ids.slotByDay = {};
  for (const day of DAYS) {
    const slot = await Timetable.create({
      semesterId: 'CSE-S3', courseId: 'CSE', collegeId: 'MAIN', subjectId: 'DBMS', day, ...span('09:00', '10:00'),
      roomno: `R-${day}`, section: 'A', classType: 'Lecture', facultyId: 'FA', status: 'Approved', remark: '',
      approvedBy: 'HD-CSE', approvedAt: new Date(), publishedBy: 'HD-CSE', publishedAt: new Date(), createdBy: 'fixture'
    });
    ids.slotByDay[day] = slot;
  }
  const slotFor = (key) => ids.slotByDay[weekdayOf(key)];
  const original = (slot) => ({
    day: slot.day, time: slot.time, startTime: slot.startTime, endTime: slot.endTime, roomno: slot.roomno,
    facultyId: 'FA', facultyName: 'Faculty A', subjectId: 'DBMS', section: 'A', labGroup: '', batch: '', classType: 'Lecture'
  });
  const session = (key, facultyId) => AttendanceSession.create({
    subjectId: 'DBMS', semesterId: 'CSE-S3', collegeId: 'MAIN', courseId: 'CSE', section: 'A', facultyId,
    attendanceDate: new Date(`${key}T00:00:00Z`), status: 'Submitted', version: 1,
    slotId: String(slotFor(key)._id), occurrenceKey: `${slotFor(key)._id}|${key}`
  });
  // PERIOD[0..5] delivered by A.
  ids.deliveredSessions = [];
  for (const key of PERIOD.slice(0, 6)) ids.deliveredSessions.push(await session(key, 'FA'));
  // PERIOD[6..7] cancelled (approved changes).
  for (const key of PERIOD.slice(6, 8)) {
    const slot = slotFor(key);
    await TimetableChange.create({
      slotId: slot._id, occurrenceKey: `${slot._id}|${key}`, activeKey: `occ:${slot._id}|${key}`, collegeId: 'MAIN', courseId: 'CSE',
      semesterId: 'CSE-S3', date: key, type: 'Cancelled', status: 'Approved', active: true, original: original(slot),
      requestedBy: 'FA', requestedByRole: 'faculty', reason: 'Faculty at conference', decisionBy: 'HD-CSE', decisionRole: 'hod'
    });
  }
  // PERIOD[8] taken by substitute B, who submitted the register.
  {
    const key = PERIOD[8];
    const slot = slotFor(key);
    await TimetableChange.create({
      slotId: slot._id, occurrenceKey: `${slot._id}|${key}`, activeKey: `occ:${slot._id}|${key}`, collegeId: 'MAIN', courseId: 'CSE',
      semesterId: 'CSE-S3', date: key, type: 'Substitute', status: 'Approved', active: true, original: original(slot),
      substituteFacultyId: 'FB', substituteFacultyName: 'Faculty B', requestedBy: 'FA', requestedByRole: 'faculty',
      reason: 'Faculty A on duty', decisionBy: 'FB', decisionRole: 'faculty'
    });
    await session(key, 'FB');
  }
  // PERIOD[9] (today): no register yet -> pending.

  // Extra OS session for A with no timetable occurrence (ad-hoc delivered):
  // counted only when no subject filter, or subjectId=OS.
  await AttendanceSession.create({
    subjectId: 'OS', semesterId: 'CSE-S3', collegeId: 'MAIN', courseId: 'CSE', section: 'A', facultyId: 'FA',
    attendanceDate: new Date(`${PERIOD[1]}T00:00:00Z`), status: 'Submitted', version: 1, durationMinutes: 60
  });

  // ECE: two published slots overlapping in the same room -> 2 conflicting slots.
  for (const time of [['10:00', '11:00'], ['10:30', '11:30']]) {
    await Timetable.create({
      semesterId: 'ECE-S3', courseId: 'ECE', collegeId: 'MAIN', subjectId: 'SIG', day: 'MONDAY', ...span(time[0], time[1]),
      roomno: 'E1', section: 'A', classType: 'Lecture', facultyId: 'FD', status: 'Approved', remark: '',
      approvedBy: 'HD-ECE', approvedAt: new Date(), publishedBy: 'HD-ECE', publishedAt: new Date(), createdBy: 'fixture'
    });
  }

  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'ADM');
  tokens.hod = await login('hod', 'HD-CSE');
  tokens.dean = await login('dean', 'DN-ENG');
  tokens.fa = await login('faculty', 'FA');
  tokens.fb = await login('faculty', 'FB');
  tokens.fd = await login('faculty', 'FD');
  tokens.student = await login('student', 'S1');
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('E1 workload calculation example (6 delivered, 2 cancelled, 1 substitute, 1 pending)', () => {
  const filter = { from: FROM, to: TO, subjectId: 'DBMS' };
  let rows;

  test('E1.1 admin summary attributes delivered, cancelled, substitute and pending exactly', async () => {
    const res = await report(tokens.admin, 'faculty_workload_summary', filter);
    assert.equal(res.status, 200, res.text);
    rows = Object.fromEntries(res.data.rows.map((r) => [r.facultyId, r]));
    const a = rows.FA;
    const b = rows.FB;
    assert.ok(a && b, `rows: ${Object.keys(rows)}`);
    assert.equal(a.delivered, 6);
    assert.equal(a.deliveredHours, 6);
    assert.equal(a.cancelled, 2);
    assert.equal(a.cancelledHours, 2);
    assert.equal(a.pending, 1);
    assert.equal(a.unconfirmedPast, 0);
    assert.equal(a.substitute, 0);
    assert.equal(a.scheduled, 7, 'scheduled = 6 delivered + 1 pending (cancelled and substituted excluded)');
    assert.equal(b.substitute, 1);
    assert.equal(b.substituteHours, 1);
    assert.equal(b.delivered, 1);
    assert.equal(b.deliveredHours, 1);
    assert.equal(a.deliveredHours + b.deliveredHours, 7, 'total delivered hours');
    assert.equal(res.data.summary.delivered, 7);
    assert.equal(res.data.summary.cancelled, 2);
  });

  test('E1.2 detail lines carry the attribution of every one of the 10 classes', async () => {
    const res = await report(tokens.admin, 'faculty_workload_detail', { ...filter, facultyId: 'FA' });
    assert.equal(res.status, 200, res.text);
    const lines = res.data.rows.filter((l) => l.subjectId === 'DBMS');
    const count = (pred) => lines.filter(pred).length;
    assert.equal(count((l) => l.attribution === 'Cancelled'), 2);
    assert.equal(count((l) => l.attribution === 'Scheduled' && l.delivered), 6);
    assert.equal(count((l) => l.attribution === 'Scheduled' && !l.delivered && l.date === TO), 1);
  });

  test('E1.3 faculty A sees only their own row; student is refused', async () => {
    const own = await report(tokens.fa, 'faculty_workload_summary', filter);
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(own.data.rows.map((r) => r.facultyId), ['FA']);
    assert.equal(own.data.rows[0].deliveredHours, 6);
    const denied = await report(tokens.student, 'faculty_workload_summary', filter);
    assert.equal(denied.status, 403);
  });

  test('E1.4 CSV export carries the same figures', async () => {
    const res = await exportReport(tokens.admin, 'faculty_workload_summary', filter, 'csv');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/csv/);
    const cell = byHeader(parseCsv(res.text), 'Faculty ID');
    assert.equal(Number(cell('Delivered', 'FA')), 6);
    assert.equal(Number(cell('Deliv. hrs', 'FA')), 6);
    assert.equal(Number(cell('Cancelled', 'FA')), 2);
    assert.equal(Number(cell('Substitute', 'FB')), 1);
    assert.equal(Number(cell('Deliv. hrs', 'FB')), 1);
  });

  test('E1.5 XLSX export carries the same figures as typed numeric cells', async () => {
    const res = await exportReport(tokens.admin, 'faculty_workload_summary', filter, 'xlsx');
    assert.equal(res.status, 200);
    assert.equal(res.buffer.slice(0, 4).toString('latin1'), 'PK\x03\x04');
    const cell = byHeader(xlsxRows(res.buffer), 'Faculty ID');
    assert.equal(cell('Delivered', 'FA'), 6);
    assert.equal(cell('Deliv. hrs', 'FA'), 6);
    assert.equal(cell('Cancelled', 'FA'), 2);
    assert.equal(cell('Substitute', 'FB'), 1);
  });

  test('E1.6 PDF export contains the report title, both faculty and the period', async () => {
    const res = await exportReport(tokens.admin, 'faculty_workload_summary', filter, 'pdf');
    assert.equal(res.status, 200);
    assert.equal(res.buffer.slice(0, 5).toString('latin1'), '%PDF-');
    assert.match(res.buffer.slice(-8).toString('latin1'), /%%EOF/);
    const text = pdfStrings(res.buffer).join(' ');
    assert.match(text, /Faculty workload summary/);
    assert.match(text, /Faculty A/);
    assert.match(text, /Faculty B/);
    assert.ok(text.includes(FROM) && text.includes(TO), 'period printed in PDF');
  });
});

describe('E2 workload summary honours the subject filter', () => {
  test('E2.1 unfiltered includes the ad-hoc OS session; OS filter shows only it', async () => {
    const all = await report(tokens.admin, 'faculty_workload_summary', { from: FROM, to: TO });
    assert.equal(all.status, 200, all.text);
    const a = all.data.rows.find((r) => r.facultyId === 'FA');
    assert.equal(a.delivered, 7, '6 DBMS + 1 ad-hoc OS');
    const os = await report(tokens.admin, 'faculty_workload_summary', { from: FROM, to: TO, subjectId: 'OS' });
    assert.equal(os.status, 200, os.text);
    const aOs = os.data.rows.find((r) => r.facultyId === 'FA');
    assert.equal(aOs.delivered, 1);
    assert.equal(aOs.cancelled, 0);
    assert.equal(aOs.pending, 0);
  });
});

describe('E3 dean timetable oversight', () => {
  const oversight = (query = {}) => call('GET', `/api/dean/timetable-oversight?${qs(query)}`, { token: tokens.dean });

  test('E3.1 conflict counts are computed for overlapping slots', async () => {
    const res = await oversight();
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.cards.unresolvedConflicts, 2);
    const ece = res.data.departments.find((d) => d.departmentId === 'ECE');
    const cse = res.data.departments.find((d) => d.departmentId === 'CSE');
    assert.equal(ece.conflictCount, 2);
    assert.equal(cse.conflictCount, 0);
    const detail = await call('GET', '/api/dean/timetable-oversight/departments/ECE', { token: tokens.dean });
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.data.conflicts.length, 2);
  });

  test('E3.2 date filters compare real dates', async () => {
    const all = await oversight();
    const upToToday = await oversight({ dateTo: todayKey });
    assert.equal(upToToday.data.cards.publishedTimetables, all.data.cards.publishedTimetables);
    assert.ok(all.data.cards.publishedTimetables >= 9);
    const fromToday = await oversight({ dateFrom: todayKey });
    assert.equal(fromToday.data.cards.publishedTimetables, all.data.cards.publishedTimetables);
    const beforeCreation = await oversight({ dateTo: dayKey(-30) });
    assert.equal(beforeCreation.data.cards.publishedTimetables, 0, 'slots created today did not exist 30 days ago');
  });

  test('E3.3 faculty filter is applied', async () => {
    const res = await oversight({ facultyId: 'FA' });
    assert.equal(res.status, 200, res.text);
    const cse = res.data.departments.find((d) => d.departmentId === 'CSE');
    const ece = res.data.departments.find((d) => d.departmentId === 'ECE');
    assert.equal(cse.publishedClasses, 7);
    assert.equal(ece.publishedClasses, 0);
  });

  test('E3.4 filter lists are scoped to the dean school and college', async () => {
    const res = await oversight();
    const subjects = res.data.filters.subjects.map((s) => s.id).sort();
    assert.deepEqual(subjects, ['DBMS', 'OS', 'SIG']);
    assert.doesNotMatch(res.text, /OTHERCOLLEGE|CSEB-S3/);
  });
});

describe('E4 legacy HOD change list and undo', () => {
  test('E4.1 pending requests are not listed as changes and cannot be undone', async () => {
    const key = dayKey(7);
    const slot = ids.slotByDay[weekdayOf(key)];
    const pending = await TimetableChange.create({
      slotId: slot._id, occurrenceKey: `${slot._id}|${key}`, activeKey: `occ:${slot._id}|${key}`, collegeId: 'MAIN', courseId: 'CSE',
      semesterId: 'CSE-S3', date: key, type: 'Cancelled', status: 'Pending', active: true,
      original: { day: slot.day, time: slot.time, startTime: '09:00', endTime: '10:00', roomno: slot.roomno, facultyId: 'FA', subjectId: 'DBMS', section: 'A' },
      requestedBy: 'FA', requestedByRole: 'faculty', reason: 'Pending request'
    });
    const list = await call('GET', `/api/hod/timetable-changes?from=${todayKey}`, { token: tokens.hod });
    assert.equal(list.status, 200, list.text);
    assert.ok(!list.data.some((c) => String(c._id) === String(pending._id)), 'pending request listed as a change');
    const filtered = await call('GET', `/api/hod/timetable-changes?from=${todayKey}&status=Pending`, { token: tokens.hod });
    assert.ok(filtered.data.some((c) => String(c._id) === String(pending._id)), 'explicit status filter still lists it');
    const undo = await call('DELETE', `/api/hod/timetable-changes/${pending._id}`, { token: tokens.hod });
    assert.equal(undo.status, 409, undo.text);
    const stored = await TimetableChange.findById(pending._id).lean();
    assert.equal(stored.status, 'Pending');
    assert.equal(stored.active, true);
  });

  test('E4.2 an approved change is listed and can still be undone', async () => {
    const key = dayKey(8);
    const slot = ids.slotByDay[weekdayOf(key)];
    const approved = await TimetableChange.create({
      slotId: slot._id, occurrenceKey: `${slot._id}|${key}`, activeKey: `occ:${slot._id}|${key}`, collegeId: 'MAIN', courseId: 'CSE',
      semesterId: 'CSE-S3', date: key, type: 'Cancelled', status: 'Approved', active: true,
      original: { day: slot.day, time: slot.time, startTime: '09:00', endTime: '10:00', roomno: slot.roomno, facultyId: 'FA', subjectId: 'DBMS', section: 'A' },
      requestedBy: 'HD-CSE', requestedByRole: 'hod', reason: 'Approved change'
    });
    const list = await call('GET', `/api/hod/timetable-changes?from=${todayKey}`, { token: tokens.hod });
    assert.ok(list.data.some((c) => String(c._id) === String(approved._id)));
    const undo = await call('DELETE', `/api/hod/timetable-changes/${approved._id}`, { token: tokens.hod });
    assert.equal(undo.status, 200, undo.text);
    assert.equal((await TimetableChange.findById(approved._id).lean()).status, 'Withdrawn');
  });
});

describe('E5 acting HOD/Dean lifecycle is reachable end to end', () => {
  test('E5.1 create -> admin list -> approve -> appointee list -> accept', async () => {
    const until = dayKey(20);
    const created = await call('POST', '/api/admin/acting-assignments', {
      token: tokens.admin, json: { identifier: 'FB', name: 'Faculty B', role: 'hod', departmentId: 'CSE', until, reason: 'HOD on leave' }
    });
    assert.equal(created.status, 201, created.text);
    const id = String(created.data._id);

    const pendingList = await call('GET', '/api/admin/actionable?kind=actingPending', { token: tokens.admin });
    assert.equal(pendingList.status, 200, pendingList.text);
    const row = pendingList.data.rows.find((r) => String(r._id) === id);
    assert.ok(row, 'new acting assignment must appear for approval');
    assert.equal(row.status, 'Pending Approval');

    const beforeApproval = await call('GET', '/api/acting-assignments/mine', { token: tokens.fb });
    assert.equal(beforeApproval.status, 200, beforeApproval.text);
    assert.equal(beforeApproval.data.assignments.find((a) => String(a._id) === id)?.canRespond, false);

    const approved = await call('PUT', `/api/admin/acting-assignments/${id}/decision`, { token: tokens.admin, json: { decision: 'Approved' } });
    assert.equal(approved.status, 200, approved.text);

    const mine = await call('GET', '/api/acting-assignments/mine', { token: tokens.fb });
    const invitation = mine.data.assignments.find((a) => String(a._id) === id);
    assert.equal(invitation?.canRespond, true);
    const others = await call('GET', '/api/acting-assignments/mine', { token: tokens.fa });
    assert.ok(!others.data.assignments.some((a) => String(a._id) === id), 'another faculty must not see it');
    const studentDenied = await call('GET', '/api/acting-assignments/mine', { token: tokens.student });
    assert.equal(studentDenied.status, 403);

    const accepted = await call('POST', `/api/acting-assignments/${id}/accept`, { token: tokens.fb, json: {} });
    assert.equal(accepted.status, 200, accepted.text);
    const after = await call('GET', '/api/acting-assignments/mine', { token: tokens.fb });
    assert.equal(after.data.assignments.find((a) => String(a._id) === id)?.canRespond, false);
    const adminAfter = await call('GET', '/api/admin/actionable?kind=actingPending', { token: tokens.admin });
    assert.ok(!adminAfter.data.rows.some((r) => String(r._id) === id), 'accepted assignment leaves the approval list');

    const roles = await call('POST', '/api/auth/active-role', { token: await login('faculty', 'FB'), json: { role: 'hod' } });
    assert.equal(roles.status, 200, roles.text);
    await ActingAssignment.updateOne({ _id: id }, { $set: { status: 'Revoked' } });
  });

  test('E5.2 acting Dean needs the school scope the form now sends', async () => {
    const until = dayKey(20);
    const missing = await call('POST', '/api/admin/acting-assignments', {
      token: tokens.admin, json: { identifier: 'FD', role: 'dean', until, reason: 'Dean away' }
    });
    assert.equal(missing.status, 403, missing.text);
    const ok = await call('POST', '/api/admin/acting-assignments', {
      token: tokens.admin, json: { identifier: 'FD', role: 'dean', schoolId: 'ENG', until, reason: 'Dean away' }
    });
    assert.equal(ok.status, 201, ok.text);
  });
});

describe('E6 attendance correction notifications link to existing pages', () => {
  test('E6.1 student correction notifies the faculty with the attendance page link', async () => {
    const sessionDoc = ids.deliveredSessions[5];
    const record = await Attendance.create({
      facultyId: 'FA', rollno: 'S1', subjectId: 'DBMS', semesterId: 'CSE-S3', attendanceDate: sessionDoc.attendanceDate,
      status: 'Absent', collegeId: 'MAIN', section: 'A', sessionId: sessionDoc._id
    });
    const res = await call('POST', `/api/student/attendance/${record._id}/correction`, {
      token: tokens.student, json: { reason: 'I was present in the class', newStatus: 'Present' }
    });
    assert.equal(res.status, 201, res.text);
    const note = await Notification.findOne({ recipient: 'FA', category: 'attendance' }).sort({ createdAt: -1 }).lean();
    assert.ok(note, 'faculty notification expected');
    assert.equal(note.link, '/faculty/attendance');
  });
});

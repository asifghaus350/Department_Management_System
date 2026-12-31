// Student portal Medium issues from the second audit (Student_Portal_Issue_List.md,
// section "Second audit"; the first audit's Medium tests are in
// studentPortalMedium.int.mjs).
//  MA1  Hostel complaint / transport pass accepted while the service is disabled.
//  MA2  Leave/OD accepted "to" before "from" and impossible dates.
//  MA3  Detained / graduated students could submit exam forms.
//  MA4  A subject notice for an elective reached every student of the semester.
//  MA5  Dashboard events card showed other departments' events.
//  MA6  Placement deadline closed at 05:30 IST on the deadline day.
//  MA7  /api/admit/me listed papers of sessions whose date sheet is unpublished.
//  MA8  Dashboard result card used unpublished publications and withheld marks.
//  MA9  Another college's Exam Cell changed an admit-card correction before
//       the college check refused it.
//  MA10 An approved photo correction put the typed text on the card.
//  MA11 Library showed "₹0 fine" for overdue books.
//  MA12 Decided certificate, leave, document complaint and exam form could be
//       decided again.
// Isolated database: dms_stumed2_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { deadlinePassed } = await import('../../src/controllers/studentServicesController.js');
const { uploadDir } = await import('../../src/config/upload.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const ExamCell = await model('ExamCell');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Subject = await model('Subject');
const Setting = await model('Setting');
const ExamSession = await model('ExamSession');
const Exam = await model('Exam');
const ExamRegistration = await model('ExamRegistration');
const ElectiveRegistration = await model('ElectiveRegistration');
const Announcement = await model('Announcement');
const Event = await model('Event');
const PlacementDrive = await model('PlacementDrive');
const ResultPublication = await model('ResultPublication');
const AdmitCard = await model('AdmitCard');
const AdmitCardCorrection = await model('AdmitCardCorrection');
const Book = await model('Book');
const BookIssue = await model('BookIssue');
const CertificateRequest = await model('CertificateRequest');
const DocumentComplaint = await model('DocumentComplaint');
const LeaveRequest = await model('LeaveRequest');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_stumed2_${process.pid}_${Date.now()}`;
const TZ = 'Asia/Kolkata';
let server;
let base;
const t = {};
const uploaded = [];

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${usertype}/${username}: ${res.text}`);
  return res.data.token;
}

const inDays = (days) => new Date(Date.now() + days * 86400000);
// Today's date in the college time zone, as YYYY-MM-DD.
const todayIn = (timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  // Hostel and transport stay at their default (disabled) for MA1.
  await Setting.create({
    key: 'global',
    services: { library: true, placements: true, certificates: true },
    admitRequireFees: false,
    admitRequireAttendance: false,
    examRegistrationEnabled: true,
    academicTimezone: TZ
  });
  await Course.create([
    { courseId: 'CSE', name: 'CS', schoolId: 'ENG', collegeId: 'MAIN' },
    { courseId: 'CSEB', name: 'CS B', schoolId: 'ENGB', collegeId: 'COL-B' }
  ]);
  await Semester.create([
    { semesterId: 'CSE-S3', name: 'S3', courseId: 'CSE' },
    { semesterId: 'CSE-S2', name: 'S2', courseId: 'CSE' },
    { semesterId: 'CSEB-S3', name: 'B S3', courseId: 'CSEB' }
  ]);
  await Subject.create([
    { subjectId: 'CORE1', name: 'Algorithms', semesterId: 'CSE-S3', type: 'Theory' },
    { subjectId: 'EL1', name: 'Cloud', semesterId: 'CSE-S3', type: 'Elective', electiveGroup: 'G1' },
    { subjectId: 'EL2', name: 'Robotics', semesterId: 'CSE-S3', type: 'Elective', electiveGroup: 'G1' }
  ]);
  await ElectiveRegistration.create({ rollno: 'S1', semesterId: 'CSE-S3', subjectId: 'EL1', status: 'Approved' });
  await Admin.create([
    { username: 'ADM', name: 'Admin', password, collegeId: 'MAIN' }
  ]);
  await ExamCell.create([
    { examCellId: 'EC1', name: 'Exam Cell', password, collegeId: 'MAIN' },
    { examCellId: 'ECB', name: 'Exam Cell B', password, collegeId: 'COL-B' }
  ]);
  await Student.create([
    { rollno: 'S1', name: 'Student One', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Active' },
    { rollno: 'SD', name: 'Detained Student', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Detained' },
    { rollno: 'SG', name: 'Graduated Student', password, courseId: 'CSE', schoolId: 'ENG', semesterId: 'CSE-S3', section: 'A', collegeId: 'MAIN', enrolmentStatus: 'Graduated' }
  ]);
  await ExamSession.create([
    // Date sheet published: its papers are on the admit card.
    { sessionId: 'EX-PUB', name: 'End term', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE', status: 'Published', schedulePublished: true },
    // Session published, date sheet not yet: its papers must stay hidden.
    { sessionId: 'EX-HIDDEN', name: 'Supplementary', academicYear: '2026-27', semesterId: 'CSE-S3', courseId: 'CSE', status: 'Published', schedulePublished: false }
  ]);
  await Exam.create([
    { subjectId: 'CORE1', subjectName: 'Algorithms', date: inDays(20), sessionId: 'EX-PUB', paperCode: 'P-PUB' },
    { subjectId: 'CORE1', subjectName: 'Algorithms', date: inDays(25), sessionId: 'EX-HIDDEN', paperCode: 'P-HIDDEN' },
    { subjectId: 'EL1', subjectName: 'Cloud', date: inDays(21), sessionId: 'EX-PUB', paperCode: 'P-EL1' },
    { subjectId: 'EL2', subjectName: 'Robotics', date: inDays(22), sessionId: 'EX-PUB', paperCode: 'P-EL2' }
  ]);

  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  t.admin = await login('admin', 'ADM');
  t.ec = await login('examCell', 'EC1');
  t.ecB = await login('examCell', 'ECB');
  t.s1 = await login('student', 'S1');
  t.sd = await login('student', 'SD');
  t.sg = await login('student', 'SG');
});

after(async () => {
  for (const file of uploaded) {
    try { fs.unlinkSync(path.join(uploadDir, path.basename(file))); } catch { /* already gone */ }
  }
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('MA1 disabled services refuse requests', () => {
  test('hostel complaint and transport pass answer 403 while the service is off', async () => {
    const hostel = await call('POST', '/api/hostel/complaints', { token: t.s1, json: { type: 'Electrical', description: 'Fan broken' } });
    assert.equal(hostel.status, 403, hostel.text);
    assert.equal(hostel.data.code, 'SERVICE_DISABLED');
    const pass = await call('POST', '/api/transport/passes', { token: t.s1, json: { busNo: 'B1', endDate: inDays(90).toISOString().slice(0, 10) } });
    assert.equal(pass.status, 403, pass.text);
    assert.equal(pass.data.code, 'SERVICE_DISABLED');

    // Switched on, the same requests reach their own rules (no room, no bus).
    await Setting.updateOne({ key: 'global' }, { $set: { 'services.hostel': true, 'services.transport': true } });
    try {
      const hostelOn = await call('POST', '/api/hostel/complaints', { token: t.s1, json: { type: 'Electrical', description: 'Fan broken' } });
      assert.notEqual(hostelOn.data.code, 'SERVICE_DISABLED', hostelOn.text);
      assert.equal(hostelOn.status, 403, 'a student without a room still cannot complain');
      const passOn = await call('POST', '/api/transport/passes', { token: t.s1, json: { busNo: 'B1', endDate: inDays(90).toISOString().slice(0, 10) } });
      assert.equal(passOn.status, 404, passOn.text);
    } finally {
      await Setting.updateOne({ key: 'global' }, { $set: { 'services.hostel': false, 'services.transport': false } });
    }
  });
});

describe('MA2 leave dates', () => {
  test('"to" before "from" and impossible dates are refused; a valid range is accepted', async () => {
    const reversed = await call('POST', '/api/leave-requests', { token: t.s1, json: { type: 'Leave', fromDate: '2027-03-10', toDate: '2027-03-05', reason: 'Family function' } });
    assert.equal(reversed.status, 400, reversed.text);
    const impossible = await call('POST', '/api/leave-requests', { token: t.s1, json: { type: 'Leave', fromDate: '2027-02-28', toDate: '2027-02-30', reason: 'Family function' } });
    assert.equal(impossible.status, 400, impossible.text);
    const garbage = await call('POST', '/api/leave-requests', { token: t.s1, json: { type: 'Leave', fromDate: 'soon', toDate: 'later', reason: 'Family function' } });
    assert.equal(garbage.status, 400, garbage.text);
    const badType = await call('POST', '/api/leave-requests', { token: t.s1, json: { type: 'Holiday', fromDate: '2027-03-05', toDate: '2027-03-06', reason: 'Family function' } });
    assert.equal(badType.status, 400, badType.text);
    const oneDay = await call('POST', '/api/leave-requests', { token: t.s1, json: { type: 'OD', fromDate: '2027-03-05', toDate: '2027-03-05', reason: 'Hackathon' } });
    assert.equal(oneDay.status, 201, oneDay.text);
    assert.equal(await LeaveRequest.countDocuments({ applicantId: 'S1' }), 1, 'only the valid request was saved');
  });
});

describe('MA3 exam form and enrolment status', () => {
  test('detained and graduated students cannot submit; an active student can', async () => {
    for (const token of [t.sd, t.sg]) {
      const res = await call('POST', '/api/student/exams/register', { token, json: { sessionId: 'EX-PUB', subjectIds: ['CORE1'] } });
      assert.equal(res.status, 403, res.text);
      assert.equal(res.data.code, 'ENROLMENT_BLOCKED');
    }
    assert.equal(await ExamRegistration.countDocuments({ rollno: { $in: ['SD', 'SG'] } }), 0);
    const ok = await call('POST', '/api/student/exams/register', { token: t.s1, json: { sessionId: 'EX-PUB', subjectIds: ['CORE1'] } });
    assert.equal(ok.status, 201, ok.text);
  });
});

describe('MA4 elective subject notices', () => {
  test('a notice for an elective reaches only the students who took it', async () => {
    await Announcement.create([
      { title: 'Core notice', content: 'Algorithms quiz', audienceScope: 'subject', subjectId: 'CORE1', collegeId: 'MAIN' },
      { title: 'Taken elective', content: 'Cloud lab', audienceScope: 'subject', subjectId: 'EL1', collegeId: 'MAIN' },
      { title: 'Other elective', content: 'Robotics lab', audienceScope: 'subject', subjectId: 'EL2', collegeId: 'MAIN' }
    ]);
    const res = await call('GET', '/api/announcements', { token: t.s1 });
    assert.equal(res.status, 200, res.text);
    const titles = res.data.map((a) => a.title);
    assert.ok(titles.includes('Core notice'));
    assert.ok(titles.includes('Taken elective'));
    assert.ok(!titles.includes('Other elective'), 'the elective S1 did not take must not reach S1');
  });
});

describe('MA5 dashboard events', () => {
  test('the dashboard events card shows only the student\'s department (or none)', async () => {
    await Event.create([
      { title: 'CSE meetup', date: inDays(5), audience: 'student', departmentId: 'CSE', collegeId: 'MAIN' },
      { title: 'College fest', date: inDays(6), audience: 'all', departmentId: '', collegeId: 'MAIN' },
      { title: 'ECE meetup', date: inDays(7), audience: 'student', departmentId: 'ECE', collegeId: 'MAIN' },
      { title: 'Staff meet', date: inDays(8), audience: 'faculty', departmentId: '', collegeId: 'MAIN' }
    ]);
    const res = await call('GET', '/api/dashboard/student', { token: t.s1 });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.events.ok, true, res.text);
    const titles = res.data.events.items.map((e) => e.title).sort();
    assert.deepEqual(titles, ['CSE meetup', 'College fest']);
    // Same set as the Events page.
    const page = await call('GET', '/api/events', { token: t.s1 });
    assert.deepEqual(page.data.map((e) => e.title).sort(), titles);
  });
});

describe('MA6 placement deadline', () => {
  test('a date deadline lasts the whole day in the college time zone', () => {
    const settings = { academicTimezone: TZ };
    const deadline = new Date('2027-01-10T00:00:00.000Z'); // saved from "2027-01-10"
    assert.equal(deadlinePassed(deadline, settings, new Date('2027-01-10T06:00:00.000Z')), false, '11:30 IST on the day is open');
    assert.equal(deadlinePassed(deadline, settings, new Date('2027-01-10T18:00:00.000Z')), false, '23:30 IST on the day is open');
    assert.equal(deadlinePassed(deadline, settings, new Date('2027-01-10T18:31:00.000Z')), true, '00:01 IST the next day is closed');
    // A deadline saved with a time of day is kept to that moment.
    const exact = new Date('2027-01-10T12:00:00.000Z');
    assert.equal(deadlinePassed(exact, settings, new Date('2027-01-10T11:59:00.000Z')), false);
    assert.equal(deadlinePassed(exact, settings, new Date('2027-01-10T12:01:00.000Z')), true);
  });

  test('a drive whose deadline is today can be applied to; yesterday\'s cannot', async () => {
    const today = todayIn(TZ);
    const yesterday = new Date(new Date(`${today}T00:00:00.000Z`).getTime() - 86400000);
    await PlacementDrive.create([
      { driveId: 'DR-TODAY', company: 'Acme', role: 'SDE', status: 'Published', collegeId: 'MAIN', applicationDeadline: new Date(`${today}T00:00:00.000Z`) },
      { driveId: 'DR-PAST', company: 'Beta', role: 'QA', status: 'Published', collegeId: 'MAIN', applicationDeadline: yesterday }
    ]);
    const list = await call('GET', '/api/student/placements', { token: t.s1 });
    assert.equal(list.status, 200, list.text);
    const byId = Object.fromEntries(list.data.rows.map((r) => [r.driveId, r]));
    assert.equal(byId['DR-TODAY'].deadlinePassed, false);
    assert.equal(byId['DR-TODAY'].canApply, true);
    assert.equal(byId['DR-PAST'].canApply, false);
    assert.equal((await call('POST', '/api/student/placements/DR-TODAY/apply', { token: t.s1, json: {} })).status, 201);
    assert.equal((await call('POST', '/api/student/placements/DR-PAST/apply', { token: t.s1, json: {} })).status, 400);
  });
});

describe('MA7 admit card date sheet', () => {
  test('only papers of published date sheets and the student\'s own subjects', async () => {
    // The legacy card lists a session's papers only once the card is issued (B17).
    await AdmitCard.create({ rollno: 'S1', sessionId: 'EX-PUB', version: 1, status: 'Available', snapshot: { name: 'Student One', photo: '/uploads/old.png' }, issuedBy: 'EC1', issuedAt: new Date() });
    await AdmitCard.create({ rollno: 'S1', sessionId: 'EX-HIDDEN', version: 1, status: 'Available', snapshot: { name: 'Student One' }, issuedBy: 'EC1', issuedAt: new Date() });
    const res = await call('GET', '/api/admit/me', { token: t.s1 });
    assert.equal(res.status, 200, res.text);
    const codes = res.data.exams.map((e) => e.paperCode).sort();
    assert.deepEqual(codes, ['P-EL1', 'P-PUB'], 'no unpublished-session paper and no untaken elective');
  });
});

describe('MA8 dashboard result card', () => {
  test('uses only published results and leaves withheld marks out', async () => {
    await ResultPublication.create([
      {
        semesterId: 'CSE-S2', scope: 'internal', published: true, publishedAt: new Date('2026-06-01'),
        rows: [
          { rollno: 'S1', subjectId: 'OLD1', totalMarks: 80, maxMarks: 100, percentage: 80, passed: true },
          { rollno: 'S1', subjectId: 'OLD2', totalMarks: 10, maxMarks: 100, percentage: 10, passed: false, status: 'Withheld' }
        ]
      },
      {
        // Newer, but not published: must not appear.
        semesterId: 'CSE-S3', scope: 'internal', published: false, publishedAt: new Date(),
        rows: [{ rollno: 'S1', subjectId: 'CORE1', totalMarks: 99, maxMarks: 100, percentage: 99, passed: true }]
      }
    ]);
    const res = await call('GET', '/api/dashboard/student', { token: t.s1 });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.result.ok, true, res.text);
    const latest = res.data.result.latest;
    assert.equal(latest.semesterId, 'CSE-S2', 'the unpublished publication is not shown');
    assert.equal(latest.percentage, 80, 'the withheld subject does not count');
    assert.equal(latest.withheld, true);
    assert.equal(latest.status, 'Withheld');
    // Agrees with the Results page.
    const page = await call('GET', '/api/results/me', { token: t.s1 });
    const same = page.data.results.find((r) => r.semesterId === 'CSE-S2');
    assert.equal(same.overallPercentage, latest.percentage);
    assert.ok(!page.data.results.some((r) => r.semesterId === 'CSE-S3'));
  });
});

describe('MA9 + MA10 admit-card corrections', () => {
  test('another college\'s Exam Cell cannot change a correction', async () => {
    const doc = await AdmitCardCorrection.create({ reference: 'ADC-MA9', rollno: 'S1', sessionId: 'EX-PUB', field: 'Name', currentValue: 'Studnt One', requestedValue: 'Student One', reason: 'Spelling', status: 'Pending' });
    const res = await call('PUT', `/api/exam-cell/corrections/${doc._id}/review`, { token: t.ecB, json: { status: 'Rejected', remark: 'cross-college' } });
    assert.ok([403, 404].includes(res.status), res.text);
    const after = await AdmitCardCorrection.findById(doc._id).lean();
    assert.equal(after.status, 'Pending', 'the request is untouched');
    assert.equal(after.reviewedBy, '');
    assert.equal((await call('PUT', '/api/exam-cell/corrections/not-an-id/review', { token: t.ec, json: { status: 'Rejected' } })).status, 404);
  });

  test('a photo correction needs an uploaded JPG/PNG, and that photo goes on the card', async () => {
    const photoForm = (file) => {
      const form = new FormData();
      form.append('sessionId', 'EX-PUB');
      form.append('field', 'Photo');
      form.append('currentValue', 'Approved profile photo');
      form.append('requestedValue', 'please use my new photo');
      form.append('reason', 'The printed photo is outdated');
      if (file) form.append('document', file.blob, file.name);
      return form;
    };
    const none = await call('POST', '/api/student/exams/admit-correction', { token: t.s1, form: photoForm() });
    assert.equal(none.status, 400, none.text);
    assert.equal(none.data.code, 'PHOTO_REQUIRED');
    const pdf = await call('POST', '/api/student/exams/admit-correction', { token: t.s1, form: photoForm({ blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }), name: 'photo.pdf' }) });
    assert.equal(pdf.status, 400, pdf.text);
    const png = await call('POST', '/api/student/exams/admit-correction', { token: t.s1, form: photoForm({ blob: new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), name: 'photo.png' }) });
    assert.equal(png.status, 201, png.text);
    uploaded.push(png.data.document);
    assert.match(png.data.document, /^\/uploads\/.+\.png$/);

    // The issued card (created in MA7) whose photo the correction replaces.
    assert.ok(await AdmitCard.exists({ rollno: 'S1', sessionId: 'EX-PUB', status: 'Available' }));
    const approved = await call('PUT', `/api/exam-cell/corrections/${png.data._id}/review`, { token: t.ec, json: { status: 'Approved', remark: 'Photo updated' } });
    assert.equal(approved.status, 200, approved.text);
    const card = await AdmitCard.findOne({ rollno: 'S1', sessionId: 'EX-PUB' }).sort({ version: -1 }).lean();
    assert.equal(card.snapshot.photo, png.data.document, 'the uploaded photo, not the typed text');
  });

  test('an older photo correction without a photo cannot be approved', async () => {
    const legacy = await AdmitCardCorrection.create({ reference: 'ADC-MA10', rollno: 'S1', sessionId: 'EX-PUB', field: 'Photo', currentValue: 'photo', requestedValue: 'new photo please', reason: 'Old photo', status: 'Pending' });
    const res = await call('PUT', `/api/exam-cell/corrections/${legacy._id}/review`, { token: t.ec, json: { status: 'Approved' } });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.data.code, 'PHOTO_REQUIRED');
    assert.equal((await AdmitCardCorrection.findById(legacy._id).lean()).status, 'Pending');
    const rejected = await call('PUT', `/api/exam-cell/corrections/${legacy._id}/review`, { token: t.ec, json: { status: 'Rejected', remark: 'Upload a photo' } });
    assert.equal(rejected.status, 200, rejected.text);
  });
});

describe('MA11 library fine', () => {
  test('an overdue book shows the fine accrued so far', async () => {
    const book = await Book.create({ title: 'Clean Code', total: 1, available: 0 });
    await BookIssue.create({ bookId: book._id, title: 'Clean Code', memberId: 'S1', memberRole: 'student', issueDate: inDays(-20), dueDate: inDays(-2.5), status: 'Issued' });
    await BookIssue.create({ bookId: book._id, title: 'Clean Code', memberId: 'S1', memberRole: 'student', issueDate: inDays(-2), dueDate: inDays(5), status: 'Issued' });
    const res = await call('GET', '/api/student/library', { token: t.s1 });
    assert.equal(res.status, 200, res.text);
    const overdue = res.data.rows.find((r) => r.overdue);
    assert.equal(overdue.lateDays, 3);
    assert.equal(overdue.fine, 30, '₹10 per started late day');
    const current = res.data.rows.find((r) => !r.overdue);
    assert.equal(current.fine, 0);
    assert.equal(res.data.summary.fine, 30);
  });
});

describe('MA12 decisions are final', () => {
  test('leave: a decided request cannot be decided again', async () => {
    const leave = await LeaveRequest.findOne({ applicantId: 'S1' }).lean();
    assert.equal((await call('PUT', `/api/leave-requests/${leave._id}/review`, { token: t.admin, json: { status: 'Approved' } })).status, 200);
    const again = await call('PUT', `/api/leave-requests/${leave._id}/review`, { token: t.admin, json: { status: 'Rejected' } });
    assert.equal(again.status, 409, again.text);
    assert.equal(again.data.code, 'ALREADY_DECIDED');
    assert.equal((await LeaveRequest.findById(leave._id).lean()).status, 'Approved');
  });

  test('certificate: approved can only move on to issued; rejected/issued are closed', async () => {
    const [a, b] = await CertificateRequest.create([
      { rollno: 'S1', studentName: 'Student One', courseId: 'CSE', semesterId: 'CSE-S3', type: 'Bonafide', collegeId: 'MAIN', status: 'Pending' },
      { rollno: 'S1', studentName: 'Student One', courseId: 'CSE', semesterId: 'CSE-S3', type: 'Character Certificate', collegeId: 'MAIN', status: 'Pending' }
    ]);
    const review = (id, status) => call('PUT', `/api/certificates/${id}/review`, { token: t.admin, json: { status } });
    assert.equal((await review(a._id, 'Approved')).status, 200);
    assert.equal((await review(a._id, 'Approved')).status, 409, 'approved twice');
    assert.equal((await review(a._id, 'Rejected')).status, 409, 'approved then rejected');
    assert.equal((await review(a._id, 'Issued')).status, 200, 'approved then issued');
    assert.equal((await review(a._id, 'Rejected')).status, 409, 'issued is closed');
    assert.equal((await review(b._id, 'Rejected')).status, 200);
    assert.equal((await review(b._id, 'Approved')).status, 409, 'rejected is closed');
    assert.equal((await CertificateRequest.findById(b._id).lean()).status, 'Rejected');
  });

  test('document complaint: resolved/rejected are closed; in review can still be decided', async () => {
    const doc = await DocumentComplaint.create({ reference: 'DC-MA12', rollno: 'S1', kind: 'admitCard', description: 'Card does not download', collegeId: 'MAIN' });
    const decide = (status) => call('PUT', `/api/document-complaints/${doc._id}/decide`, { token: t.ec, json: { status, response: `Marked ${status}` } });
    assert.equal((await decide('In review')).status, 200);
    assert.equal((await decide('Resolved')).status, 200);
    const again = await decide('Rejected');
    assert.equal(again.status, 409, again.text);
    assert.equal(again.data.code, 'ALREADY_DECIDED');
    assert.equal((await DocumentComplaint.findById(doc._id).lean()).status, 'Resolved');
  });

  test('exam form: a decided form cannot be decided again', async () => {
    const form = await ExamRegistration.findOne({ rollno: 'S1', sessionId: 'EX-PUB' }).lean();
    const review = (status) => call('PUT', `/api/exam-cell/registrations/${form._id}/review`, { token: t.ec, json: { status } });
    assert.equal((await review('Approved')).status, 200);
    const again = await review('Rejected');
    assert.equal(again.status, 409, again.text);
    assert.equal(again.data.code, 'ALREADY_DECIDED');
    assert.equal((await ExamRegistration.findById(form._id).lean()).status, 'Approved');
  });
});

// Issue 03 regression: study material distribution is restricted to the
// authenticated faculty's approved teaching allocation (section/lab/elective),
// and those restrictions apply to listing, publication and file downloads.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { uploadDir } = await import('../../src/config/upload.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: FacultySubject } = await import('../../src/models/FacultySubject.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: StudyMaterial } = await import('../../src/models/StudyMaterial.js');
const { default: ElectiveRegistration } = await import('../../src/models/ElectiveRegistration.js');
const { default: Notification } = await import('../../src/models/Notification.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_material_${Date.now()}`;
let server;
let base;
const t = {};
const ids = {};
const SEM = 'CSE-S3';
const ALL = '__ALL_ASSIGNED__';
const createdFiles = [];

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  else if (form) body = form;
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}
async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}`);
  return res.data.token;
}
const materialForm = (body, filename = 'notes.pdf', type = 'application/pdf') => {
  const form = new FormData();
  Object.entries(body).forEach(([k, v]) => form.append(k, String(v)));
  if (filename) form.append('file', new Blob(['%PDF-1.4 notes'], { type }), filename);
  return form;
};
const visibleRollnos = async (token) => (await call('GET', '/api/materials', { token })).data.map((r) => r._id);
const titlesFor = async (token) => (await call('GET', '/api/materials', { token })).data.map((r) => r.title);

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const p = await bcrypt.hash('pass1234', 4);
  await Course.create([
    { courseId: 'CSE', name: 'Computer Science', schoolId: 'ENG' },
    { courseId: 'ECE', name: 'Electronics', schoolId: 'ENG' }
  ]);
  await Semester.create([
    { semesterId: SEM, name: 'Semester 3', courseId: 'CSE' },
    { semesterId: 'ECE-S3', name: 'Semester 3', courseId: 'ECE' }
  ]);
  await Subject.create([
    { subjectId: 'DBMS', name: 'Database Systems', semesterId: SEM, type: 'Theory', credits: 4 },
    { subjectId: 'DBMS-LAB', name: 'DBMS Lab', semesterId: SEM, type: 'Lab', credits: 2 },
    { subjectId: 'EL', name: 'Elective', semesterId: SEM, type: 'Elective', credits: 3, electiveGroup: 'G1' },
    { subjectId: 'ECE-DBMS', name: 'Database Systems', semesterId: 'ECE-S3', type: 'Theory' }
  ]);
  await Admin.create({ username: 'ADMIN-MAT', name: 'Admin', password: p, collegeId: 'MAIN' });
  const faculty = [
    ['FT1', 'Prof. Khan'], ['FT2', 'Prof. Ahmed'], ['FT3', 'Prof. Ali'],
    ['FT-LAB', 'Lab Faculty'], ['FT-ELEC', 'Elective Faculty'], ['FT-BAD', 'Blocked Faculty']
  ];
  await Faculty.create(faculty.map(([facultyId, name]) => ({ facultyId, name, password: p, departmentId: 'CSE' })));
  await Student.create([
    { rollno: 'ST1', name: 'Student A1', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', enrolmentStatus: 'Active' },
    { rollno: 'ST2', name: 'Student A2', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A2', enrolmentStatus: 'Active' },
    { rollno: 'ST3', name: 'Student B1', password: p, courseId: 'CSE', semesterId: SEM, section: 'B', labGroup: 'B1', enrolmentStatus: 'Active' },
    { rollno: 'ST4', name: 'Student B2', password: p, courseId: 'CSE', semesterId: SEM, section: 'B', labGroup: 'B2', enrolmentStatus: 'Active' },
    { rollno: 'ST5', name: 'Student C1', password: p, courseId: 'CSE', semesterId: SEM, section: 'C', labGroup: 'C1', enrolmentStatus: 'Active' },
    { rollno: 'ST6', name: 'Withdrawn A', password: p, courseId: 'CSE', semesterId: SEM, section: 'A', labGroup: 'A1', enrolmentStatus: 'Withdrawn' },
    { rollno: 'ST7', name: 'ECE Student', password: p, courseId: 'ECE', semesterId: 'ECE-S3', section: 'A', labGroup: 'A1', enrolmentStatus: 'Active' }
  ]);
  const alloc = (facultyId, subjectId, section, labGroup = '', status = 'Approved', extra = {}) => ({
    facultyId, subjectId, semesterId: SEM, courseId: 'CSE', section, labGroup,
    status, startDate: new Date(Date.now() - 864e5), ...extra
  });
  await TeachingAllocation.create([
    alloc('FT1', 'DBMS', 'A'),
    alloc('FT2', 'DBMS', 'B'),
    alloc('FT3', 'DBMS', 'A'),
    alloc('FT3', 'DBMS', 'C'),
    alloc('FT-LAB', 'DBMS-LAB', 'A', 'A2'),
    alloc('FT-ELEC', 'EL', ''),
    alloc('FT-BAD', 'DBMS', 'A', '', 'Pending'),
    { ...alloc('FT-BAD', 'DBMS', 'A'), _id: new mongoose.Types.ObjectId(), status: 'Revoked' }
  ]);
  await FacultySubject.create({ facultyId: 'FT-BAD', subjectId: 'DBMS', semesterId: SEM, courseId: 'CSE' });
  await ElectiveRegistration.create([
    { rollno: 'ST1', subjectId: 'EL', semesterId: SEM, status: 'Approved', electiveGroup: 'G1' },
    { rollno: 'ST3', subjectId: 'EL', semesterId: SEM, status: 'Pending', electiveGroup: 'G1' }
  ]);
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [key, username] of Object.entries({
    f1: 'FT1', f2: 'FT2', f3: 'FT3', lab: 'FT-LAB', elec: 'FT-ELEC', bad: 'FT-BAD',
    s1: 'ST1', s2: 'ST2', s3: 'ST3', s4: 'ST4', s5: 'ST5', s6: 'ST6', s7: 'ST7'
  })) t[key] = await login(key.startsWith('s') ? 'student' : 'faculty', username);
  t.admin = await login('admin', 'ADMIN-MAT');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
  createdFiles.forEach((f) => fs.rmSync(path.join(uploadDir, f), { force: true }));
});

describe('Study material audience restrictions (Issue 03)', () => {
  test('TC01/02: Section A material reaches only ST1, ST2; empty section auto-resolves to A', async () => {
    const first = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC01 notes', subjectId: 'DBMS', section: 'A', kind: 'Notes', published: 'true' })
    });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.eligibleCount, 2);
    for (const [key, yes] of [['s1', true], ['s2', true], ['s3', false], ['s4', false], ['s5', false]]) {
      assert.equal((await titlesFor(t[key])).includes('TC01 notes'), yes, key);
    }
    const second = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC02 notes', subjectId: 'DBMS', section: '', kind: 'Notes', published: 'true' })
    });
    assert.equal(second.status, 201, JSON.stringify(second.data));
    assert.equal(second.data.eligibleCount, 2);
    assert.equal((await titlesFor(t.s3)).includes('TC02 notes'), false);
  });

  test('TC03: Faculty A cannot publish material for unauthorized Section B', async () => {
    const res = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC03 bad', subjectId: 'DBMS', section: 'B', kind: 'Notes' })
    });
    assert.equal(res.status, 403, JSON.stringify(res.data));
    assert.match(res.data.message, /authorized for this section/i);
  });

  test('TC04: Faculty B material reaches only Section B students', async () => {
    const res = await call('POST', '/api/materials', {
      token: t.f2, form: materialForm({ title: 'TC04 notes', subjectId: 'DBMS', section: 'B', kind: 'Notes', published: 'true' })
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    for (const [key, yes] of [['s1', false], ['s2', false], ['s3', true], ['s4', true], ['s5', false]]) {
      assert.equal((await titlesFor(t[key])).includes('TC04 notes'), yes, key);
    }
  });

  test('TC05-08: Multi-section faculty A / C / All; empty section requires explicit selection', async () => {
    for (const [title, section, expected] of [
      ['TC05 A', 'A', ['ST1', 'ST2']],
      ['TC06 C', 'C', ['ST5']],
      ['TC07 all', ALL, ['ST1', 'ST2', 'ST5']]
    ]) {
      const res = await call('POST', '/api/materials', {
        token: t.f3, form: materialForm({ title, subjectId: 'DBMS', section, kind: 'Notes', published: 'true' })
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      assert.deepEqual(res.data.audience.rollnos.sort(), expected);
    }
    assert.equal((await titlesFor(t.s3)).includes('TC07 all'), false);
    const empty = await call('POST', '/api/materials', {
      token: t.f3, form: materialForm({ title: 'TC08 empty', subjectId: 'DBMS', section: '', kind: 'Notes' })
    });
    assert.equal(empty.status, 400);
    assert.match(empty.data.message, /select an assigned section/i);
  });

  test('TC09: Lab-group A2 material reaches only ST2', async () => {
    const res = await call('POST', '/api/materials', {
      token: t.lab,
      form: materialForm({ title: 'TC09 lab', subjectId: 'DBMS-LAB', section: 'A', labGroup: 'A2', kind: 'File', published: 'true' })
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    for (const [key, yes] of [['s1', false], ['s2', true], ['s3', false], ['s4', false], ['s5', false]]) {
      assert.equal((await titlesFor(t[key])).includes('TC09 lab'), yes, key);
    }
  });

  test('TC10-13/30: Draft, publish, unpublish, republish without duplicate records or notifications', async () => {
    const draft = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC10 draft', subjectId: 'DBMS', section: 'A', kind: 'Notes', published: 'false' })
    });
    assert.equal(draft.status, 201);
    assert.equal((await titlesFor(t.s1)).includes('TC10 draft'), false);
    const before = await Notification.countDocuments({ recordId: String(draft.data._id) });
    const publish = await call('PUT', `/api/materials/${draft.data._id}/publish`, { token: t.f1, json: { published: true } });
    assert.equal(publish.status, 200);
    assert.equal((await titlesFor(t.s1)).includes('TC10 draft'), true);
    assert.ok(await Notification.countDocuments({ recordId: String(draft.data._id) }) > before);
    await call('PUT', `/api/materials/${draft.data._id}/publish`, { token: t.f1, json: { published: false } });
    assert.equal((await titlesFor(t.s1)).includes('TC10 draft'), false);
    const afterUnpublish = await Notification.countDocuments({ recordId: String(draft.data._id) });
    await call('PUT', `/api/materials/${draft.data._id}/publish`, { token: t.f1, json: { published: true } });
    await call('PUT', `/api/materials/${draft.data._id}/publish`, { token: t.f1, json: { published: true } });
    assert.equal(await Notification.countDocuments({ recordId: String(draft.data._id) }), afterUnpublish, 'retry does not duplicate notifications');
    assert.equal(await StudyMaterial.countDocuments({ title: 'TC10 draft' }), 1);
  });

  test('TC14/25: Description update and unsupported file type rejection', async () => {
    const res = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC14 doc', subjectId: 'DBMS', section: 'A', kind: 'Notes', description: 'old', published: 'true' })
    });
    assert.equal(res.status, 201);
    const updated = await call('PUT', `/api/materials/${res.data._id}`, {
      token: t.f1, json: { description: 'new description' }
    });
    assert.equal(updated.status, 200);
    assert.equal((await StudyMaterial.findById(res.data._id).lean()).description, 'new description');
    if (res.data.fileUrl) createdFiles.push(path.basename(res.data.fileUrl));
    const bad = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC25', subjectId: 'DBMS', section: 'A' }, 'virus.exe', 'application/octet-stream')
    });
    assert.equal(bad.status, 400);

  });

  test('TC16-18/28/34: Pending, revoked and legacy-only authority cannot publish', async () => {
    for (const token of [t.bad]) {
      const res = await call('POST', '/api/materials', {
        token, form: materialForm({ title: 'blocked', subjectId: 'DBMS', section: 'A' })
      });
      assert.equal(res.status, 403, JSON.stringify(res.data));
    }
    // Allocation revoked after a previously valid material: republish is refused.
    const doc = await StudyMaterial.findOne({ title: 'TC01 notes' }).lean();
    await TeachingAllocation.updateMany({ facultyId: 'FT1', subjectId: 'DBMS' }, { $set: { status: 'Revoked', endDate: new Date() } });
    const republish = await call('PUT', `/api/materials/${doc._id}/publish`, { token: t.f1, json: { published: true } });
    assert.equal(republish.status, 403);
    assert.match(republish.data.message, /not approved|allocation|effective/i);
    await TeachingAllocation.updateMany({ facultyId: 'FT1', subjectId: 'DBMS' }, { $set: { status: 'Approved', endDate: null } });
  });

  test('TC19/27: Elective material requires approved registration; reference link restricted', async () => {
    const res = await call('POST', '/api/materials', {
      token: t.elec,
      form: (() => {
        const f = new FormData();
        f.append('title', 'TC19 elective'); f.append('subjectId', 'EL');
        f.append('section', ''); f.append('kind', 'Link'); f.append('linkUrl', 'https://example.com/el');
        f.append('published', 'true');
        return f;
      })()
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.deepEqual(res.data.audience.rollnos, ['ST1']);
    assert.equal((await titlesFor(t.s3)).includes('TC19 elective'), false);
  });

  test('TC21/22: Semester and department isolation', async () => {
    const res = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC21 isolated', subjectId: 'DBMS', section: 'A', published: 'true' })
    });
    assert.equal(res.status, 201);
    assert.equal((await titlesFor(t.s7)).includes('TC21 isolated'), false);
  });

  test('TC20/29/32/33/35: section transfer, overlapping allocations, ownership and legacy behaviour', async () => {
    // Student ST1 transfers A → B; previously published Section A material keeps its snapshot.
    const transfer = await call('POST', '/api/admin/enrolments/ST1/transfer', {
      token: t.admin,
      json: {
        semesterId: SEM, section: 'B', labGroup: 'B1',
        effectiveDate: new Date().toISOString().slice(0, 10),
        authorityRef: 'TRF-MAT-1', decidedBy: 'HOD'
      }
    });
    assert.equal(transfer.status, 200, JSON.stringify(transfer.data));
    const student = await Student.findOne({ rollno: 'ST1' }).lean();
    assert.equal(student.section, 'B');
    const old = await StudyMaterial.findOne({ title: 'TC01 notes' }).lean();
    assert.ok(old.audience.sections.includes('A'));
    assert.ok(student);
    // Overlapping allocations (FT1 + FT3 on A) still produce one listing.
    const count = (await titlesFor(t.s2)).filter((title) => title === 'TC01 notes').length;
    assert.equal(count, 1);
    // Another faculty cannot manage FT1's material.
    assert.equal((await call('DELETE', `/api/materials/${old._id}`, { token: t.f2 })).status, 404);
  });

  test('TC24: unauthorized student cannot download an attachment', async () => {
    const res = await call('POST', '/api/materials', {
      token: t.f1, form: materialForm({ title: 'TC24 file', subjectId: 'DBMS', section: 'A', kind: 'File', published: 'true' })
    });
    assert.equal(res.status, 201);
    const url = res.data.fileUrl;
    createdFiles.push(path.basename(url || ''));
    assert.equal((await fetch(`${base}${url}`, { headers: { Authorization: `Bearer ${t.s2}` } })).status, 200);
    assert.equal((await fetch(`${base}${url}`, { headers: { Authorization: `Bearer ${t.s3}` } })).status, 404);
    assert.equal((await fetch(`${base}${url}`)).status, 401);
  });
});

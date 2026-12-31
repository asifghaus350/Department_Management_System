// X8 (third student portal audit): a semester has one fee structure, and an
// edit changed what every student who ever studied that semester owed,
// including students already promoted. Edits now keep the replaced version,
// and a student who has left the semester is charged the version in force
// when they left. Isolated database: dms_x8fee_<pid>_<timestamp>.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { duesAcrossSemesters, structureAsOf } = await import('../../src/utils/fees.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Admin = await model('Admin');
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Setting = await model('Setting');
const FeeStructure = await model('FeeStructure');
const FeePayment = await model('FeePayment');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_x8fee_${process.pid}_${Date.now()}`;
const S1 = 'CSE-S1';
const S2 = 'CSE-S2';
const DAY = 86400000;
let server;
let base;
const tokens = {};
let structureId;
let paymentId;

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}: ${res.text}`);
  return res.data.token;
}

const s1Fee = (tuition) => ({
  semesterId: S1, courseId: 'CSE', dueDate: '2026-08-31',
  heads: [{ name: 'Tuition', category: 'Tuition', amount: tuition }]
});

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science' });
  await Semester.create([
    { semesterId: S1, name: 'Semester 1', courseId: 'CSE' },
    { semesterId: S2, name: 'Semester 2', courseId: 'CSE' }
  ]);
  await Admin.create({ username: 'admin', name: 'Admin', password });
  await Student.create([
    // P left S1 ten days ago; Q is still in S1.
    { rollno: 'X8-P', name: 'Promoted', password, courseId: 'CSE', semesterId: S2, section: 'A',
      semesterHistory: [{ semesterId: S1, section: 'A', until: new Date(Date.now() - 10 * DAY) }] },
    { rollno: 'X8-Q', name: 'Current', password, courseId: 'CSE', semesterId: S1, section: 'A' }
  ]);

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin', 'admin');
  tokens.p = await login('student', 'X8-P');
  tokens.q = await login('student', 'X8-Q');

  const created = await call('POST', '/api/fees/structures', { token: tokens.admin, json: s1Fee(1000) });
  assert.equal(created.status, 201, created.text);
  structureId = created.data._id;
  // The structure existed while P was in S1, and P paid it in full then.
  await FeeStructure.collection.updateOne({ _id: new mongoose.Types.ObjectId(structureId) }, { $set: { createdAt: new Date(Date.now() - 100 * DAY) } });
  const paid = await FeePayment.create({
    rollno: 'X8-P', semesterId: S1, courseId: 'CSE', amount: 1000, mode: 'UPI', status: 'Success',
    source: 'offline', reference: 'UTR-X8-P', receiptNo: 'RC-X8-P', paidAt: new Date(Date.now() - 20 * DAY)
  });
  paymentId = String(paid._id);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('X8 fee structure edits keep earlier students\' fee history', () => {
  test('raising the fee applies to current students, not to a student who already left', async () => {
    const edited = await call('PUT', `/api/fees/structures/${structureId}`, { token: tokens.admin, json: s1Fee(1500) });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.data.revisions.length, 1, 'the replaced version is kept');
    assert.equal(edited.data.revisions[0].heads[0].amount, 1000);

    const current = await call('GET', '/api/fees/me', { token: tokens.q });
    assert.equal(current.status, 200, current.text);
    assert.equal(current.data.summary.total, 1500, 'a student still in the semester gets the new fee');

    const old = await call('GET', `/api/fees/me?semesterId=${S1}`, { token: tokens.p });
    assert.equal(old.status, 200, old.text);
    assert.equal(old.data.selectedSemesterId, S1);
    assert.equal(old.data.summary.total, 1000, 'the promoted student keeps the fee charged then');
    assert.equal(old.data.summary.balance, 0, 'and so no new dues appear');

    const student = await Student.findOne({ rollno: 'X8-P' }).lean();
    const dues = await duesAcrossSemesters(student);
    assert.equal(dues.semesters.some((s) => s.semesterId === S1), false, 'no-dues check (TC/Migration) stays clear');
  });

  test('a receipt shows the structure in force when it was paid', async () => {
    const res = await call('GET', `/api/fees/receipt/${paymentId}`, { token: tokens.p });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.structure.heads[0].amount, 1000);
  });

  test('saving with no change adds no revision; concurrent edits never lose a revision', async () => {
    const same = await call('PUT', `/api/fees/structures/${structureId}`, { token: tokens.admin, json: s1Fee(1500) });
    assert.equal(same.status, 200, same.text);
    assert.equal(same.data.revisions.length, 1);

    // Two admins save different fees at once: every accepted change keeps the
    // version it replaced, and a save that raced a newer one is refused (409).
    const [a, b] = await Promise.all([
      call('PUT', `/api/fees/structures/${structureId}`, { token: tokens.admin, json: s1Fee(1600) }),
      call('PUT', `/api/fees/structures/${structureId}`, { token: tokens.admin, json: s1Fee(1700) })
    ]);
    const accepted = [a, b].filter((r) => r.status === 200).length;
    assert.ok(accepted >= 1, `${a.text} / ${b.text}`);
    for (const r of [a, b]) assert.ok([200, 409].includes(r.status), r.text);
    const stored = await FeeStructure.findById(structureId).lean();
    assert.equal(stored.revisions.length, 1 + accepted, 'no accepted change lost its revision');
  });

  test('structureAsOf picks the version in force at a moment', () => {
    const structure = {
      heads: [{ amount: 300 }],
      revisions: [
        { heads: [{ amount: 100 }], validUntil: new Date('2026-01-01') },
        { heads: [{ amount: 200 }], validUntil: new Date('2026-06-01') }
      ]
    };
    assert.equal(structureAsOf(structure, new Date('2025-12-01')).heads[0].amount, 100);
    assert.equal(structureAsOf(structure, new Date('2026-03-01')).heads[0].amount, 200);
    assert.equal(structureAsOf(structure, new Date('2026-07-01')).heads[0].amount, 300);
    assert.equal(structureAsOf(structure, null).heads[0].amount, 300);
  });
});

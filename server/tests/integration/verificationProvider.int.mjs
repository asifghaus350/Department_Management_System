// Verification codes: with VERIFICATION_PROVIDER set but no provider connected,
// the flow used to answer "code sent" while the real code was only written to
// the server log. Now the flow is refused (503) unless a sender is registered,
// a registered sender receives the code and the log never contains it, and a
// failed send leaves no usable code. Isolated database: dms_verifyprov_<pid>_<timestamp>.
import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { setVerificationSender } = await import('../../src/utils/verification.js');
const model = async (name) => (await import(`../../src/models/${name}.js`)).default;
const Student = await model('Student');
const Course = await model('Course');
const Semester = await model('Semester');
const Setting = await model('Setting');
const VerificationCode = await model('VerificationCode');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_verifyprov_${process.pid}_${Date.now()}`;
let server;
let base;
let token;
const savedProvider = process.env.VERIFICATION_PROVIDER;

async function call(method, url, json) {
  const headers = { Authorization: `Bearer ${token}` };
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

// Captures what the server writes to the log during fn.
async function capturingLog(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  try { return { result: await fn(), log: lines.join('\n') }; } finally { console.log = original; }
}

const codes = async () => VerificationCode.countDocuments({ field: 'phone' });

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Course.create({ courseId: 'CSE', name: 'Computer Science', collegeId: 'MAIN' });
  await Semester.create({ semesterId: 'CSE-S1', name: 'Semester 1', courseId: 'CSE' });
  await Student.create({ rollno: 'VP-1', name: 'Verify', password, courseId: 'CSE', semesterId: 'CSE-S1', collegeId: 'MAIN' });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usertype: 'student', username: 'VP-1', password: 'pass1234' })
  });
  token = (await res.json()).token;
  assert.ok(token);
});

afterEach(async () => {
  setVerificationSender(null);
  await VerificationCode.deleteMany({});
});

after(async () => {
  if (savedProvider === undefined) delete process.env.VERIFICATION_PROVIDER;
  else process.env.VERIFICATION_PROVIDER = savedProvider;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('verification code delivery', () => {
  test('VERIFICATION_PROVIDER without a connected provider refuses instead of logging the code', async () => {
    process.env.VERIFICATION_PROVIDER = 'sms';
    try {
      const { result, log } = await capturingLog(() => call('POST', '/api/profile/verify/start', { field: 'phone', value: '9876543210' }));
      assert.equal(result.status, 503, result.text);
      assert.equal(result.data.devCode, undefined);
      assert.equal(await codes(), 0, 'no code stored');
      assert.doesNotMatch(log, /code for/);
    } finally {
      delete process.env.VERIFICATION_PROVIDER;
    }
  });

  test('a connected provider receives the code; the response and the log do not contain it', async () => {
    const sent = [];
    setVerificationSender(async (channel, target, text) => { sent.push({ channel, target, text }); });
    const { result, log } = await capturingLog(() => call('POST', '/api/profile/verify/start', { field: 'phone', value: '9876543210' }));
    assert.equal(result.status, 200, result.text);
    assert.equal(result.data.devCode, undefined, 'never returned to the client');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].channel, 'SMS');
    const code = sent[0].text.match(/\b(\d{6})\b/)?.[1];
    assert.ok(code, sent[0].text);
    assert.ok(!log.includes(code), 'the code is not in the log');
    assert.ok(!log.includes('9876543210'), 'the full number is not in the log');

    const confirm = await call('POST', '/api/profile/verify/confirm', { field: 'phone', code });
    assert.equal(confirm.status, 200, confirm.text);
  });

  test('a failed send answers 503 and leaves no usable code', async () => {
    setVerificationSender(async () => { throw new Error('provider down'); });
    const original = console.error;
    console.error = () => {};
    try {
      const res = await call('POST', '/api/profile/verify/start', { field: 'phone', value: '9876500000' });
      assert.equal(res.status, 503, res.text);
    } finally {
      console.error = original;
    }
    assert.equal(await codes(), 0);
  });

  test('without a provider outside production the development flow still works', async () => {
    const res = await call('POST', '/api/profile/verify/start', { field: 'phone', value: '9876511111' });
    assert.equal(res.status, 200, res.text);
    assert.match(String(res.data.devCode), /^\d{6}$/);
  });
});

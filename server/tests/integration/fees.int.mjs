// Integration tests: My Fees — breakdown, instalments, online payment verification
// (gateway mocked), duplicate prevention, offline claims, adjustments, complaints, receipts.
// Needs MongoDB; uses its own throw-away database.
//   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm run test:integration
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';
const KEYS = { RAZORPAY_KEY_ID: 'rzp_test_key', RAZORPAY_KEY_SECRET: 'test_secret', RAZORPAY_WEBHOOK_SECRET: 'hook_secret' };
Object.assign(process.env, KEYS);

const { default: app } = await import('../../src/app.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: FeeStructure } = await import('../../src/models/FeeStructure.js');
const { default: FeePayment } = await import('../../src/models/FeePayment.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_fees_test_${Date.now()}`;
let server;
let base;
const tokens = {};

/* ---- Fake payment gateway ---- */
const gateway = { orders: {}, payments: {}, seq: 0 };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.razorpay.com/v1')) return realFetch(url, options);
  const path = u.slice('https://api.razorpay.com/v1'.length);
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (options.method === 'POST' && path === '/orders') {
    const body = JSON.parse(options.body);
    gateway.seq += 1;
    const order = { id: `order_${gateway.seq}`, amount: body.amount, currency: body.currency, receipt: body.receipt };
    gateway.orders[order.id] = order;
    return reply(200, order);
  }
  let m = path.match(/^\/payments\/(.+)$/);
  if (m) {
    const p = gateway.payments[decodeURIComponent(m[1])];
    return p ? reply(200, p) : reply(400, { error: { description: 'The id provided does not exist' } });
  }
  m = path.match(/^\/orders\/(.+)\/payments$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    return reply(200, { items: Object.values(gateway.payments).filter((p) => p.order_id === id) });
  }
  return reply(404, { error: { description: 'not mocked' } });
};
const gatewayPay = (id, orderId, amountRupees, status = 'captured') => {
  gateway.payments[id] = { id, order_id: orderId, amount: amountRupees * 100, status, created_at: Math.floor(Date.now() / 1000) };
  return gateway.payments[id];
};
const sign = (orderId, paymentId) => crypto.createHmac('sha256', KEYS.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');

async function call(method, url, { token, json } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await realFetch(base + url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function webhook(event, payment, secret = KEYS.RAZORPAY_WEBHOOK_SECRET) {
  const body = JSON.stringify({ event, payload: { payment: { entity: payment } } });
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const res = await realFetch(`${base}/api/fees/razorpay/webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signature }, body
  });
  return res.status;
}

async function login(usertype, username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype, username, password: 'pass1234' } });
  assert.equal(res.status, 200, `login ${username}`);
  return res.data.token;
}

const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};
const fees = async (token = tokens.s1) => (await call('GET', '/api/fees/me', { token })).data;
const state = {};

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  const password = await bcrypt.hash('pass1234', 4);
  await Course.create({ courseId: 'CSE', name: 'Computer Science', courseType: 'B.Tech', schoolId: 'SOE' });
  await Semester.create({ semesterId: 'S3', name: 'Sem 3', courseId: 'CSE' });
  await Student.create([
    { rollno: 'S1', name: 'Student One', password, courseId: 'CSE', semesterId: 'S3', section: 'A' },
    { rollno: 'S2', name: 'Student Two', password, courseId: 'CSE', semesterId: 'S3', section: 'A' }
  ]);
  await Admin.create({ username: 'admin', name: 'Admin', password });
  await FeeStructure.create({
    courseId: 'CSE',
    semesterId: 'S3',
    session: '2026-27',
    heads: [
      { name: 'Tuition fee', category: 'Tuition', amount: 20000 },
      { name: 'Exam fee', category: 'Exam', amount: 2000 },
      { name: 'Lab fee', category: 'Lab', amount: 3000 }
    ],
    installments: [
      { label: 'First instalment', amount: 10000, dueDate: day(10) },
      { label: 'Second instalment', amount: 15000, dueDate: day(40) }
    ],
    allowPartial: false,
    dueDate: day(40)
  });
  await FeePayment.init();

  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.s1 = await login('student', 'S1');
  tokens.s2 = await login('student', 'S2');
  tokens.admin = await login('admin', 'admin');
  await call('PUT', '/api/admit/settings', { token: tokens.admin, json: { feePaymentInfo: 'Counter: Block A, 10am-3pm' } });
});

after(async () => {
  globalThis.fetch = realFetch;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('fee account', () => {
  test('breakdown by category, academic year, instalments and payment info', async () => {
    const data = await fees();
    assert.equal(data.summary.academicYear, '2026-27');
    assert.deepEqual(data.summary.heads.map((h) => h.category), ['Tuition', 'Exam', 'Lab']);
    assert.equal(data.summary.total, 25000);
    assert.equal(data.summary.balance, 25000);
    assert.equal(data.summary.currentInstallment.label, 'First instalment');
    assert.equal(data.summary.currentInstallment.remaining, 10000);
    assert.equal(data.summary.otherDues, 15000);
    assert.equal(data.online, true);
    assert.equal(data.paymentInfo, 'Counter: Block A, 10am-3pm');
  });
});

describe('online payment', () => {
  test('partial amount is refused when part payment is off', async () => {
    const res = await call('POST', '/api/fees/online/order', { token: tokens.s1, json: { amount: 5000 } });
    assert.equal(res.status, 400);
  });

  test('order creates an attempt with a reference; invalid signature leaves it pending, not paid', async () => {
    const res = await call('POST', '/api/fees/online/order', { token: tokens.s1, json: { amount: 10000 } });
    assert.equal(res.status, 200);
    assert.match(res.data.attemptRef, /^PAY-/);
    assert.equal(res.data.amount, 1000000);
    state.order1 = res.data;

    const bad = await call('POST', '/api/fees/online/verify', {
      token: tokens.s1,
      json: { razorpay_order_id: res.data.orderId, razorpay_payment_id: 'pay_1', razorpay_signature: 'forged' }
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.attempt.status, 'Pending');

    const data = await fees();
    assert.equal(data.summary.paid, 0);
    const row = data.transactions.find((t) => t.attemptRef === res.data.attemptRef);
    assert.equal(row.state, 'Verification pending');
    assert.equal(row.receiptNo, '');
  });

  test('a second payment is blocked while one awaits verification', async () => {
    const res = await call('POST', '/api/fees/online/order', { token: tokens.s1, json: { amount: 10000 } });
    assert.equal(res.status, 409);
    assert.equal(res.data.attempt.attemptRef, state.order1.attemptRef);
  });

  test('webhook confirms once; repeated webhook / verify do not duplicate the receipt', async () => {
    const payment = gatewayPay('pay_1', state.order1.orderId, 10000);
    assert.equal(await webhook('payment.captured', payment, 'wrong'), 400);
    assert.equal(await webhook('payment.captured', payment), 200);
    const first = await FeePayment.findOne({ razorpayOrderId: state.order1.orderId }).lean();
    assert.equal(first.status, 'Success');
    assert.ok(first.receiptNo);
    state.receipt1 = String(first._id);

    assert.equal(await webhook('payment.captured', payment), 200);
    const again = await call('POST', '/api/fees/online/verify', {
      token: tokens.s1,
      json: { razorpay_order_id: state.order1.orderId, razorpay_payment_id: 'pay_1', razorpay_signature: sign(state.order1.orderId, 'pay_1') }
    });
    assert.equal(again.status, 200);
    assert.equal(again.data.receiptNo, first.receiptNo);
    assert.equal(await FeePayment.countDocuments({ status: 'Success', rollno: 'S1' }), 1);

    const data = await fees();
    assert.equal(data.summary.paid, 10000);
    assert.equal(data.summary.currentInstallment.label, 'Second instalment');
  });

  test('one gateway payment cannot confirm a second attempt', async () => {
    const order = (await call('POST', '/api/fees/online/order', { token: tokens.s1, json: { amount: 15000 } })).data;
    state.order2 = order;
    const res = await call('POST', '/api/fees/online/verify', {
      token: tokens.s1,
      json: { razorpay_order_id: order.orderId, razorpay_payment_id: 'pay_1', razorpay_signature: sign(order.orderId, 'pay_1') }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'Pending');
    assert.equal((await fees()).summary.paid, 10000);
  });

  test('Accounts Office sees the pending attempt and rejects it with a reason', async () => {
    const queue = await call('GET', '/api/fees/verification', { token: tokens.admin });
    const row = queue.data.find((p) => p.attemptRef === state.order2.attemptRef);
    assert.ok(row);
    assert.equal((await call('PUT', `/api/fees/payments/${row._id}/verify`, { token: tokens.admin, json: { decision: 'Reject' } })).status, 400);
    const res = await call('PUT', `/api/fees/payments/${row._id}/verify`, { token: tokens.admin, json: { decision: 'Reject', note: 'Duplicate gateway reference' } });
    assert.equal(res.data.status, 'Failed');
    const repeat = await call('PUT', `/api/fees/payments/${row._id}/verify`, { token: tokens.admin, json: { decision: 'Approve' } });
    assert.equal(repeat.status, 409);
    const t = (await fees()).transactions.find((x) => x.attemptRef === state.order2.attemptRef);
    assert.equal(t.state, 'Failed');
  });

  test('a failed gateway payment is shown as failed', async () => {
    const order = (await call('POST', '/api/fees/online/order', { token: tokens.s1, json: { amount: 15000 } })).data;
    gatewayPay('pay_3', order.orderId, 15000, 'failed').error_description = 'Bank declined';
    const res = await call('POST', '/api/fees/online/verify', {
      token: tokens.s1,
      json: { razorpay_order_id: order.orderId, razorpay_payment_id: 'pay_3', razorpay_signature: sign(order.orderId, 'pay_3') }
    });
    assert.equal(res.data.status, 'Failed');
    assert.equal(res.data.note, 'Bank declined');
  });

  test('check status: authorised stays pending, captured becomes paid', async () => {
    const order = (await call('POST', '/api/fees/online/order', { token: tokens.s1, json: { amount: 15000 } })).data;
    gatewayPay('pay_4', order.orderId, 15000, 'authorized');
    const one = await call('POST', `/api/fees/payments/${order.attemptId}/refresh`, { token: tokens.s1 });
    assert.equal(one.data.state, 'Verification pending');
    assert.equal((await call('POST', `/api/fees/payments/${order.attemptId}/refresh`, { token: tokens.s2 })).status, 404);
    gateway.payments.pay_4.status = 'captured';
    const two = await call('POST', `/api/fees/payments/${order.attemptId}/refresh`, { token: tokens.s1 });
    assert.equal(two.data.state, 'Paid');
    const data = await fees();
    assert.equal(data.summary.balance, 0);
    assert.equal(data.summary.status, 'Paid');
  });
});

describe('receipts', () => {
  test('only verified payments have receipts, visible to the owner and admin', async () => {
    const own = await call('GET', `/api/fees/receipt/${state.receipt1}`, { token: tokens.s1 });
    assert.equal(own.status, 200);
    assert.equal(own.data.payment.semesterName, 'Sem 3');
    assert.equal(own.data.payment.reference, 'pay_1');
    assert.equal(own.data.payment.mode, 'Online');
    assert.equal((await call('GET', `/api/fees/receipt/${state.receipt1}`, { token: tokens.s2 })).status, 404);
    assert.equal((await call('GET', `/api/fees/receipt/${state.receipt1}`, { token: tokens.admin })).status, 200);
    const failed = await FeePayment.findOne({ status: 'Failed' }).lean();
    assert.equal((await call('GET', `/api/fees/receipt/${failed._id}`, { token: tokens.s1 })).status, 404);
  });
});

describe('offline payments and adjustments', () => {
  test('student-reported bank payment is pending until the Accounts Office approves it', async () => {
    const res = await call('POST', '/api/fees/offline-claims', {
      token: tokens.s2, json: { amount: 5000, mode: 'Bank transfer', reference: 'UTR123456', paidOn: day(-1) }
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.status, 'Pending');
    const dup = await call('POST', '/api/fees/offline-claims', {
      token: tokens.s2, json: { amount: 5000, mode: 'Bank transfer', reference: 'UTR123456', paidOn: day(-1) }
    });
    assert.equal(dup.status, 409);
    assert.equal((await fees(tokens.s2)).summary.paid, 0);

    const ok = await call('PUT', `/api/fees/payments/${res.data._id}/verify`, { token: tokens.admin, json: { decision: 'Approve' } });
    assert.equal(ok.data.status, 'Success');
    assert.ok(ok.data.receiptNo);
    const data = await fees(tokens.s2);
    assert.equal(data.summary.paid, 5000);
    const row = data.transactions.find((t) => t.reference === 'UTR123456');
    assert.equal(row.state, 'Paid');
    assert.equal(row.verifiedBy, 'admin');
  });

  test('approved scholarship lowers the dues; refund is capped; cancel restores', async () => {
    const sch = await call('POST', '/api/fees/adjustments', {
      token: tokens.admin, json: { rollno: 'S2', type: 'Scholarship', amount: 5000, reason: 'Merit scholarship 2026' }
    });
    assert.equal(sch.status, 201);
    let data = await fees(tokens.s2);
    assert.equal(data.summary.credits, 5000);
    assert.equal(data.summary.balance, 15000);
    assert.equal(data.summary.currentInstallment.remaining, 5000);
    assert.equal(data.summary.otherDues, 10000);
    assert.ok(data.transactions.some((t) => t.entry === 'adjustment' && t.state === 'Approved'));

    const tooMuch = await call('POST', '/api/fees/adjustments', {
      token: tokens.admin, json: { rollno: 'S2', type: 'Refund', amount: 6000, reason: 'Excess' }
    });
    assert.equal(tooMuch.status, 400);
    const refund = await call('POST', '/api/fees/adjustments', {
      token: tokens.admin, json: { rollno: 'S2', type: 'Refund', amount: 1000, reason: 'Excess refund' }
    });
    assert.equal(refund.status, 201);
    data = await fees(tokens.s2);
    assert.equal(data.summary.refunds, 1000);
    assert.equal(data.summary.balance, 16000);
    assert.ok(data.transactions.some((t) => t.state === 'Refund approved'));

    await call('PUT', `/api/fees/adjustments/${sch.data._id}/cancel`, { token: tokens.admin });
    data = await fees(tokens.s2);
    assert.equal(data.summary.credits, 0);
    assert.equal(data.summary.balance, 21000);
  });

  test('counter payment recorded by admin is verified at once; online payments cannot be deleted', async () => {
    const res = await call('POST', '/api/fees/payments', { token: tokens.admin, json: { rollno: 'S2', amount: 1000, mode: 'Cash' } });
    assert.equal(res.status, 201);
    assert.equal(res.data.status, 'Success');
    assert.equal(res.data.verifiedBy, 'admin');
    assert.equal((await call('DELETE', `/api/fees/payments/${state.receipt1}`, { token: tokens.admin })).status, 409);
  });
});

describe('complaints', () => {
  test('student complains about their own transaction only; Accounts Office responds', async () => {
    const other = await call('POST', '/api/fees/complaints', {
      token: tokens.s2, json: { paymentId: state.receipt1, type: 'Payment deducted but not reflected', description: 'Money debited from my account' }
    });
    assert.equal(other.status, 404);

    const failed = await FeePayment.findOne({ rollno: 'S1', status: 'Failed', razorpayOrderId: state.order2.orderId }).lean();
    const res = await call('POST', '/api/fees/complaints', {
      token: tokens.s1, json: { paymentId: String(failed._id), type: 'Payment deducted but not reflected', description: 'Money debited from my account' }
    });
    assert.equal(res.status, 201);
    assert.match(res.data.reference, /^FC-/);
    assert.equal(res.data.transactionRef, failed.reference);
    const dup = await call('POST', '/api/fees/complaints', {
      token: tokens.s1, json: { paymentId: String(failed._id), type: 'Payment deducted but not reflected', description: 'Again money debited from account' }
    });
    assert.equal(dup.status, 409);

    const requests = (await call('GET', '/api/student/requests', { token: tokens.s1 })).data;
    assert.ok(requests.some((r) => r.kind === 'fee' && r.reference === res.data.reference && r.status === 'pending'));
    assert.equal((await call('GET', '/api/fees/complaints', { token: tokens.s2 })).data.length, 0);

    const list = await call('GET', '/api/fees/complaints?status=Open', { token: tokens.admin });
    assert.equal(list.data[0].payment.state, 'Failed');
    const done = await call('PUT', `/api/fees/complaints/${res.data._id}`, {
      token: tokens.admin, json: { status: 'Resolved', response: 'Bank reversed the amount on day 3' }
    });
    assert.equal(done.data.status, 'Resolved');
    const mine = (await fees()).complaints[0];
    assert.equal(mine.response, 'Bank reversed the amount on day 3');
  });
});

describe('without a gateway', () => {
  test('online payment is off and the counter information is shown', async () => {
    delete process.env.RAZORPAY_KEY_ID;
    try {
      const data = await fees(tokens.s2);
      assert.equal(data.online, false);
      assert.equal(data.paymentInfo, 'Counter: Block A, 10am-3pm');
      assert.ok(data.offlineModes.includes('DD'));
      assert.equal((await call('POST', '/api/fees/online/order', { token: tokens.s2, json: {} })).status, 503);
    } finally {
      process.env.RAZORPAY_KEY_ID = KEYS.RAZORPAY_KEY_ID;
    }
  });
});

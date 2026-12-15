import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { io } from 'socket.io-client';
import { affectedQuery, subscribable } from '../../../client/src/api/syncPolicy.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-realtime-test-secret';
const { default: app } = await import('../../src/app.js');
const { attachRealtime, closeRealtime, syncMetrics } = await import('../../src/realtime/index.js');
const { default: Student } = await import('../../src/models/Student.js');
const { default: Faculty } = await import('../../src/models/Faculty.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Course } = await import('../../src/models/Course.js');
const { default: Semester } = await import('../../src/models/Semester.js');
const { default: Subject } = await import('../../src/models/Subject.js');
const { default: TeachingAllocation } = await import('../../src/models/TeachingAllocation.js');
const { default: Assignment } = await import('../../src/models/Assignment.js');

let server;
let base;
const tokens = {};
const sockets = [];
let master;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function call(method, path, token, body) {
  const response = await fetch(base + path, { method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, data: await response.json() };
}
async function connect(token) {
  const socket = io(base, { auth: { token }, forceNew: true, reconnection: false });
  sockets.push(socket);
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}
async function watch(socket, url) {
  const result = await new Promise((resolve) => socket.emit('query.subscribe', url, resolve));
  assert.equal(result.ok, true);
}
function changed(socket, url) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { socket.off('sync', listener); reject(new Error(`No invalidation for ${url}`)); }, 3000);
    function listener(event) {
      if (event.url !== url) return;
      clearTimeout(timeout);
      socket.off('sync', listener);
      resolve(event);
    }
    socket.on('sync', listener);
  });
}
before(async () => {
  const uri = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017';
  await mongoose.connect(uri, { dbName: `dms_sync_${process.pid}_${Date.now()}` });
  const password = await bcrypt.hash('test-pass', 4);
  await Course.create([{ courseId: 'CS', name: 'CS' }, { courseId: 'EC', name: 'EC' }]);
  await Semester.create({ semesterId: 'S3', courseId: 'CS', name: 'S3' });
  await Subject.create({ subjectId: 'DB', semesterId: 'S3', name: 'Databases', type: 'Theory' });
  await Student.create([
    { rollno: 'A', name: 'A', password, courseId: 'CS', semesterId: 'S3', section: 'A', session: '2026' },
    { rollno: 'B', name: 'B', password, courseId: 'CS', semesterId: 'S3', section: 'B', session: '2026' },
    { rollno: 'X', name: 'X', password, courseId: 'EC', semesterId: 'S3', section: 'A', session: '2025' }
  ]);
  await Faculty.create({ facultyId: 'F', name: 'F', password, departmentId: 'CS' });
  await Admin.create({ username: 'admin', name: 'Admin', password });
  await TeachingAllocation.create({ facultyId: 'F', subjectId: 'DB', semesterId: 'S3',
    courseId: 'CS', section: 'A', batch: '2026', status: 'Approved' });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  attachRealtime(server);
  for (const [id, role] of [['A', 'student'], ['B', 'student'], ['X', 'student'], ['F', 'faculty'], ['admin', 'admin']]) {
    const result = await call('POST', '/api/auth/login', '', { usertype: role, username: id, password: 'test-pass' });
    assert.equal(result.status, 200);
    tokens[id] = result.data.token;
  }
});
after(async () => {
  sockets.forEach((socket) => socket.disconnect());
  await closeRealtime();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('unauthenticated subscriptions are refused', async () => {
  await assert.rejects(connect('invalid'));
});
test('subscription URLs cannot access external origins, files, auth or downloads', () => {
  for (const url of ['https://example.com', '//example.com', '/uploads/private',
    '/api/../auth', '/api/%2e%2e/secrets', '/api/results/me/pdf', '/api/auth/login']) {
    assert.equal(subscribable(url), false, url);
  }
  assert.equal(subscribable('/api/assignments'), true);
});
test('TEST01/05/53/54/55: authorized assignment query invalidates; other scopes receive no metadata', async (t) => {
  const a = await connect(tokens.A);
  const b = await connect(tokens.B);
  const x = await connect(tokens.X);
  await Promise.all([a, b, x].map((socket) => watch(socket, '/api/assignments')));
  let unrelated = 0;
  b.on('sync', () => unrelated++);
  x.on('sync', () => unrelated++);
  const event = changed(a, '/api/assignments');
  const started = performance.now();
  const result = await call('POST', '/api/assignments', tokens.F,
    { subjectId: 'DB', assignmentName: 'Live assignment', section: 'A', requestId: 'first' });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  master = result.data._id;
  const payload = await event;
  t.diagnostic(`Mutation start to authorized invalidation: ${Math.round(performance.now() - started)}ms`);
  assert.deepEqual(Object.keys(payload).sort(), ['at', 'denied', 'id', 'type', 'url']);
  await pause(200);
  assert.equal(unrelated, 0);
  const list = await call('GET', '/api/assignments', tokens.A);
  assert.equal(list.data.length, 1);
  a.disconnect(); b.disconnect(); x.disconnect();
});
test('TEST15: submission invalidates the already subscribed faculty submissions query', async () => {
  const faculty = await connect(tokens.F);
  const url = `/api/assignments/master/${master}/submissions`;
  await watch(faculty, url);
  const event = changed(faculty, url);
  const row = await Assignment.findOne({ rollno: 'A', facultyAssignmentId: master });
  const result = await call('POST', `/api/assignments/${row._id}/submit`, tokens.A, { answer: 'Answer' });
  assert.equal(result.status, 200);
  await event;
  faculty.disconnect();
});
test('TEST17: published evaluation invalidates recipient view, API exposes published grade', async () => {
  const row = await Assignment.findOne({ rollno: 'A', facultyAssignmentId: master });
  assert.equal((await call('PUT', `/api/assignments/${row._id}/grade`, tokens.F, { marks: 7, feedback: 'Good' })).status, 200);
  const before = await call('GET', '/api/assignments', tokens.A);
  assert.equal(before.data[0].marks, null);
  const student = await connect(tokens.A);
  await watch(student, '/api/assignments');
  const event = changed(student, '/api/assignments');
  assert.equal((await call('PUT', `/api/assignments/master/${master}/publish`, tokens.F, { published: true })).status, 200);
  await event;
  const after = await call('GET', '/api/assignments', tokens.A);
  assert.equal(after.data[0].marks, 7);
  student.disconnect();
});
test('TEST38/39: notification creation and read changes reach two sessions without duplicate records', async () => {
  const a1 = await connect(tokens.A);
  const a2 = await connect(tokens.A);
  await Promise.all([a1, a2].map((socket) => watch(socket, '/api/notifications')));
  const creation = [changed(a1, '/api/notifications'), changed(a2, '/api/notifications')];
  const result = await call('POST', '/api/notifications', tokens.admin,
    { title: 'Notice', message: 'Test message', audience: 'student' });
  assert.equal(result.status, 201);
  await Promise.all(creation);
  const read = changed(a2, '/api/notifications');
  await call('PUT', `/api/notifications/${result.data._id}/read`, tokens.A, {});
  await read;
  const list = await call('GET', '/api/notifications', tokens.A);
  assert.equal(list.data.filter((n) => n._id === result.data._id).length, 1);
  assert.equal(list.data.find((n) => n._id === result.data._id).read, true);
  a1.disconnect(); a2.disconnect();
});
test('TEST50: assignment mutation does not check unrelated fee/result APIs', () => {
  assert.equal(affectedQuery('/api/fees/me', '/api/assignments'), false);
  assert.equal(affectedQuery('/api/results/me', '/api/assignments'), false);
  assert.equal(affectedQuery('/api/assignments', '/api/assignments'), true);
  assert.equal(affectedQuery('/api/dashboard/student', '/api/assignments'), true);
});
test('TEST56: failed operation produces no success invalidation', async () => {
  const socket = await connect(tokens.A);
  await watch(socket, '/api/assignments');
  let received = 0;
  socket.on('sync', () => received++);
  const result = await call('POST', '/api/assignments', tokens.F,
    { subjectId: 'DB', assignmentName: 'Not authorized', section: 'B' });
  assert.equal(result.status, 403);
  await pause(350);
  assert.equal(received, 0);
  socket.disconnect();
});
test('TEST03: deletion invalidates the previous recipients even after the record is gone', async () => {
  const socket = await connect(tokens.A);
  await watch(socket, '/api/assignments');
  const event = changed(socket, '/api/assignments');
  assert.equal((await call('DELETE', `/api/assignments/${master}`, tokens.F)).status, 200);
  await event;
  assert.equal((await call('GET', '/api/assignments', tokens.A)).data.length, 0);
  socket.disconnect();
});
test('TEST59: unsubscribed views are not checked or sent updates', async () => {
  const socket = await connect(tokens.A);
  await watch(socket, '/api/assignments');
  socket.emit('query.unsubscribe', '/api/assignments');
  await pause(100);
  const count = syncMetrics.checks;
  await call('POST', '/api/assignments', tokens.F,
    { subjectId: 'DB', assignmentName: 'After unsubscribe', section: 'A', requestId: 'cleanup' });
  await pause(350);
  assert.equal(syncMetrics.checks, count);
  socket.disconnect();
});

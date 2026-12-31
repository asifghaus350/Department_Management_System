// Bus numbers were unique across all colleges, so a second college could not
// run its own "BUS-01". They are now unique per college, and
// scripts/migrate-bus-numbers.js replaces the old global index in an existing
// database. Isolated databases: dms_busno_<pid>_<timestamp> (API) and
// dms_busmig_<pid>_<timestamp>_<n> (migration script runs).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const { default: app } = await import('../../src/app.js');
const { default: Admin } = await import('../../src/models/Admin.js');
const { default: Bus } = await import('../../src/models/Bus.js');
const { default: Setting } = await import('../../src/models/Setting.js');

const baseUri = (process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const dbName = `dms_busno_${process.pid}_${Date.now()}`;
const script = fileURLToPath(new URL('../../scripts/migrate-bus-numbers.js', import.meta.url));
let server;
let base;
const tokens = {};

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

async function login(username) {
  const res = await call('POST', '/api/auth/login', { json: { usertype: 'admin', username, password: 'pass1234' } });
  assert.equal(res.status, 200, res.text);
  return res.data.token;
}

// Runs the migration against its own isolated database, never the configured one.
let runs = 0;
async function migrationDb(setup) {
  runs += 1;
  const name = `dms_busmig_${process.pid}_${Date.now()}_${runs}`;
  const conn = await mongoose.createConnection(`${baseUri}/${name}`).asPromise();
  const buses = conn.db.collection('buses');
  await buses.createIndex({ busNo: 1 }, { unique: true, name: 'busNo_1' });
  await setup(buses);
  const run = spawnSync(process.execPath, [script], {
    env: { ...process.env, MONGO_URI: `${baseUri}/${name}` }, encoding: 'utf8', timeout: 60000
  });
  const indexes = (await buses.indexes()).map((i) => i.name);
  const rows = await buses.find().sort({ busNo: 1, collegeId: 1 }).toArray();
  await conn.dropDatabase();
  await conn.close();
  return { run, indexes, rows };
}

before(async () => {
  await mongoose.connect(`${baseUri}/${dbName}`);
  await Bus.init();
  const password = await bcrypt.hash('pass1234', 4);
  await Setting.create({ key: 'global' });
  await Admin.create([
    { username: 'ADM', name: 'Main Admin', password, collegeId: 'MAIN' },
    { username: 'ADMB', name: 'Admin B', password, collegeId: 'COL-B' }
  ]);
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.main = await login('ADM');
  tokens.b = await login('ADMB');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe('bus numbers are unique per college', () => {
  test('two colleges can both run BUS-01; the same college cannot add it twice', async () => {
    const bus = { busNo: 'BUS-01', routeName: 'Loop', fee: 1000 };
    assert.equal((await call('POST', '/api/transport/buses', { token: tokens.main, json: bus })).status, 201);
    const other = await call('POST', '/api/transport/buses', { token: tokens.b, json: bus });
    assert.equal(other.status, 201, other.text);
    assert.equal((await call('POST', '/api/transport/buses', { token: tokens.main, json: bus })).status, 409);
    assert.deepEqual((await Bus.find({ busNo: 'BUS-01' }).lean()).map((b) => b.collegeId).sort(), ['COL-B', 'MAIN']);

    const list = await call('GET', '/api/transport/buses', { token: tokens.b });
    assert.deepEqual(list.data.map((b) => b.collegeId), ['COL-B'], 'each college sees its own bus');
  });
});

describe('migrate-bus-numbers script', () => {
  test('marks legacy buses MAIN and replaces the global index', async () => {
    const { run, indexes, rows } = await migrationDb(async (buses) => {
      await buses.insertMany([
        { busNo: 'BUS-01', routeName: 'Legacy' },
        { busNo: 'BUS-02', routeName: 'Null', collegeId: null },
        { busNo: 'BUS-03', routeName: 'B', collegeId: 'COL-B' }
      ]);
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.ok(!indexes.includes('busNo_1'), indexes.join(','));
    assert.ok(indexes.includes('one_bus_no_per_college'), indexes.join(','));
    assert.deepEqual(rows.map((r) => `${r.busNo}:${r.collegeId}`), ['BUS-01:MAIN', 'BUS-02:MAIN', 'BUS-03:COL-B']);
  });

  test('stops without changing the index when a college would have a duplicate', async () => {
    const { run, indexes } = await migrationDb(async (buses) => {
      await buses.dropIndex('busNo_1');
      await buses.insertMany([
        { busNo: 'BUS-09', routeName: 'Legacy' },
        { busNo: 'BUS-09', routeName: 'Main', collegeId: 'MAIN' }
      ]);
      await buses.createIndex({ routeName: 1 }, { name: 'busNo_1' });
    });
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stderr, /MAIN BUS-09/);
    assert.ok(indexes.includes('busNo_1'), 'old index left alone');
    assert.ok(!indexes.includes('one_bus_no_per_college'));
  });
});

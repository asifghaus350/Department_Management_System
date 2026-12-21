import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

async function findMongo() {
  const root = join(process.env.ProgramFiles || 'C:\\Program Files', 'MongoDB', 'Server');
  const versions = existsSync(root) ? await readdir(root) : [];
  versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const installed = versions.map(version => join(root, version, 'bin', 'mongod.exe')).find(existsSync);
  return process.env.MONGOD_PATH || installed || 'mongod.exe';
}

async function availablePort() {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function waitForMongo(mongo) {
  const lines = createInterface({ input: mongo.stdout });
  let lastLine = '';
  let timeout;

  return new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('MongoDB took too long to start.')), 30_000);
    mongo.once('error', reject);
    mongo.once('exit', code => reject(new Error(`MongoDB exited before startup (code ${code}). ${lastLine}`)));
    lines.on('line', line => {
      lastLine = line;
      if (line.includes('"msg":"Waiting for connections"')) resolve();
    });
  }).finally(() => {
    clearTimeout(timeout);
    lines.close();
    mongo.stdout.resume();
  });
}

function completion(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
}

async function run() {
  const tempRoot = await realpath(tmpdir());
  const data = await mkdtemp(join(tempRoot, 'dms-integration-'));
  let mongo;
  let mongoClosed;
  let tests;

  const interrupt = () => {
    tests?.kill();
    mongo?.kill();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  try {
    const port = await availablePort();
    mongo = spawn(await findMongo(), ['--bind_ip', '127.0.0.1', '--port', String(port), '--dbpath', data], {
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    });
    mongoClosed = new Promise(resolve => mongo.once('close', resolve));
    await waitForMongo(mongo);

    const cwd = fileURLToPath(new URL('../', import.meta.url));
    tests = spawn(process.execPath, ['--test', 'tests/integration/*.int.mjs'], {
      cwd,
      env: { ...process.env, TEST_MONGO_URI: `mongodb://127.0.0.1:${port}` },
      stdio: 'inherit',
    });
    process.exitCode = (await completion(tests)) ?? 1;
  } finally {
    mongo?.kill();
    await mongoClosed;
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    if (dirname(await realpath(data)) === tempRoot) {
      await rm(data, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

try {
  await run();
} catch (error) {
  console.error(error.code === 'ENOENT'
    ? 'Could not find mongod.exe. Set MONGOD_PATH to the installed MongoDB executable.'
    : error.message);
  process.exitCode = 1;
}

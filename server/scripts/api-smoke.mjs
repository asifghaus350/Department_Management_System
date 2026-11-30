// Integration smoke test against a running API. Usage: npm run test:api
const base = process.env.API_URL || 'http://localhost:5001/api';
const results = [];

const call = async (path, options = {}) => {
  const response = await fetch(base + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
    }
  });
  const text = await response.text();
  let body = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body };
};

const check = (name, condition, detail) => {
  results.push({ name, ok: !!condition });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const health = await call('/health');
check('API health', health.status === 200 && health.body.status === 'ok');

const logins = {};
for (const [role, username, password] of [
  ['admin', 'admin', 'admin123'],
  ['hod', 'HD1', 'hod123'],
  ['dean', 'DN1', 'dean123'],
  ['faculty', 'FT1', 'faculty123'],
  ['student', '2023CS001', 'student123']
]) {
  const res = await call('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password, usertype: role })
  });
  check(`${role} login`, res.status === 200 && !!res.body.token, res.body.message || '');
  logins[role] = res.body.token;
}
const token = logins.admin;

for (const role of ['admin', 'hod', 'dean', 'faculty', 'student']) {
  const res = await call(`/dashboard/${role}`, { token: logins[role] });
  check(`${role} dashboard`, res.status === 200 && !!res.body, res.body.message || '');
}

const lists = [
  '/courses', '/semesters', '/subjects', '/exams', '/students', '/faculty',
  '/allotments', '/timetable', '/announcements', '/assignments', '/notifications',
  '/events', '/leave-requests', '/materials', '/library/books', '/library/issues',
  '/hostel/rooms', '/hostel/allocations', '/hostel/complaints',
  '/transport/buses', '/transport/passes', '/feedback', '/certificates',
  '/auth/reset-requests', '/results/department'
];
for (const path of lists) {
  const res = await call(path, { token });
  check(`GET ${path}`, res.status === 200, res.body.message || '');
}

const reset = await call('/auth/reset-request', {
  method: 'POST',
  body: JSON.stringify({ username: '2023CS001', usertype: 'student', reason: 'Smoke test' })
});
check('public forgot-password request', reset.status === 201);

check('student blocked from admin list', (await call('/students', { token: logins.student })).status === 403);
check('faculty blocked from certificates', (await call('/certificates', { token: logins.faculty })).status === 403);
check('unauthenticated blocked', (await call('/students')).status === 401);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);

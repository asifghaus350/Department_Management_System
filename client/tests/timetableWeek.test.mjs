// SP-01: the student timetable PDF must export the week the student is
// looking at, not always the current week.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  currentWeekRange, isValidYmd, resolveTimetableRange, timetableExportQuery, timetablePdfFileName
} from '../src/utils/timetableWeek.js';

// A fixed "today": Tuesday 29 December 2026.
const NOW = new Date(2026, 11, 29, 10, 30);

test('SP01-01 a selected future week is exported, not the current week', () => {
  const range = resolveTimetableRange({ from: '2027-01-11', to: '2027-01-17' }, NOW);
  assert.deepEqual(range, { from: '2027-01-11', to: '2027-01-17' });
  const q = new URLSearchParams(timetableExportQuery(range));
  assert.equal(q.get('from'), '2027-01-11');
  assert.equal(q.get('to'), '2027-01-17');
  assert.equal(q.get('format'), 'pdf');
});

test('SP01-02 a selected past week is exported', () => {
  const range = resolveTimetableRange({ from: '2026-12-14', to: '2026-12-20' }, NOW);
  assert.deepEqual(range, { from: '2026-12-14', to: '2026-12-20' });
});

test('SP01-03 with no dates the current Monday to Sunday is used', () => {
  assert.deepEqual(resolveTimetableRange({}, NOW), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(resolveTimetableRange(undefined, NOW), { from: '2026-12-28', to: '2027-01-03' });
});

test('SP01-04 current week is right on a Sunday and on a Monday', () => {
  assert.deepEqual(currentWeekRange(new Date(2027, 0, 3, 23, 59)), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(currentWeekRange(new Date(2026, 11, 28, 0, 1)), { from: '2026-12-28', to: '2027-01-03' });
});

test('SP01-05 a week across a month and year boundary keeps its dates', () => {
  const range = resolveTimetableRange({ from: '2026-12-28', to: '2027-01-03' }, new Date(2027, 5, 1));
  assert.deepEqual(range, { from: '2026-12-28', to: '2027-01-03' });
});

test('SP01-06 the file name names the exported week', () => {
  assert.equal(timetablePdfFileName({ from: '2027-01-11', to: '2027-01-17' }), 'timetable-2027-01-11-to-2027-01-17.pdf');
});

test('SP01-07 only one from, one to and one format are sent, even if filters repeat them', () => {
  const qs = timetableExportQuery({ from: '2027-01-11', to: '2027-01-17' },
    { from: '2020-01-01', to: '2020-01-07', format: 'csv', section: 'A', empty: '' });
  const q = new URLSearchParams(qs);
  assert.deepEqual(q.getAll('from'), ['2027-01-11']);
  assert.deepEqual(q.getAll('to'), ['2027-01-17']);
  assert.deepEqual(q.getAll('format'), ['pdf']);
  assert.equal(q.get('section'), 'A');
  assert.equal(q.has('empty'), false);
});

test('SP01-08 invalid or impossible dates are refused, not rolled over', () => {
  assert.equal(isValidYmd('2027-02-30'), false);
  assert.equal(isValidYmd('2027-13-01'), false);
  assert.equal(isValidYmd('27-01-01'), false);
  assert.equal(isValidYmd('2028-02-29'), true);
  assert.ok(resolveTimetableRange({ from: '2027-02-30', to: '2027-03-07' }, NOW).error);
  assert.ok(resolveTimetableRange({ from: 'abc', to: '2027-01-17' }, NOW).error);
});

test('SP01-09 a half range or a reversed range is refused', () => {
  assert.ok(resolveTimetableRange({ from: '2027-01-11' }, NOW).error);
  assert.ok(resolveTimetableRange({ to: '2027-01-17' }, NOW).error);
  assert.ok(resolveTimetableRange({ from: '2027-01-17', to: '2027-01-11' }, NOW).error);
});

// Source guard: the student page must hand its displayed week to the button.
// This checks the wiring only; it is not a browser test.
test('SP01-10 the student timetable page passes the displayed week to the PDF button', async () => {
  const src = await readFile(new URL('../src/pages/student/Timetable.jsx', import.meta.url), 'utf8');
  assert.match(src, /<TimetablePdfButton\s+from=\{days\[0\]\}\s+to=\{days\[6\]\}\s*\/>/);
  const btn = await readFile(new URL('../src/components/TimetablePdfButton.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(btn, /new Date\(\)/, 'the button must not compute its own week from today');
});

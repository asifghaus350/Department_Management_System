import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultScheme, evaluateEntry, gpa, gradeFor } from '../src/utils/grades.js';

test('default scheme has three components totalling 100', () => {
  const scheme = defaultScheme('BT1');
  assert.equal(scheme.components.length, 3);
  assert.equal(scheme.components.reduce((n, c) => n + c.max, 0), 100);
  assert.equal(scheme.passPercent, 40);
});

test('gradeFor returns F below pass mark and O at 90+', () => {
  assert.deepEqual(gradeFor(39, 40), { grade: 'F', points: 0, pass: false });
  assert.deepEqual(gradeFor(40, 40), { grade: 'P', points: 4, pass: true });
  assert.deepEqual(gradeFor(95, 40), { grade: 'O', points: 10, pass: true });
});

test('evaluateEntry computes percentage and pass status for a complete marksheet entry', () => {
  const scheme = defaultScheme('BT1');
  const scores = new Map([['internal', 18], ['mid', 26], ['end', 44]]);
  const result = evaluateEntry({ scores, absent: false }, scheme);
  assert.equal(result.complete, true);
  assert.equal(result.total, 88);
  assert.equal(result.percentage, 88);
  assert.equal(result.pass, true);
  assert.equal(result.grade, 'A+');
});

test('evaluateEntry marks incomplete and absent entries', () => {
  const scheme = defaultScheme('BT1');
  const incomplete = evaluateEntry({ scores: new Map([['internal', 10]]) }, scheme);
  assert.equal(incomplete.complete, false);
  const absent = evaluateEntry({ scores: new Map([['internal', 20], ['mid', 30], ['end', 50]]), absent: true }, scheme);
  assert.equal(absent.pass, false);
  assert.equal(absent.grade, 'AB');
});

test('gpa computes credit-weighted average', () => {
  assert.equal(gpa([{ credits: 4, points: 10 }, { credits: 2, points: 8 }]), 9.33);
  assert.equal(gpa([]), null);
});

test('controlled credit totals give SGPA 8.31 and weighted CGPA 8.28', () => {
  const semester = [
    { credits: 4, points: 8 }, { credits: 4, points: 9 },
    { credits: 3, points: 7 }, { credits: 2, points: 10 }, { credits: 3, points: 8 }
  ];
  assert.equal(gpa(semester), 8.31); // 133 / 16
  assert.equal(gpa([{ credits: 20, points: 8 }, { credits: 24, points: 8.5 }, ...semester]), 8.28); // 497 / 60
  assert.equal(gpa([{ credits: 0, points: 10 }]), null);
  assert.equal(gpa([{ credits: 4, points: 0 }, { credits: 2, points: 10 }]), 3.33);
  assert.equal(gpa([...semester, { credits: 0, points: 10 }]), 8.31);
});

test('configured component totals do not double count internal assessments', () => {
  const theory = { passPercent: 40, components: [
    { key: 'assignment', max: 10 }, { key: 'mid', max: 20 }, { key: 'external', max: 70 }
  ] };
  const result = evaluateEntry({ scores: { assignment: 8, mid: 16, external: 52 } }, theory);
  assert.equal(result.total, 76);
  assert.equal(result.percentage, 76);
  assert.equal(result.grade, 'A');
  const practical = evaluateEntry({ scores: { internal: 16, external: 21, viva: 4 } }, {
    passPercent: 40, components: [{ key: 'internal', max: 20 }, { key: 'external', max: 25 }, { key: 'viva', max: 5 }]
  });
  assert.equal(practical.total, 41);
  assert.equal(practical.max, 50);
  assert.equal(practical.percentage, 82);
  assert.equal(practical.grade, 'A+');
});

test('grading uses raw percentages, never rounded display values at boundaries', () => {
  for (const [score, grade] of [[0, 'F'], [39.99, 'F'], [40, 'P'], [44.99, 'P'],
    [45, 'C'], [49.99, 'C'], [50, 'B'], [59.99, 'B'], [60, 'B+'],
    [69.99, 'B+'], [70, 'A'], [79.99, 'A'], [80, 'A+'], [89.99, 'A+'], [90, 'O'], [100, 'O']]) {
    assert.equal(gradeFor(score).grade, grade, String(score));
  }
  const result = evaluateEntry({ scores: { exam: 39.99 } }, { passPercent: 40, components: [{ key: 'exam', max: 100 }] });
  assert.equal(result.percentage, 40); // Display rounding does not grant a pass.
  assert.equal(result.pass, false);
});

test('missing and invalid assessments cannot become a passing completed result', () => {
  const scheme = { passPercent: 40, components: [{ key: 'exam', max: 100 }] };
  for (const value of [undefined, null, '', 'invalid', -1, 101, Infinity]) {
    const result = evaluateEntry({ scores: { exam: value } }, scheme);
    assert.equal(result.complete, false);
    assert.equal(result.pass, false);
  }
  assert.equal(evaluateEntry({ scores: { exam: 0 } }, scheme).complete, true);
});

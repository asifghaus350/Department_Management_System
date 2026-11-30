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

// Regression tests for the Student Results render normalisers.
// The original blank-page bug was `(result.components || []).map is not a
// function` — these tests pin the exact shapes that used to break it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  asArray, asObject, asNumber, componentsOf, subjectOf, normalizeResults, display
} = await import('../../client/src/utils/resultView.js');

test('asArray always returns an array for arrays, objects, Maps, null and undefined', () => {
  assert.deepEqual(asArray([{ key: 'a' }]), [{ key: 'a' }]);
  assert.deepEqual(asArray({ a: { name: 'Internal' } }), [{ key: 'a', name: 'Internal' }]);
  assert.deepEqual(asArray(new Map([['a', 24]])), [{ key: 'a', value: 24 }]);
  assert.deepEqual(asArray(null), []);
  assert.deepEqual(asArray(undefined), []);
  assert.deepEqual(asArray(42), []);
});

test('componentsOf handles the buggy nested internalSnapshot object without throwing', () => {
  // This is the exact object that used to reach .map() in Results.jsx line 122.
  const buggy = { totalInternal: 24, maxInternal: 30, components: { internal: 24 } };
  const components = componentsOf({ components: buggy });
  assert.ok(Array.isArray(components));
  assert.equal(components.length, 3); // the object's own keys become rows
  assert.ok(components.every((c) => typeof c.name === 'string'));
});

test('componentsOf prefers valid array definitions and uses scheme fallback', () => {
  const defs = [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }];
  assert.deepEqual(componentsOf({ components: defs }), defs.map((c) => ({ ...c, type: '' })));
  assert.deepEqual(componentsOf({}, { components: defs }), defs.map((c) => ({ ...c, type: '' })));
  assert.deepEqual(componentsOf({ components: null }), []);
});

test('subjectOf preserves zero, keeps pending as null and maps nested parts', () => {
  const components = [
    { key: 'internal', name: 'Internal', max: 30, type: '' },
    { key: 'external', name: 'External', max: 70, type: '' }
  ];
  const complete = subjectOf({
    subjectId: 'DBMS', name: 'Database Systems', credits: 4,
    internal: 24, external: 52, total: 76, max: 100, percentage: 76,
    grade: 'A', points: 8, pass: true,
    parts: [{ key: 'internal', score: 24 }, { key: 'external', score: 52 }]
  }, components);
  assert.equal(complete.total, 76);
  assert.deepEqual(complete.parts.map((p) => p.score), [24, 52]);

  const pending = subjectOf({ subjectId: 'DBMS', internal: 24, external: null, total: null, status: 'Result Awaited' }, components);
  assert.equal(pending.internal, 24, 'published internal marks survive');
  assert.equal(pending.external, null, 'pending is never converted to 0');
  assert.equal(pending.total, null);
  assert.equal(pending.pass, false);

  const zero = subjectOf({ subjectId: 'DBMS', internal: 0, external: 40, total: 40, max: 100, percentage: 40, pass: true }, components);
  assert.equal(zero.internal, 0, 'zero is a valid published score');
  assert.equal(zero.total, 40);
});

test('normalizeResults handles empty, null and legacy payloads without throwing', () => {
  assert.equal(normalizeResults(null).results.length, 0);
  assert.equal(normalizeResults({}).results.length, 0);

  const legacy = normalizeResults({
    student: { rollno: 'S1', name: 'Student One' },
    results: [{
      semesterId: 'S3', semesterName: 'Semester 3',
      components: new Map([['internal', { name: 'Internal', max: 30 }], ['external', { name: 'External', max: 70 }]]),
      subjects: [{
        subjectId: 'DBMS', marks: 76, max: 100, percentage: 76, grade: 'A', passed: true,
        parts: [{ key: 'internal', score: 24 }, { key: 'external', score: 52 }]
      }]
    }]
  });
  assert.equal(legacy.results.length, 1);
  assert.ok(Array.isArray(legacy.results[0].components));
  assert.equal(legacy.results[0].subjects[0].total, 76);
  assert.deepEqual(legacy.results[0].subjects[0].parts.map((p) => p.score), [24, 52]);
});

test('normalizeResults keeps absent, withheld, failed and revised status intact', () => {
  const payload = normalizeResults({
    student: { rollno: 'S1', name: 'Student One' },
    results: [{
      semesterId: 'S3', semesterName: 'Semester 3', version: 3, previousVersion: 2, revised: true,
      components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }],
      subjects: [
        { subjectId: 'A', name: 'Absent', absent: true, status: 'Absent' },
        { subjectId: 'W', name: 'Withheld', withheld: true, status: 'Withheld' },
        { subjectId: 'F', name: 'Failed', total: 35, max: 100, percentage: 35, grade: 'F', pass: false }
      ]
    }]
  });
  const subjects = payload.results[0].subjects;
  assert.equal(subjects[0].status, 'Absent');
  assert.equal(subjects[1].status, 'Withheld');
  assert.equal(subjects[1].total, null, 'withheld marks are not disclosed');
  assert.equal(subjects[2].pass, false);
  assert.equal(payload.results[0].version, 3);
  assert.equal(payload.results[0].withheld, true);
});

test('asNumber and display never emit NaN or undefined text', () => {
  assert.equal(asNumber('0'), 0);
  assert.equal(asNumber(null), null);
  assert.equal(asNumber('abc'), null);
  assert.equal(display(undefined), '—');
  assert.equal(display(0), '0');
  assert.equal(display(Number.NaN), '—');
  assert.deepEqual(asObject([{ key: 'internal', score: 24 }]), { internal: 24 });
});

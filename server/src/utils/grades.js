// 10-point grading used by most Indian universities (UGC CBCS style).
export const GRADE_SCALE = [
  { min: 90, grade: 'O', points: 10 },
  { min: 80, grade: 'A+', points: 9 },
  { min: 70, grade: 'A', points: 8 },
  { min: 60, grade: 'B+', points: 7 },
  { min: 50, grade: 'B', points: 6 },
  { min: 45, grade: 'C', points: 5 },
  { min: 40, grade: 'P', points: 4 }
];

export const DEFAULT_COMPONENTS = [
  { key: 'internal', name: 'Internal', max: 20 },
  { key: 'mid', name: 'Mid-sem', max: 30 },
  { key: 'end', name: 'End-sem', max: 50 }
];

export function defaultScheme(semesterId) {
  return { semesterId, components: DEFAULT_COMPONENTS, passPercent: 40, published: false, publishedAt: null };
}

export function gradeFor(percentage, passPercent = 40) {
  if (percentage < passPercent) return { grade: 'F', points: 0, pass: false };
  const row = GRADE_SCALE.find((g) => percentage >= g.min) || { grade: 'P', points: 4 };
  return { grade: row.grade, points: row.points, pass: true };
}

const scoreOf = (scores, key) => {
  if (!scores) return undefined;
  return typeof scores.get === 'function' ? scores.get(key) : scores[key];
};

// entry: { scores, absent }  scheme: { components, passPercent }
export function evaluateEntry(entry, scheme) {
  const max = scheme.components.reduce((n, c) => n + c.max, 0);
  const parts = scheme.components.map((c) => ({
    key: c.key,
    name: c.name,
    max: c.max,
    score: scoreOf(entry?.scores, c.key) ?? null
  }));
  const complete = parts.length > 0 && parts.every((p) => p.score !== null && p.score !== undefined
    && p.score !== '' && Number.isFinite(Number(p.score)) && Number(p.score) >= 0 && Number(p.score) <= p.max);
  const total = parts.reduce((n, p) => n + (Number(p.score) || 0), 0);
  const percentage = max ? Math.round((total / max) * 1000) / 10 : 0;
  const result = entry?.absent
    ? { grade: 'AB', points: 0, pass: false }
    : !complete ? { grade: '', points: 0, pass: false }
      : gradeFor(max ? total / max * 100 : 0, scheme.passPercent);
  return { parts, total, max, percentage, complete, absent: Boolean(entry?.absent), ...result };
}

// Non-credit subjects never acquire invented academic weight.
export function gpa(rows) {
  const applicable = rows.filter((r) => Number.isFinite(r.credits) && r.credits > 0 && Number.isFinite(r.points));
  if (!applicable.length) return null;
  const sumW = applicable.reduce((n, r) => n + r.credits, 0);
  const sum = applicable.reduce((n, r) => n + r.credits * r.points, 0);
  return Math.round((sum / sumW) * 100) / 100;
}

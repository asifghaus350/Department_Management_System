import ResultPublication from '../models/ResultPublication.js';
import Notification from '../models/Notification.js';

const STUDENT_MAPS = ['internalSnapshot', 'externalMarks', 'finalTotals'];

// One publication holds a semester's result for every batch that took it.
// A new version is built from the students in the semester today, so a
// student who has since been promoted, or an earlier batch, is not in it.
// Those students keep their published rows (X1): every row of a student who
// is absent from the new rows is carried forward, marked with the version it
// came from. Only rows of the same scope are carried; an internal row never
// becomes part of a final result. A student who is in the new rows gets
// exactly the new rows.
export function carryForwardRows(fields, previous) {
  if (!previous?.rows?.length || !Array.isArray(fields.rows)) return fields;
  if ((previous.scope || 'internal') !== (fields.scope || 'internal')) return fields;
  const present = new Set(fields.rows.map((row) => row.rollno));
  const carried = previous.rows.filter((row) => row.rollno && !present.has(row.rollno));
  if (!carried.length) return fields;
  const next = {
    ...fields,
    rows: [...fields.rows, ...carried.map((row) => ({
      ...row, carriedFromVersion: row.carriedFromVersion ?? previous.version ?? 1
    }))]
  };
  const rollnos = new Set(carried.map((row) => row.rollno));
  for (const key of STUDENT_MAPS) {
    const before = previous[key] instanceof Map ? Object.fromEntries(previous[key]) : previous[key];
    if (!before || typeof before !== 'object' || !fields[key] || typeof fields[key] !== 'object') continue;
    const after = fields[key] instanceof Map ? Object.fromEntries(fields[key]) : { ...fields[key] };
    for (const rollno of rollnos) {
      if (before[rollno] !== undefined && after[rollno] === undefined) after[rollno] = before[rollno];
    }
    next[key] = after;
  }
  return next;
}

// Standalone MongoDB compatible: snapshot + revision append are one document write.
// A stale publisher must retry rather than replace a newer authorized publication.
/**
 * X2: tells each student whose own result changed in a new version. A student
 * is told when their rows differ from the previous version and they have
 * something to see (a published or absent subject in a final result, any row
 * in an internal result). The first time it is "published", afterwards
 * "revised"; rows carried forward unchanged (X1) send nothing. Returns the
 * roll numbers notified. Revaluation decisions notify on their own.
 */
export async function notifyResultChanges(previous, saved, { createdBy = 'system', collegeId = 'MAIN' } = {}) {
  if (!saved?.rows?.length || (previous && saved.version === previous.version)) return [];
  const scope = saved.scope || 'internal';
  const visible = (row) => scope === 'internal' || ['Published', 'Absent'].includes(row.status);
  const group = (rows) => {
    const map = new Map();
    for (const row of rows || []) {
      if (!row?.rollno) continue;
      const { carriedFromVersion, ...rest } = row;
      if (!map.has(row.rollno)) map.set(row.rollno, []);
      map.get(row.rollno).push({ ...rest, _carried: carriedFromVersion != null });
    }
    return map;
  };
  const key = (rows) => JSON.stringify(rows.map(({ _carried, ...r }) => r)
    .sort((a, b) => String(a.subjectId).localeCompare(String(b.subjectId))));
  const sameScope = previous && previous.published !== false && (previous.scope || 'internal') === scope;
  const before = sameScope ? group(previous.rows) : new Map();
  const after = group(saved.rows);
  const label = scope === 'final' ? 'Result' : 'Internal result';
  const docs = [];
  for (const [rollno, rows] of after) {
    if (rows.every((r) => r._carried) || !rows.some(visible)) continue;
    const earlier = before.get(rollno) || [];
    if (earlier.length && key(earlier) === key(rows)) continue;
    const revised = earlier.some(visible);
    docs.push({
      title: `${label} ${revised ? 'revised' : 'published'}`,
      message: revised
        ? `Your ${label.toLowerCase()} for ${saved.semesterId} has been revised (version ${saved.version}). View your marks.`
        : `Your ${label.toLowerCase()} for ${saved.semesterId} has been published. View your marks${scope === 'final' ? ' and grade card' : ''}.`,
      audience: 'student',
      recipient: rollno,
      category: 'result',
      link: `/student/results?semesterId=${encodeURIComponent(saved.semesterId)}`,
      recordId: saved.semesterId,
      collegeId: collegeId || 'MAIN',
      createdBy
    });
  }
  if (docs.length) await Notification.insertMany(docs);
  return docs.map((d) => d.recipient);
}

export async function storePublication(incoming, previous) {
  if (previous?.scope === 'final' && incoming.scope === 'internal') {
    const error = new Error('A final result already exists. Internal publication cannot replace it.');
    error.status = 409;
    throw error;
  }
  const fields = carryForwardRows(incoming, previous);
  const canonical = (value) => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
      .filter((key) => value[key] !== undefined).map((key) => [key, canonical(value[key])])) : value;
  const content = (value) => JSON.stringify(canonical([value.scope, value.sessionId || '',
    value.rows, value.schemeSnapshot]));
  if (previous && previous.published !== false && content(previous) === content(fields)) return previous;
  const now = new Date();
  const next = { ...fields, published: true, publishedAt: now,
    version: (previous?.version || 0) + 1, previousVersion: previous?.version || null,
    revisedAt: previous ? now : null };
  if (!previous) {
    try { return (await ResultPublication.create(next)).toObject(); }
    catch (error) {
      if (error.code !== 11000) throw error;
      error.status = 409;
      throw error;
    }
  }
  const { revisions, _id, __v, ...snapshot } = previous;
  const saved = await ResultPublication.findOneAndUpdate(
    { _id, version: previous.version },
    { $set: next, $push: { revisions: snapshot } },
    { new: true, runValidators: true }
  ).lean();
  if (!saved) {
    const error = new Error('Result changed during processing. Reload and retry.');
    error.status = 409;
    throw error;
  }
  return saved;
}

import ResultPublication from '../models/ResultPublication.js';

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

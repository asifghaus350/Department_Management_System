import ResultPublication from '../models/ResultPublication.js';

// Standalone MongoDB compatible: snapshot + revision append are one document write.
// A stale publisher must retry rather than replace a newer authorized publication.
export async function storePublication(fields, previous) {
  if (previous?.scope === 'final' && fields.scope === 'internal') {
    const error = new Error('A final result already exists. Internal publication cannot replace it.');
    error.status = 409;
    throw error;
  }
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

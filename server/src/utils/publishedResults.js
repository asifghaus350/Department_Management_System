import ResultPublication from '../models/ResultPublication.js';

// Whether a row of a published result counts as a final, visible mark for the
// student: not withheld, not still pending, and (for a final-scope result)
// with its external marks in. A legacy marks-only row is complete. The same
// rule as the Results page.
export function countsAsPublished(publication, row) {
  if (!row || /withheld|^pending/i.test(String(row.status || ''))) return false;
  const legacy = row.totalMarks === undefined && row.marks !== undefined && row.marks !== null;
  const external = row.externalMarks ?? row.external;
  return legacy || publication.scope !== 'final' || Boolean(row.absent) || (external !== undefined && external !== null);
}

/**
 * Overall percentage of each student from their published results: the mean
 * of their counted subject percentages across all published publications.
 * null when a student has no counted published result yet.
 */
export async function publishedPercentages(rollnos) {
  const wanted = new Set(rollnos);
  const totals = new Map();
  if (!wanted.size) return {};
  const publications = await ResultPublication.find({ 'rows.rollno': { $in: [...wanted] }, published: { $ne: false } })
    .select('scope rows').lean();
  for (const publication of publications) {
    for (const row of publication.rows || []) {
      if (!wanted.has(row?.rollno) || !countsAsPublished(publication, row)) continue;
      const pct = Number(row.percentage);
      if (!Number.isFinite(pct)) continue;
      const t = totals.get(row.rollno) || { sum: 0, n: 0 };
      t.sum += pct; t.n += 1;
      totals.set(row.rollno, t);
    }
  }
  return Object.fromEntries([...wanted].map((rollno) => {
    const t = totals.get(rollno);
    return [rollno, t ? Math.round((t.sum / t.n) * 10) / 10 : null];
  }));
}

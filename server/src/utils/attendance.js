// Attendance percentage helpers. Institutional thresholds are configuration
// driven; `DEFAULT_MIN_ATTENDANCE` remains only as a legacy fallback for old
// callers that do not pass the configured setting. Reporting code passes the
// configured value (or null when the institution has not configured one) and
// never assumes 75%.
export const DEFAULT_MIN_ATTENDANCE = 75;

export function resolveThreshold(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const setting = Number(value.minAttendance);
    return Number.isFinite(setting) && setting >= 0 && setting <= 100 ? setting : null;
  }
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

// Minimum additional fully attended classes needed to reach the threshold:
// ceil((ratio * total - credited) / (1 - ratio)), clamped at 0. `present` is
// the credited class count (may be fractional with weighted Late credit).
// A 100 % requirement can never be recovered once a class is missed, so it
// returns null (not achievable) instead of a misleading number.
export function classesNeeded(present, total, threshold = DEFAULT_MIN_ATTENDANCE) {
  const t = resolveThreshold(threshold);
  if (t === null) return null;
  if (!total || present / total >= t / 100) return 0;
  if (t >= 100) return null;
  const ratio = t / 100;
  // Work in hundredths so floating-point noise cannot add a phantom class.
  const needed = Math.ceil(Math.round(((ratio * total - present) / (1 - ratio)) * 1e6) / 1e6);
  return Math.max(0, needed);
}

/**
 * Recovery projection against the remaining scheduled classes. Only valid
 * for the equal-weight class-count basis; returns feasibility honestly.
 */
export function recoveryProjection({ credited, total, threshold, remaining = null }) {
  const t = resolveThreshold(threshold);
  if (t === null) return { configured: false, needed: null, feasible: null, projection: true };
  const needed = classesNeeded(credited, total, t);
  if (needed === null) return { configured: true, needed: null, feasible: false, projection: true, reason: 'A 100% requirement cannot be recovered after a missed class' };
  if (remaining === null || remaining === undefined) return { configured: true, needed, feasible: null, projection: true };
  const best = total + remaining ? (credited + remaining) / (total + remaining) : 0;
  return {
    configured: true, needed, remaining, projection: true,
    feasible: needed <= remaining,
    bestPossiblePercentage: Math.round(best * 1000) / 10
  };
}

// Classes a student can still skip and stay at or above the threshold.
export function classesCanMiss(present, total, threshold = DEFAULT_MIN_ATTENDANCE) {
  const t = resolveThreshold(threshold);
  if (t === null) return null;
  if (!total || present / total < t / 100) return 0;
  const ratio = t / 100;
  return Math.max(0, Math.floor(present / ratio - total));
}

const percent = (present, total) => (total ? Math.round((present / total) * 100) : null);

// records: Attendance docs of ONE student; subjects: Subject docs.
export function summarizeAttendance(records, subjects, threshold = DEFAULT_MIN_ATTENDANCE) {
  const configured = resolveThreshold(threshold);
  const bySubject = subjects.map((subject) => {
    const own = records.filter((r) => r.subjectId === subject.subjectId);
    const total = own.length;
    const present = own.filter((r) => r.status === 'Present').length;
    const percentage = percent(present, total);
    return {
      subjectId: subject.subjectId,
      subjectName: subject.name,
      total,
      present,
      absent: total - present,
      percentage,
      short: configured !== null && total > 0 && percentage < configured,
      needed: classesNeeded(present, total, configured),
      canMiss: classesCanMiss(present, total, configured)
    };
  });
  const total = bySubject.reduce((n, s) => n + s.total, 0);
  const present = bySubject.reduce((n, s) => n + s.present, 0);
  return {
    threshold: configured,
    subjects: bySubject,
    overall: {
      total,
      present,
      absent: total - present,
      percentage: percent(present, total)
    }
  };
}

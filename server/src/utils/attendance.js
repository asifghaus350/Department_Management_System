export const DEFAULT_MIN_ATTENDANCE = 75;

// Classes a student must attend in a row to reach the threshold.
export function classesNeeded(present, total, threshold = DEFAULT_MIN_ATTENDANCE) {
  const t = threshold / 100;
  if (!total || present / total >= t) return 0;
  return Math.ceil((t * total - present) / (1 - t));
}

// Classes a student can still skip and stay at or above the threshold.
export function classesCanMiss(present, total, threshold = DEFAULT_MIN_ATTENDANCE) {
  const t = threshold / 100;
  if (!total || present / total < t) return 0;
  return Math.max(0, Math.floor(present / t - total));
}

// records: Attendance docs of ONE student; subjects: Subject docs.
export function summarizeAttendance(records, subjects, threshold = DEFAULT_MIN_ATTENDANCE) {
  const bySubject = subjects.map((subject) => {
    const own = records.filter((r) => r.subjectId === subject.subjectId);
    const total = own.length;
    const present = own.filter((r) => r.status === 'Present').length;
    const percentage = total ? Math.round((present / total) * 100) : null;
    return {
      subjectId: subject.subjectId,
      subjectName: subject.name,
      total,
      present,
      absent: total - present,
      percentage,
      short: total > 0 && percentage < threshold,
      needed: classesNeeded(present, total, threshold),
      canMiss: classesCanMiss(present, total, threshold)
    };
  });
  const total = bySubject.reduce((n, s) => n + s.total, 0);
  const present = bySubject.reduce((n, s) => n + s.present, 0);
  return {
    threshold,
    subjects: bySubject,
    overall: {
      total,
      present,
      absent: total - present,
      percentage: total ? Math.round((present / total) * 100) : null
    }
  };
}

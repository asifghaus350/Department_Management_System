// Shared overlap rules for timetable save (admin draft) and publish (HOD).
const order = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

export function minutes(value) {
  const match = String(value || '').match(/(\d{1,2})[:.](\d{2})\s*(AM|PM)?/i);
  if (!match) return null;
  let hours = Number(match[1]);
  if (match[3]) {
    hours %= 12;
    if (match[3].toUpperCase() === 'PM') hours += 12;
  }
  return hours * 60 + Number(match[2]);
}

export function rangeOf(slot) {
  const start = minutes(slot.startTime);
  const end = minutes(slot.endTime);
  if (start !== null && end !== null) return { start, end };
  const parts = String(slot.time || '').split(/\s*[-–]\s*/);
  const s = minutes(parts[0]);
  const e = parts[1] ? minutes(parts[1]) : null;
  return { start: s, end: e ?? (s === null ? null : s + 60) };
}

const same = (a, b) => Boolean(String(a || '').trim()) && String(a).trim().toUpperCase() === String(b || '').trim().toUpperCase();
const overlaps = (a, b) => a.start !== null && b.start !== null && a.start < b.end && b.start < a.end;

/**
 * facultyFor(subjectId) -> [facultyId] from approved allocations.
 * Returns the conflicting slot or null; the caller decides the HTTP status.
 */
export function findClash(slot, candidates, facultyFor) {
  const mine = rangeOf(slot);
  if (mine.start === null) return null;
  return candidates.find((other) => {
    if (String(other.day).toUpperCase() !== String(slot.day).toUpperCase()) return false;
    if (!overlaps(mine, rangeOf(other))) return false;
    if (same(slot.roomno, other.roomno)) return true;
    if (same(slot.section, other.section)) return true;
    if (same(slot.labGroup, other.labGroup)) return true;
    const mineFaculty = facultyFor(slot.subjectId);
    return mineFaculty.some((id) => facultyFor(other.subjectId).includes(id));
  }) || null;
}

export const sortByDayTime = (rows) => [...rows].sort(
  (a, b) => order.indexOf(String(a.day).toUpperCase()) - order.indexOf(String(b.day).toUpperCase())
    || (rangeOf(a).start ?? 9999) - (rangeOf(b).start ?? 9999)
);

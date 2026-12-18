import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';

// Index matches Date#getDay().
export const DAY_KEYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const WEEK_ORDER = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const isYmd = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));

export function parseYmd(value) {
  if (!isYmd(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function toMinutes(value) {
  const match = String(value || '').match(/(\d{1,2})[:.](\d{2})\s*(AM|PM)?/i);
  if (!match) return null;
  let hours = Number(match[1]);
  if (match[3]) {
    hours %= 12;
    if (match[3].toUpperCase() === 'PM') hours += 12;
  }
  return hours * 60 + Number(match[2]);
}

function timeParts(start, end, fallback) {
  if (start) {
    const s = toMinutes(start);
    const e = toMinutes(end);
    return { label: end ? `${start} - ${end}` : start, startMin: s, endMin: e ?? (s === null ? null : s + 60) };
  }
  const [first, second] = String(fallback || '').split(/\s*[-–]\s*/);
  const s = toMinutes(first);
  const e = toMinutes(second);
  return { label: fallback || '', startMin: s, endMin: e ?? (s === null ? null : s + 60) };
}

const same = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
const blank = (v) => !String(v || '').trim();

export const isPublished = (slot) => slot.status === 'Approved' && Boolean(slot.publishedAt);

// Section A + lab group A2 sees common (no section) classes, section A lectures,
// and only the A2 practicals. Batch/programme filters apply only when both the
// slot and the student carry that context (legacy records stay readable).
export function slotAppliesTo(slot, placement) {
  const sectionOk = blank(slot.section) || same(slot.section, placement.section);
  const labOk = blank(slot.labGroup) || same(slot.labGroup, placement.labGroup);
  const batch = placement.batch || placement.batchId || '';
  const programme = placement.programmeId || placement.programmeApprovalId || '';
  const batchOk = blank(slot.batch) || blank(batch) || same(slot.batch, batch);
  const programmeOk = blank(slot.programmeId) || blank(programme) || same(slot.programmeId, programme);
  return sectionOk && labOk && batchOk && programmeOk;
}

function activeOn(allocation, date) {
  const t = date.getTime();
  if (allocation.startDate && new Date(allocation.startDate).setHours(0, 0, 0, 0) > t) return false;
  if (allocation.endDate && new Date(allocation.endDate).setHours(23, 59, 59, 999) < t) return false;
  return true;
}

// Faculty for a class, from the HOD's approved teaching allocation.
// Falls back to the plain subject allotment when no allocation exists.
export async function facultyResolver(subjectIds, semesterId, collegeId = 'MAIN') {
  const collegeFilter = { collegeId: collegeIdQuery(collegeId) };
  const [allocations, allotments] = await Promise.all([
    TeachingAllocation.find({ subjectId: { $in: subjectIds }, status: 'Approved', ...collegeFilter, ...(semesterId ? { semesterId } : {}) }).lean(),
    FacultySubject.find({ subjectId: { $in: subjectIds } }).lean()
  ]);
  const ids = [...new Set([...allocations.map((a) => a.facultyId), ...allotments.map((a) => a.facultyId)])];
  const faculty = await Faculty.find({ facultyId: { $in: ids }, ...collegeFilter })
    .select('facultyId name email cabin officeHours -_id').lean();
  const fMap = Object.fromEntries(faculty.map((f) => [f.facultyId, f]));
  const person = (id, fallbackName) => fMap[id] || { facultyId: id, name: fallbackName || id };

  // { subjectId, section, labGroup } -> [faculty]
  return function resolve({ subjectId, section, labGroup }, date = new Date()) {
    const forSubject = allocations.filter((a) => a.subjectId === subjectId && activeOn(a, date));
    if (forSubject.length) {
      const sectionMatch = forSubject.filter((a) => blank(a.section) || blank(section) || same(a.section, section));
      let chosen = [];
      if (!blank(labGroup)) chosen = sectionMatch.filter((a) => same(a.labGroup, labGroup));
      if (!chosen.length) chosen = sectionMatch.filter((a) => blank(a.labGroup));
      if (!chosen.length) chosen = sectionMatch;
      const unique = [...new Map(chosen.map((a) => [a.facultyId, a])).values()];
      return unique.map((a) => ({ ...person(a.facultyId, a.facultyName), labGroup: a.labGroup || '' }));
    }
    return allotments.filter((a) => a.subjectId === subjectId).map((a) => person(a.facultyId));
  };
}

const sortSlots = (a, b) =>
  WEEK_ORDER.indexOf(a.day) - WEEK_ORDER.indexOf(b.day) || (a.startMin ?? 9999) - (b.startMin ?? 9999);

/**
 * Timetable for one placement (semester + section + lab group).
 * Returns the published weekly pattern and dated sessions with one-day changes applied.
 */
export async function buildSchedule(placement, { from = new Date(), days = 7, collegeId = 'MAIN', rollno = '' } = {}) {
  const { semesterId } = placement;
  const allSlots = semesterId
    ? await Timetable.find({ semesterId, collegeId: collegeIdQuery(collegeId) }).lean()
    : [];
  const published = allSlots.filter(isPublished);
  let mine = published.filter((slot) => slotAppliesTo(slot, placement));
  // An elective is visible only to a student whose registration was approved.
  if (rollno && semesterId && mine.length) {
    const electives = await Subject.find({ semesterId, type: 'Elective' }).select('subjectId -_id').lean();
    const electiveIds = new Set(electives.map((s) => s.subjectId));
    if (electiveIds.size) {
      const approved = await ElectiveRegistration.find({ rollno, semesterId, status: 'Approved' })
        .select('subjectId -_id').lean();
      const allowed = new Set(approved.map((r) => r.subjectId));
      mine = mine.filter((slot) => !electiveIds.has(slot.subjectId) || allowed.has(slot.subjectId));
    }
  }
  const pendingCount = allSlots.filter((s) => !isPublished(s) && s.status !== 'Rejected').length;

  const subjectIds = [...new Set(mine.map((s) => s.subjectId).filter(Boolean))];
  const [subjects, resolve] = await Promise.all([
    Subject.find({ subjectId: { $in: subjectIds } }).select('subjectId name type -_id').lean(),
    facultyResolver(subjectIds, semesterId, collegeId)
  ]);
  const sMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));

  const decorate = (slot, date) => {
    const t = timeParts(slot.startTime, slot.endTime, slot.time);
    return {
      slotId: String(slot._id),
      day: slot.day,
      subjectId: slot.subjectId || '',
      subjectName: sMap[slot.subjectId]?.name || slot.subjectId || 'Class',
      classType: slot.classType || 'Lecture',
      time: t.label,
      startMin: t.startMin,
      endMin: t.endMin,
      room: slot.roomno || '',
      section: slot.section || '',
      labGroup: slot.labGroup || '',
      faculty: resolve({ subjectId: slot.subjectId, section: slot.section || placement.section, labGroup: slot.labGroup }, date)
        .map((f) => f.name)
    };
  };

  const weekly = mine.map((slot) => decorate(slot, new Date())).sort(sortSlots);

  // Dated sessions for [from, from + days)
  const start = new Date(from);
  start.setHours(0, 0, 0, 0);
  const dates = Array.from({ length: Math.max(1, Math.min(days, 42)) }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });
  const dateKeys = dates.map(ymd);
  const slotIds = mine.map((s) => s._id);
  const changes = slotIds.length
    ? await TimetableChange.find({
      slotId: { $in: slotIds },
      $or: [{ date: { $in: dateKeys } }, { newDate: { $in: dateKeys } }]
    }).lean()
    : [];
  const changeAt = Object.fromEntries(changes.map((c) => [`${c.slotId}|${c.date}`, c]));
  const slotById = Object.fromEntries(mine.map((s) => [String(s._id), s]));

  const sessions = [];
  dates.forEach((date, i) => {
    const key = dateKeys[i];
    const dayKey = DAY_KEYS[date.getDay()];
    mine.filter((slot) => slot.day === dayKey).forEach((slot) => {
      const base = { ...decorate(slot, date), date: key, status: 'Scheduled', note: '' };
      const change = changeAt[`${slot._id}|${key}`];
      if (change) {
        base.note = change.reason || '';
        if (change.type === 'Cancelled') base.status = 'Cancelled';
        if (change.type === 'Changed') {
          base.status = 'Changed';
          if (change.roomno && change.roomno !== base.room) {
            base.originalRoom = base.room;
            base.room = change.roomno;
          }
          if (change.substituteFacultyId || change.substituteFacultyName) {
            base.originalFaculty = base.faculty;
            base.faculty = [change.substituteFacultyName || change.substituteFacultyId];
            base.substitute = true;
          }
        }
        if (change.type === 'Rescheduled') {
          base.status = 'Rescheduled';
          base.movedTo = { date: change.newDate, time: [change.newStartTime, change.newEndTime].filter(Boolean).join(' - ') };
        }
      }
      sessions.push(base);
    });
  });

  // Sessions moved into this window from another date.
  changes
    .filter((c) => c.type === 'Rescheduled' && dateKeys.includes(c.newDate))
    .forEach((c) => {
      const slot = slotById[String(c.slotId)];
      if (!slot) return;
      const date = parseYmd(c.newDate);
      const t = timeParts(c.newStartTime, c.newEndTime, slot.time);
      const base = decorate(slot, date);
      sessions.push({
        ...base,
        day: DAY_KEYS[date.getDay()],
        date: c.newDate,
        time: t.label,
        startMin: t.startMin,
        endMin: t.endMin,
        room: c.roomno || base.room,
        faculty: c.substituteFacultyId || c.substituteFacultyName
          ? [c.substituteFacultyName || c.substituteFacultyId] : base.faculty,
        substitute: Boolean(c.substituteFacultyId || c.substituteFacultyName),
        status: 'Moved',
        movedFrom: c.date,
        note: c.reason || ''
      });
    });

  sessions.sort((a, b) => a.date.localeCompare(b.date) || (a.startMin ?? 9999) - (b.startMin ?? 9999));

  return {
    // published: something is live for this student; pending: the department is still preparing it.
    published: mine.length > 0,
    pending: !mine.length && pendingCount > 0,
    weekly,
    sessions,
    from: dateKeys[0],
    to: dateKeys[dateKeys.length - 1]
  };
}

// The next class that has not finished yet (today or later).
export function nextSession(sessions, now = new Date()) {
  const today = ymd(now);
  const minutes = now.getHours() * 60 + now.getMinutes();
  const live = sessions.filter((s) => !['Cancelled', 'Rescheduled'].includes(s.status));
  const next = live.find((s) => s.date > today || (s.date === today && (s.endMin ?? s.startMin ?? 0) > minutes));
  if (!next) return null;
  return { ...next, ongoing: next.date === today && next.startMin !== null && next.startMin <= minutes };
}

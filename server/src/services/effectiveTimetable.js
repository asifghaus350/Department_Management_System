/**
 * Step 04.4 — centralized effective timetable resolver.
 *
 * One authoritative read model for students, faculty, HOD, Dean, admin,
 * attendance and workload. It combines the published permanent weekly
 * Timetable with approved occurrence-specific TimetableChange records without
 * ever mutating the permanent slot or the permanent teaching allocation.
 */
import Timetable from '../models/Timetable.js';
import TimetableChange, { EFFECTIVE_CHANGE_STATUSES } from '../models/TimetableChange.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import AttendanceSession from '../models/AttendanceSession.js';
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

/** A change is in force only after backend approval (legacy rows default Approved). */
export function isEffectiveChange(change) {
  if (!change) return false;
  if (change.active === false) return false;
  const status = String(change.status || '').trim();
  if (!status) return true;
  return EFFECTIVE_CHANGE_STATUSES.includes(status);
}

/** Mongo filter matching effective (approved) changes, including legacy rows. */
export const effectiveChangeFilter = () => ({
  active: { $ne: false },
  $or: [
    { status: { $in: EFFECTIVE_CHANGE_STATUSES } },
    { status: { $exists: false } },
    { status: null },
    { status: '' }
  ]
});

export const occurrenceKeyFor = (slotId, date) => `${String(slotId)}|${date}`;

export function changeTypeOf(change) {
  const type = String(change?.type || '').trim();
  if (type === 'Changed') {
    if (change.substituteFacultyId && change.roomno) return 'RoomChange+Substitute';
    if (change.substituteFacultyId) return 'Substitute';
    if (change.roomno) return 'RoomChange';
    return 'Changed';
  }
  return type || 'Changed';
}

/** All effective changes for a set of slots overlapping a date window. */
export async function loadEffectiveChanges({ collegeId = 'MAIN', slotIds = [], dateKeys = [] } = {}) {
  if (!slotIds.length) return [];
  const dateFilter = dateKeys.length
    ? { $or: [{ date: { $in: dateKeys } }, { newDate: { $in: dateKeys } }] }
    : {};
  return TimetableChange.find({
    slotId: { $in: slotIds },
    collegeId: collegeIdQuery(collegeId),
    $and: [effectiveChangeFilter(), dateFilter]
  }).lean();
}

/** Effective changes attached to one original occurrence. */
export async function changesForOccurrence({ slotId, date, collegeId = 'MAIN' }) {
  if (!slotId || !isYmd(date)) return [];
  return TimetableChange.find({
    slotId,
    date,
    collegeId: collegeIdQuery(collegeId),
    $and: [effectiveChangeFilter()]
  }).lean();
}

/** Effective changes whose replacement/makeup lands on `date`. */
export async function changesArrivingOn({ collegeId = 'MAIN', slotIds = [], date }) {
  if (!slotIds.length || !isYmd(date)) return [];
  return TimetableChange.find({
    slotId: { $in: slotIds },
    collegeId: collegeIdQuery(collegeId),
    newDate: date,
    $and: [effectiveChangeFilter(), { type: { $in: ['Rescheduled', 'Makeup'] } }]
  }).lean();
}

const sortSlots = (a, b) =>
  WEEK_ORDER.indexOf(a.day) - WEEK_ORDER.indexOf(b.day) || (a.startMin ?? 9999) - (b.startMin ?? 9999);

function facultyIdentity(base, resolved, slot) {
  const ids = [...new Set(resolved.map((f) => f.facultyId).filter(Boolean))];
  const names = resolved.map((f) => f.name).filter(Boolean);
  if (!ids.length && slot.facultyId) ids.push(slot.facultyId);
  if (!names.length && slot.facultyId) names.push(slot.facultyId);
  return { ids, names };
}

/**
 * Timetable for one placement (semester + section + lab group).
 * Returns the published weekly pattern and dated sessions with approved
 * occurrence-specific changes applied.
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
    const resolved = resolve({
      subjectId: slot.subjectId,
      section: slot.section || placement.section,
      labGroup: slot.labGroup
    }, date);
    const identity = facultyIdentity(null, resolved, slot);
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
      faculty: identity.names,
      facultyIds: identity.ids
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
  const changes = await loadEffectiveChanges({ collegeId, slotIds, dateKeys });
  const slotById = Object.fromEntries(mine.map((s) => [String(s._id), s]));

  const changesAtOccurrence = {};
  for (const change of changes) {
    const key = occurrenceKeyFor(change.slotId, change.date);
    if (!changesAtOccurrence[key]) changesAtOccurrence[key] = [];
    changesAtOccurrence[key].push(change);
  }

  const sessions = [];
  dates.forEach((date, i) => {
    const key = dateKeys[i];
    const dayKey = DAY_KEYS[date.getDay()];
    mine.filter((slot) => slot.day === dayKey).forEach((slot) => {
      const base = {
        ...decorate(slot, date),
        date: key,
        status: 'Scheduled',
        note: '',
        occurrenceId: occurrenceKeyFor(slot._id, key),
        occurrenceKey: occurrenceKeyFor(slot._id, key),
        changeIds: []
      };
      const attached = changesAtOccurrence[occurrenceKeyFor(slot._id, key)] || [];
      for (const change of attached) {
        if (!isEffectiveChange(change)) continue;
        if (change.type === 'Makeup') continue; // makeup creates a new session
        base.changeIds.push(String(change._id));
        base.changeId = String(change._id);
        base.note = change.reason || base.note;
        if (change.type === 'Cancelled') {
          base.status = 'Cancelled';
          base.cancelled = true;
          base.changeType = 'Cancelled';
        } else if (change.type === 'Rescheduled') {
          base.status = 'Rescheduled';
          base.rescheduled = true;
          base.changeType = 'Rescheduled';
          base.movedTo = {
            date: change.newDate,
            time: [change.newStartTime, change.newEndTime].filter(Boolean).join(' - ')
          };
        } else {
          base.status = 'Changed';
          base.changeType = changeTypeOf(change);
          if (change.roomno && change.roomno !== base.room) {
            base.originalRoom = base.originalRoom ?? base.room;
            base.room = change.roomno;
          }
          if (change.substituteFacultyId || change.substituteFacultyName) {
            base.originalFaculty = base.originalFaculty || base.faculty;
            base.originalFacultyIds = base.originalFacultyIds || base.facultyIds;
            base.faculty = [change.substituteFacultyName || change.substituteFacultyId];
            base.facultyIds = change.substituteFacultyId ? [change.substituteFacultyId] : [];
            base.substitute = true;
            base.substituteFacultyId = change.substituteFacultyId || '';
          }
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
      if (!date) return;
      const t = timeParts(c.newStartTime, c.newEndTime, slot.time);
      const base = decorate(slot, date);
      const hasSub = Boolean(c.substituteFacultyId || c.substituteFacultyName);
      const movedKey = `${String(c.slotId)}|${c.newDate}|rescheduled:${String(c._id)}`;
      sessions.push({
        ...base,
        day: DAY_KEYS[date.getDay()],
        date: c.newDate,
        time: t.label,
        startMin: t.startMin,
        endMin: t.endMin,
        room: c.roomno || base.room,
        faculty: hasSub ? [c.substituteFacultyName || c.substituteFacultyId] : base.faculty,
        facultyIds: hasSub ? [c.substituteFacultyId].filter(Boolean) : base.facultyIds,
        originalFaculty: hasSub ? base.faculty : undefined,
        originalFacultyIds: hasSub ? base.facultyIds : undefined,
        substitute: hasSub,
        substituteFacultyId: c.substituteFacultyId || '',
        status: 'Moved',
        movedFrom: c.date,
        note: c.reason || '',
        changeId: String(c._id),
        changeIds: [String(c._id)],
        changeType: 'Rescheduled',
        occurrenceId: movedKey,
        occurrenceKey: movedKey,
        originalOccurrenceKey: occurrenceKeyFor(c.slotId, c.date)
      });
    });

  // Makeup sessions linked to a missed/cancelled occurrence.
  changes
    .filter((c) => c.type === 'Makeup' && dateKeys.includes(c.newDate))
    .forEach((c) => {
      const slot = slotById[String(c.slotId)];
      if (!slot) return;
      const date = parseYmd(c.newDate);
      if (!date) return;
      const t = timeParts(c.newStartTime, c.newEndTime, slot.time);
      const base = decorate(slot, date);
      const hasSub = Boolean(c.substituteFacultyId || c.substituteFacultyName);
      const makeupKey = `${String(c.slotId)}|${c.newDate}|makeup:${String(c._id)}`;
      const missedDate = c.makeupForDate || c.date;
      sessions.push({
        ...base,
        day: DAY_KEYS[date.getDay()],
        date: c.newDate,
        time: t.label,
        startMin: t.startMin,
        endMin: t.endMin,
        room: c.roomno || base.room,
        faculty: hasSub ? [c.substituteFacultyName || c.substituteFacultyId] : base.faculty,
        facultyIds: hasSub ? [c.substituteFacultyId].filter(Boolean) : base.facultyIds,
        originalFaculty: hasSub ? base.faculty : undefined,
        originalFacultyIds: hasSub ? base.facultyIds : undefined,
        substitute: hasSub,
        substituteFacultyId: c.substituteFacultyId || '',
        status: 'Makeup',
        makeup: true,
        movedFrom: missedDate,
        makeupFor: { slotId: String(c.slotId), date: missedDate, changeId: String(c._id) },
        note: c.reason || '',
        changeId: String(c._id),
        changeIds: [String(c._id)],
        changeType: 'Makeup',
        occurrenceId: makeupKey,
        occurrenceKey: makeupKey,
        originalOccurrenceKey: occurrenceKeyFor(c.slotId, missedDate)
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

/**
 * Effective faculty timetable for one faculty member (own classes plus
 * accepted substitutes and makeups, minus cancelled/rescheduled originals).
 */
export async function buildFacultySchedule({
  facultyId, from = new Date(), days = 7, collegeId = 'MAIN', slotIds = []
} = {}) {
  const start = new Date(from);
  start.setHours(0, 0, 0, 0);
  const dates = Array.from({ length: Math.max(1, Math.min(days, 42)) }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });
  const dateKeys = dates.map(ymd);
  const changes = slotIds.length
    ? await loadEffectiveChanges({ collegeId, slotIds, dateKeys })
    : [];
  const sessions = [];
  // Resolve each slot/date occurrence using the same central rules. We only
  // need the placement for the slot itself (section/lab group are slot-level).
  for (const slotId of slotIds) {
    const slot = await Timetable.findOne({
      _id: slotId,
      collegeId: collegeIdQuery(collegeId)
    }).lean().catch(() => null);
    if (!slot || !isPublished(slot)) continue;
    const schedule = await buildSchedule(
      {
        semesterId: slot.semesterId,
        section: slot.section || '',
        labGroup: slot.labGroup || '',
        batch: slot.batch || '',
        programmeId: slot.programmeId || ''
      },
      { from: start, days, collegeId }
    );
    for (const session of schedule.sessions) {
      if (String(session.slotId) !== String(slotId)) continue;
      const ids = session.facultyIds || [];
      const originalIds = session.originalFacultyIds || [];
      const involved = ids.includes(facultyId) || originalIds.includes(facultyId);
      if (!involved) continue;
      // A cancelled/rescheduled/substituted-away occurrence is not this
      // faculty member's session unless they are the replacement teacher.
      if (['Cancelled', 'Rescheduled'].includes(session.status) && originalIds.includes(facultyId) && !ids.includes(facultyId)) {
        sessions.push({ ...session, audience: 'original' });
        continue;
      }
      if (session.substitute && originalIds.includes(facultyId) && !ids.includes(facultyId)) continue;
      sessions.push(session);
    }
  }
  // De-duplicate by occurrence identity.
  const unique = [...new Map(sessions.map((s) => [s.occurrenceId, s])).values()];
  unique.sort((a, b) => a.date.localeCompare(b.date) || (a.startMin ?? 9999) - (b.startMin ?? 9999));
  return { from: dateKeys[0], to: dateKeys[dateKeys.length - 1], sessions: unique, changes };
}

/**
 * Resolve attendance access for one date/subject occurrence. Used by the
 * attendance controller so cancelled/rescheduled originals are blocked,
 * substitutes get occurrence-specific access, and makeup/moved sessions are
 * recorded against a stable occurrence identity.
 */
export async function resolveAttendanceAccess({
  subjectId, semesterId = '', date, section = '', labGroup = '', collegeId = 'MAIN', slotId = ''
}) {
  if (!isYmd(date)) return { matched: false, allowed: true, slot: null, changes: [] };
  const sameText = (a, b) => !String(a || '').trim() || !String(b || '').trim()
    || String(a).trim().toUpperCase() === String(b).trim().toUpperCase();
  let slot = null;
  if (slotId && /^[a-f0-9]{24}$/i.test(String(slotId))) {
    slot = await Timetable.findOne({ _id: slotId, collegeId: collegeIdQuery(collegeId) }).lean();
  }
  if (!slot) {
    const slots = await Timetable.find({
      subjectId,
      ...(semesterId ? { semesterId } : {}),
      status: 'Approved',
      publishedAt: { $ne: null },
      collegeId: collegeIdQuery(collegeId)
    }).lean();
    const day = DAY_KEYS[parseYmd(date)?.getDay()];
    // Prefer the slot of an effective makeup/rescheduled occurrence landing
    // on this date (which may be a different weekday than the permanent slot).
    const slotIds = slots.map((s) => s._id);
    const arriving = slotIds.length
      ? await TimetableChange.find({
        slotId: { $in: slotIds },
        newDate: date,
        type: { $in: ['Rescheduled', 'Makeup'] },
        collegeId: collegeIdQuery(collegeId),
        $and: [effectiveChangeFilter()]
      }).select('slotId -_id').lean()
      : [];
    const arrivingIds = new Set(arriving.map((c) => String(c.slotId)));
    const arrivingSlots = slots.filter((s) => arrivingIds.has(String(s._id)));
    slot = arrivingSlots.find((s) => sameText(s.section, section) && sameText(s.labGroup, labGroup))
      || arrivingSlots.find((s) => sameText(s.section, section))
      || slots.find((s) => s.day === day && sameText(s.section, section) && sameText(s.labGroup, labGroup))
      || slots.find((s) => s.day === day && sameText(s.section, section))
      || null;
  }
  if (!slot) return { matched: false, allowed: true, slot: null, changes: [] };

  const [baseChanges, arriving] = await Promise.all([
    changesForOccurrence({ slotId: slot._id, date, collegeId }),
    changesArrivingOn({ collegeId, slotIds: [slot._id], date })
  ]);
  const baseNonMakeup = baseChanges.filter((c) => c.type !== 'Makeup');
  const cancel = baseNonMakeup.find((c) => c.type === 'Cancelled');
  const rescheduledOut = baseNonMakeup.find((c) => c.type === 'Rescheduled');
  const arrivingRescheduled = arriving.find((c) => c.type === 'Rescheduled');
  const arrivingMakeup = arriving.find((c) => c.type === 'Makeup');
  const baseSubstitute = baseNonMakeup.find((c) => c.substituteFacultyId);
  const baseRoom = baseNonMakeup.find((c) => c.roomno);
  const baseChanged = baseNonMakeup.find((c) => c.type === 'Changed');

  if (cancel && !arrivingMakeup) {
    return {
      matched: true, allowed: false, blocked: 'CANCELLED', slot,
      message: 'This class occurrence was cancelled; attendance cannot be recorded for it.',
      changes: [...baseChanges, ...arriving]
    };
  }
  if (rescheduledOut && rescheduledOut.newDate !== date && !arrivingRescheduled) {
    return {
      matched: true, allowed: false, blocked: 'RESCHEDULED', slot,
      message: 'This class occurrence was rescheduled; attendance is recorded on the new date instead.',
      changes: [...baseChanges, ...arriving]
    };
  }
  const activeChange = arrivingMakeup || arrivingRescheduled || baseSubstitute || baseRoom || baseChanged || null;
  const substituteFacultyId = activeChange?.substituteFacultyId || '';
  let occurrenceKey = occurrenceKeyFor(slot._id, date);
  let occurrenceType = 'Scheduled';
  if (arrivingMakeup) {
    occurrenceKey = `${String(slot._id)}|${date}|makeup:${String(arrivingMakeup._id)}`;
    occurrenceType = 'Makeup';
  } else if (arrivingRescheduled) {
    occurrenceKey = `${String(slot._id)}|${date}|rescheduled:${String(arrivingRescheduled._id)}`;
    occurrenceType = 'Moved';
  } else if (baseSubstitute) occurrenceType = 'Substitute';
  else if (baseRoom) occurrenceType = 'RoomChange';
  return {
    matched: true,
    allowed: true,
    blocked: '',
    slot,
    substitute: Boolean(substituteFacultyId),
    substituteFacultyId,
    originalFacultyId: slot.facultyId || '',
    occurrenceKey,
    occurrenceType,
    changeId: activeChange ? String(activeChange._id) : '',
    activeChange,
    changes: [...baseChanges, ...arriving]
  };
}

/**
 * Workload breakdown over a date window (inclusive YYYY-MM-DD keys).
 * Distinguishes allocated (caller), scheduled, delivered, cancelled,
 * rescheduled, substitute and makeup without double counting: a cancelled or
 * rescheduled original is not scheduled; a moved session appears once on its
 * new date; substitutes are credited to the substitute; makeup sessions are
 * additional and never modify the permanent allocation.
 */
export async function facultyWorkloadBreakdown({
  collegeId = 'MAIN', departmentId = '', facultyIds = [], from, to
} = {}) {
  const start = parseYmd(from) || new Date();
  const end = parseYmd(to) || start;
  const dates = [];
  for (let d = new Date(start); d <= end && dates.length < 62; d.setDate(d.getDate() + 1)) {
    dates.push(ymd(d));
  }
  const dateKeys = dates.length ? dates : [ymd(start)];
  const zero = () => ({
    allocated: 0, scheduled: 0, delivered: 0, cancelled: 0,
    rescheduled: 0, substitute: 0, makeup: 0
  });
  const result = {};
  for (const id of facultyIds) result[id] = zero();

  const slotQuery = {
    collegeId: collegeIdQuery(collegeId),
    status: 'Approved',
    publishedAt: { $ne: null }
  };
  if (departmentId) slotQuery.courseId = departmentId;
  const [slots, allocations] = await Promise.all([
    Timetable.find(slotQuery).lean(),
    TeachingAllocation.find({
      status: 'Approved',
      collegeId: collegeIdQuery(collegeId),
      ...(departmentId ? { courseId: departmentId } : {})
    }).lean()
  ]);
  if (!slots.length) return result;
  const slotIds = slots.map((s) => s._id);
  const changes = await loadEffectiveChanges({ collegeId, slotIds, dateKeys });
  const changeMap = {};
  for (const change of changes) {
    const key = occurrenceKeyFor(change.slotId, change.date);
    (changeMap[key] ||= []).push(change);
  }
  const norm = (v) => String(v || '').trim().toUpperCase();
  const baseFacultyOf = (slot) => {
    if (slot.facultyId) return slot.facultyId;
    const match = allocations.find((a) => a.subjectId === slot.subjectId
      && (!a.semesterId || String(a.semesterId) === String(slot.semesterId))
      && (!a.section || !slot.section || norm(a.section) === norm(slot.section))
      && (!a.labGroup || !slot.labGroup || norm(a.labGroup) === norm(slot.labGroup))
      && (!a.batch || !slot.batch || norm(a.batch) === norm(slot.batch)));
    return match?.facultyId || '';
  };
  const baseMap = Object.fromEntries(slots.map((s) => [String(s._id), baseFacultyOf(s)]));
  const bump = (facultyId, field) => {
    if (!facultyId) return;
    if (!result[facultyId]) result[facultyId] = zero();
    result[facultyId][field] += 1;
  };
  const slotById = Object.fromEntries(slots.map((s) => [String(s._id), s]));
  const dateSet = new Set(dateKeys);

  for (const dateKey of dateKeys) {
    const dayKey = DAY_KEYS[parseYmd(dateKey).getDay()];
    for (const slot of slots) {
      if (slot.day !== dayKey) continue;
      const slotId = String(slot._id);
      const baseFaculty = baseMap[slotId];
      const attached = (changeMap[`${slotId}|${dateKey}`] || []).filter((c) => c.type !== 'Makeup');
      const cancel = attached.find((c) => c.type === 'Cancelled');
      const reschedule = attached.find((c) => c.type === 'Rescheduled');
      const substitute = attached.find((c) => c.substituteFacultyId
        || (c.type === 'Substitute' && c.substituteFacultyId));
      if (cancel) {
        bump(baseFaculty, 'cancelled');
      } else if (reschedule) {
        bump(baseFaculty, 'rescheduled');
      } else if (substitute) {
        bump(substitute.substituteFacultyId, 'substitute');
      } else {
        bump(baseFaculty, 'scheduled');
      }
    }
  }

  for (const change of changes) {
    if (!dateSet.has(change.newDate)) continue;
    const slot = slotById[String(change.slotId)];
    if (!slot) continue;
    const baseFaculty = baseMap[String(change.slotId)];
    if (change.type === 'Rescheduled') {
      bump(change.substituteFacultyId || baseFaculty, 'scheduled');
    } else if (change.type === 'Makeup') {
      bump(change.substituteFacultyId || baseFaculty, 'makeup');
    }
  }

  // Delivered counts only submitted attendance registers in the window, never
  // inferred or fabricated from scheduled classes.
  const windowStart = parseYmd(dateKeys[0]);
  const windowEnd = parseYmd(dateKeys[dateKeys.length - 1]);
  windowEnd.setHours(23, 59, 59, 999);
  const sessions = await AttendanceSession.find({
    status: 'Submitted',
    attendanceDate: { $gte: windowStart, $lte: windowEnd },
    ...(facultyIds.length ? { facultyId: { $in: facultyIds } } : {})
  }).select('facultyId subjectId attendanceDate section labGroup occurrenceKey -_id').lean();
  const deliveredKeys = new Set();
  for (const session of sessions) {
    const dayKey = new Date(session.attendanceDate).toISOString().slice(0, 10);
    const key = [session.facultyId, session.subjectId, dayKey, session.section || '',
      session.labGroup || '', session.occurrenceKey || ''].join('|');
    if (deliveredKeys.has(key)) continue;
    deliveredKeys.add(key);
    bump(session.facultyId, 'delivered');
  }
  return result;
}

export function summarizeWorkloadSessions(sessions = []) {
  const result = {
    scheduled: 0, cancelled: 0, rescheduled: 0, substitute: 0, makeup: 0, delivered: 0
  };
  for (const s of sessions) {
    if (s.status === 'Cancelled') result.cancelled += 1;
    else if (s.status === 'Rescheduled') result.rescheduled += 1;
    else if (s.makeup || s.status === 'Makeup') result.makeup += 1;
    else if (s.substitute) result.substitute += 1;
    else if (s.audience !== 'original') result.scheduled += 1;
  }
  return result;
}

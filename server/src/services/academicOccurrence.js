/**
 * Step 04.7 - centralized academic occurrence resolution.
 *
 * Builds on the Step 04.4 effective timetable resolver (`effectiveTimetable.js`)
 * so attendance, workload, reporting, notifications and real-time views all
 * share ONE interpretation of published slots, cancellations, reschedules,
 * makeups, substitutions, room changes, reversals and the academic calendar.
 */
import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import AttendanceSession from '../models/AttendanceSession.js';
import Course from '../models/Course.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';
import {
  DAY_KEYS, ymd, isYmd, parseYmd, toMinutes, isPublished,
  effectiveChangeFilter, loadEffectiveChanges, occurrenceKeyFor, changeTypeOf,
  resolveAttendanceAccess, facultyResolver
} from './effectiveTimetable.js';

export const OCCURRENCE_STATUSES = ['Scheduled', 'Changed', 'Substitute', 'RoomChange', 'Cancelled', 'Rescheduled', 'Moved', 'Makeup'];

const pad = (n) => String(n).padStart(2, '0');
const TIME_SPLIT = /\s*[-–—]\s*/;
const blank = (v) => !String(v ?? '').trim();

/** Calendar date in the configured academic timezone (falls back to local). */
export function academicDateKey(value = new Date(), timezone = '') {
  if (typeof value === 'string' && isYmd(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(date);
      const get = (type) => parts.find((p) => p.type === type)?.value || '';
      return `${get('year')}-${get('month')}-${get('day')}`;
    } catch {
      // Invalid configured timezone: fail closed to UTC rather than guessing.
      return date.toISOString().slice(0, 10);
    }
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const academicToday = (settings = {}) => academicDateKey(new Date(), settings.academicTimezone || '');

export function dateRangeKeys(from, to, maxDays = 62) {
  const start = parseYmd(from) || parseYmd(academicDateKey(new Date())) || new Date();
  const end = parseYmd(to) || start;
  const keys = [];
  const cursor = new Date(start);
  while (cursor <= end && keys.length < maxDays) {
    keys.push(ymd(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys.length ? keys : [ymd(start)];
}

const splitTime = (slot) => {
  if (slot?.startTime || slot?.endTime) {
    return {
      start: slot.startTime || '',
      end: slot.endTime || '',
      startMin: slot.startTime ? toMinutes(slot.startTime) : null,
      endMin: slot.endTime ? toMinutes(slot.endTime) : null
    };
  }
  const parts = String(slot?.time || '').split(TIME_SPLIT);
  return {
    start: parts[0] || '',
    end: parts[1] || '',
    startMin: toMinutes(parts[0]),
    endMin: toMinutes(parts[1])
  };
};

/** Class duration in minutes, derived from the effective times. 0 = unknown. */
export function occurrenceDurationMinutes(slot = {}, change = null, settings = {}) {
  const base = splitTime(slot);
  const startText = change?.newStartTime || base.start || '';
  const endText = change?.newEndTime || base.end || '';
  const start = startText ? toMinutes(startText) : base.startMin;
  const end = endText ? toMinutes(endText) : base.endMin;
  if (start !== null && end !== null && end > start) return end - start;
  const configured = Number(settings.workloadDefaultClassMinutes || 0);
  return configured > 0 ? configured : 0;
}

/** Configured academic calendar check (holidays + non-working weekdays). */
export function calendarStatus(dateKey, dayKey, settings = {}) {
  const policy = settings.timetablePolicy || {};
  const holiday = (policy.holidays || []).find((h) => String(h?.date || '').slice(0, 10) === dateKey);
  const nonWorking = (policy.nonWorkingDays || []).map((d) => String(d || '').trim().toUpperCase()).includes(dayKey);
  if (holiday) return { isHoliday: true, isNonWorkingDay: nonWorking, holidayReason: holiday.reason || 'Academic holiday' };
  if (nonWorking) return { isHoliday: false, isNonWorkingDay: true, holidayReason: 'Non-working day' };
  return { isHoliday: false, isNonWorkingDay: false, holidayReason: '' };
}

export function termStatus(dateKey, settings = {}) {
  const start = String(settings.academicTermStart || '').trim();
  const end = String(settings.academicTermEnd || '').trim();
  if (start && dateKey < start) return { withinTerm: false, reason: `Before configured academic term start (${start})` };
  if (end && dateKey > end) return { withinTerm: false, reason: `After configured academic term end (${end})` };
  return { withinTerm: true, reason: '' };
}

const timeLabel = (start, end, fallback) => {
  if (start || end) return [start, end].filter(Boolean).join(' - ');
  return fallback || '';
};

function sessionLookupKeys(slot, occurrenceKey, dateKey) {
  return [
    occurrenceKey,
    `${String(slot._id)}|${dateKey}`,
    `${slot.subjectId}|${dateKey}|${slot.section || ''}|${slot.labGroup || ''}`
  ].filter(Boolean);
}

function attachSession(occurrence, sessionMap) {
  let session = null;
  if (occurrence.occurrenceKey) session = sessionMap[occurrence.occurrenceKey] || null;
  if (!session) session = sessionMap[`${occurrence.slotId}|${occurrence.date}`] || null;
  if (!session) session = sessionMap[`${occurrence.subjectId}|${occurrence.date}|${occurrence.section || ''}|${occurrence.labGroup || ''}`] || null;
  occurrence.session = session ? {
    _id: session._id,
    status: session.status,
    version: session.version || 0,
    deliveryConfirmed: Boolean(session.deliveryConfirmed),
    submittedAt: session.submittedAt || null,
    finalizedAt: session.finalizedAt || null,
    lockedAt: session.lockedAt || null,
    facultyId: session.facultyId || '',
    studentCount: session.studentCount || 0,
    presentCount: session.presentCount || 0,
    absentCount: session.absentCount || 0
  } : null;
  occurrence.deliveryStatus = session?.status || 'Not submitted';
  return occurrence;
}

function baseOccurrence({ slot, baseFaculty, dateKey, settings, timezone }) {
  const dayKey = DAY_KEYS[parseYmd(dateKey)?.getDay() ?? new Date(dateKey).getUTCDay()] || '';
  const baseKey = occurrenceKeyFor(slot._id, dateKey);
  const baseIds = baseFaculty?.ids?.length ? baseFaculty.ids : (slot.facultyId ? [slot.facultyId] : []);
  const baseNames = baseFaculty?.names?.length ? baseFaculty.names : (slot.facultyId ? [slot.facultyId] : []);
  const baseTime = splitTime(slot);
  const occurrence = {
    occurrenceKey: baseKey,
    occurrenceId: baseKey,
    originalOccurrenceKey: baseKey,
    slotId: String(slot._id),
    subjectId: slot.subjectId || '',
    semesterId: slot.semesterId || '',
    courseId: slot.courseId || '',
    programmeId: slot.programmeId || '',
    batch: slot.batch || '',
    programmeApprovalId: slot.programmeApprovalId || '',
    section: slot.section || '',
    labGroup: slot.labGroup || '',
    classType: slot.classType || 'Lecture',
    room: slot.roomno || '',
    originalRoom: '',
    date: dateKey,
    originalDate: dateKey,
    day: dayKey,
    time: slot.time || timeLabel(baseTime.start, baseTime.end, ''),
    startTime: baseTime.start || '',
    endTime: baseTime.end || '',
    startMin: baseTime.startMin,
    endMin: baseTime.endMin,
    durationMinutes: occurrenceDurationMinutes(slot, null, settings),
    facultyId: baseIds[0] || '',
    facultyIds: baseIds,
    facultyNames: baseNames,
    originalFacultyId: '',
    originalFacultyIds: [],
    originalFacultyNames: [],
    substituteFacultyId: '',
    changeId: '',
    changeIds: [],
    changeType: '',
    occurrenceType: 'Scheduled',
    status: 'Scheduled',
    allowed: true,
    blocked: '',
    message: '',
    movedTo: null,
    movedFrom: '',
    makeupFor: null,
    note: '',
    timezone: timezone || '',
    academicDateKey: dateKey,
    ...calendarStatus(dateKey, dayKey, settings)
  };
  if (occurrence.isHoliday || occurrence.isNonWorkingDay) {
    occurrence.allowed = false;
    occurrence.blocked = 'HOLIDAY';
    occurrence.message = `${occurrence.holidayReason || 'Non-working day'}; attendance cannot be recorded for a regular class.`;
    occurrence.status = 'Holiday';
  }
  return occurrence;
}

function applyAttachedChanges(occurrence, changes = []) {
  for (const change of changes) {
    occurrence.changeIds.push(String(change._id));
    occurrence.changeId = String(change._id);
    occurrence.changeType = changeTypeOf(change);
    occurrence.note = change.reason || occurrence.note;
    if (change.type === 'Cancelled') {
      occurrence.status = 'Cancelled';
      occurrence.occurrenceType = 'Cancelled';
      occurrence.cancelled = true;
      occurrence.allowed = false;
      occurrence.blocked = 'CANCELLED';
      occurrence.message = 'This class occurrence was cancelled; attendance cannot be recorded for it.';
    } else if (change.type === 'Rescheduled' && change.newDate !== occurrence.date) {
      occurrence.status = 'Rescheduled';
      occurrence.occurrenceType = 'Rescheduled';
      occurrence.rescheduled = true;
      occurrence.allowed = false;
      occurrence.blocked = 'RESCHEDULED';
      occurrence.message = 'This class occurrence was rescheduled; attendance is recorded on the new date instead.';
      occurrence.movedTo = {
        date: change.newDate || '',
        time: timeLabel(change.newStartTime, change.newEndTime, occurrence.time || ''),
        changeId: String(change._id)
      };
    } else {
      if (change.substituteFacultyId || change.substituteFacultyName) {
        if (!occurrence.substitute) {
          occurrence.originalFacultyId = occurrence.facultyId;
          occurrence.originalFacultyIds = [...(occurrence.facultyIds || [])];
          occurrence.originalFacultyNames = [...(occurrence.facultyNames || [])];
        }
        occurrence.substitute = true;
        occurrence.substituteFacultyId = change.substituteFacultyId || '';
        occurrence.facultyId = change.substituteFacultyId || change.substituteFacultyName || '';
        occurrence.facultyIds = change.substituteFacultyId ? [change.substituteFacultyId] : [];
        occurrence.facultyNames = [change.substituteFacultyName || change.substituteFacultyId || ''];
        occurrence.occurrenceType = 'Substitute';
        occurrence.status = 'Substitute';
      }
      if (change.roomno && change.roomno !== occurrence.room) {
        if (!occurrence.originalRoom) occurrence.originalRoom = occurrence.room;
        occurrence.room = change.roomno;
        if (!occurrence.substitute) {
          occurrence.occurrenceType = 'RoomChange';
          if (!['Substitute', 'Cancelled', 'Rescheduled'].includes(occurrence.status)) occurrence.status = 'Changed';
        }
      }
      if (change.newStartTime || change.newEndTime) {
        occurrence.startTime = change.newStartTime || occurrence.startTime;
        occurrence.endTime = change.newEndTime || occurrence.endTime;
        occurrence.time = timeLabel(occurrence.startTime, occurrence.endTime, occurrence.time);
        occurrence.startMin = toMinutes(occurrence.startTime);
        occurrence.endMin = toMinutes(occurrence.endTime);
        occurrence.durationMinutes = occurrenceDurationMinutes({ startTime: occurrence.startTime, endTime: occurrence.endTime }, null, {});
      }
      if (!['Substitute', 'RoomChange', 'Cancelled', 'Rescheduled'].includes(occurrence.occurrenceType)
        && occurrence.occurrenceType === 'Scheduled') {
        occurrence.status = 'Changed';
        occurrence.occurrenceType = 'Changed';
      }
    }
  }
  return occurrence;
}

function arrivingOccurrence({ slot, baseFaculty, dateKey, change, settings, timezone }) {
  const baseKey = occurrenceKeyFor(slot._id, dateKey);
  const dayKey = DAY_KEYS[parseYmd(dateKey)?.getDay() ?? new Date(dateKey).getUTCDay()] || '';
  const baseIds = baseFaculty?.ids?.length ? baseFaculty.ids : (slot.facultyId ? [slot.facultyId] : []);
  const baseNames = baseFaculty?.names?.length ? baseFaculty.names : (slot.facultyId ? [slot.facultyId] : []);
  const isMakeup = change.type === 'Makeup';
  const kind = isMakeup ? 'makeup' : 'rescheduled';
  const key = `${String(slot._id)}|${dateKey}|${kind}:${String(change._id)}`;
  const baseTime = splitTime(slot);
  const startTime = change.newStartTime || baseTime.start || '';
  const endTime = change.newEndTime || baseTime.end || '';
  const occurrence = {
    occurrenceKey: key,
    occurrenceId: key,
    originalOccurrenceKey: occurrenceKeyFor(slot._id, change.makeupForDate || change.date),
    slotId: String(slot._id),
    subjectId: slot.subjectId || '',
    semesterId: slot.semesterId || '',
    courseId: slot.courseId || '',
    programmeId: slot.programmeId || '',
    batch: slot.batch || '',
    programmeApprovalId: slot.programmeApprovalId || '',
    section: slot.section || '',
    labGroup: slot.labGroup || '',
    classType: slot.classType || 'Lecture',
    room: change.roomno || slot.roomno || '',
    originalRoom: change.roomno ? (slot.roomno || '') : '',
    date: dateKey,
    originalDate: change.makeupForDate || change.date || '',
    day: dayKey,
    time: timeLabel(startTime, endTime, slot.time || ''),
    startTime,
    endTime,
    startMin: toMinutes(startTime),
    endMin: toMinutes(endTime),
    durationMinutes: occurrenceDurationMinutes(slot, change, settings),
    facultyId: baseIds[0] || '',
    facultyIds: [...baseIds],
    facultyNames: [...baseNames],
    originalFacultyId: '',
    originalFacultyIds: [],
    originalFacultyNames: [],
    substituteFacultyId: '',
    changeId: String(change._id),
    changeIds: [String(change._id)],
    changeType: change.type,
    occurrenceType: isMakeup ? 'Makeup' : 'Moved',
    status: isMakeup ? 'Makeup' : 'Moved',
    allowed: true,
    blocked: '',
    message: '',
    movedTo: null,
    movedFrom: change.makeupForDate || change.date || '',
    makeupFor: isMakeup ? { slotId: String(slot._id), date: change.makeupForDate || change.date || '', changeId: String(change._id) } : null,
    note: change.reason || '',
    timezone: timezone || '',
    academicDateKey: dateKey,
    ...calendarStatus(dateKey, dayKey, settings)
  };
  if (change.substituteFacultyId || change.substituteFacultyName) {
    occurrence.originalFacultyId = baseIds[0] || '';
    occurrence.originalFacultyIds = [...baseIds];
    occurrence.originalFacultyNames = [...baseNames];
    occurrence.substitute = true;
    occurrence.substituteFacultyId = change.substituteFacultyId || '';
    occurrence.facultyId = change.substituteFacultyId || change.substituteFacultyName || '';
    occurrence.facultyIds = change.substituteFacultyId ? [change.substituteFacultyId] : [];
    occurrence.facultyNames = [change.substituteFacultyName || change.substituteFacultyId || ''];
  }
  return occurrence;
}

function applyTermPolicy(occurrence, settings) {
  const term = termStatus(occurrence.date, settings);
  if (!term.withinTerm && occurrence.allowed) {
    occurrence.allowed = false;
    occurrence.blocked = 'OUTSIDE_TERM';
    occurrence.message = term.reason;
  }
  return occurrence;
}

async function buildBaseFacultyResolver(slots, collegeId) {
  const subjectIds = [...new Set(slots.map((s) => s.subjectId).filter(Boolean))];
  const semesterId = slots.length === 1 ? slots[0].semesterId : '';
  const resolve = await facultyResolver(subjectIds, semesterId, collegeId);
  const cache = new Map();
  return (slot, dateKey) => {
    const cacheKey = `${slot._id}|${dateKey}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const resolved = resolve({ subjectId: slot.subjectId, section: slot.section || '', labGroup: slot.labGroup || '' }, parseYmd(dateKey) || new Date());
    const ids = resolved.map((f) => f.facultyId).filter(Boolean);
    if (!ids.length && slot.facultyId) ids.push(slot.facultyId);
    const names = resolved.map((f) => f.name).filter(Boolean);
    if (!names.length && slot.facultyId) names.push(slot.facultyId);
    const value = { ids: [...new Set(ids)], names };
    cache.set(cacheKey, value);
    return value;
  };
}

async function loadSessionMap({ collegeId, dateKeys, subjectIds }) {
  if (!dateKeys.length || !subjectIds.length) return {};
  const start = new Date(`${dateKeys[0]}T00:00:00.000Z`);
  const end = new Date(`${dateKeys[dateKeys.length - 1]}T23:59:59.999Z`);
  const sessions = await AttendanceSession.find({
    attendanceDate: { $gte: start, $lte: end },
    subjectId: { $in: subjectIds },
    collegeId: collegeIdQuery(collegeId)
  }).lean();
  const map = {};
  for (const s of sessions) {
    const key = new Date(s.attendanceDate).toISOString().slice(0, 10);
    if (s.occurrenceKey) map[s.occurrenceKey] = s;
    if (s.slotId) map[`${s.slotId}|${key}`] = map[`${s.slotId}|${key}`] || s;
    const legacyKey = `${s.subjectId}|${key}|${s.section || ''}|${s.labGroup || ''}`;
    map[legacyKey] = map[legacyKey] || s;
  }
  return map;
}

function filterByScope(list, { facultyId, subjectId, section, labGroup, batch, semesterId }) {
  return list.filter((o) => {
    if (subjectId && o.subjectId !== subjectId) return false;
    if (semesterId && o.semesterId !== semesterId) return false;
    if (section && String(o.section || '').toUpperCase() !== String(section).toUpperCase()) return false;
    if (labGroup && o.labGroup && String(o.labGroup).toUpperCase() !== String(labGroup).toUpperCase()) return false;
    if (batch && o.batch && String(o.batch).toUpperCase() !== String(batch).toUpperCase()) return false;
    if (facultyId) {
      const involved = o.facultyId === facultyId
        || (o.facultyIds || []).includes(facultyId)
        || o.originalFacultyId === facultyId
        || (o.originalFacultyIds || []).includes(facultyId);
      if (!involved) return false;
    }
    return true;
  });
}

/**
 * List effective occurrences for a date window with scope filters applied.
 * Returns sorted, de-duplicated occurrences.
 */
export async function resolveOccurrences({
  collegeId = 'MAIN', departmentId = '', schoolId = '', semesterId = '', subjectId = '',
  section = '', labGroup = '', batch = '', facultyId = '', from, to, settings = {},
  includeUnpublished = false, maxDays = 62
} = {}) {
  const dateKeys = dateRangeKeys(from, to, maxDays);
  const dateSet = new Set(dateKeys);
  const slotQuery = { collegeId: collegeIdQuery(collegeId) };
  if (!includeUnpublished) {
    slotQuery.status = 'Approved';
    slotQuery.publishedAt = { $ne: null };
  }
  if (departmentId) slotQuery.courseId = departmentId;
  if (semesterId) slotQuery.semesterId = semesterId;
  if (subjectId) slotQuery.subjectId = subjectId;
  if (section) slotQuery.section = section;
  // A lab group also attends the section-wide (no lab group) classes.
  if (labGroup) slotQuery.labGroup = { $in: [labGroup, '', null] };
  if (batch) slotQuery.batch = batch;
  if (schoolId) {
    const courses = await Course.find({ schoolId, collegeId: collegeIdQuery(collegeId) }).select('courseId -_id').lean();
    const ids = courses.map((c) => c.courseId);
    slotQuery.courseId = slotQuery.courseId
      ? (ids.includes(slotQuery.courseId) ? slotQuery.courseId : '__none__')
      : { $in: ids };
  }
  let slots = await Timetable.find(slotQuery).lean();
  if (!includeUnpublished) slots = slots.filter(isPublished);
  if (!slots.length) {
    return { occurrences: [], dates: dateKeys, from: dateKeys[0], to: dateKeys[dateKeys.length - 1] };
  }
  const slotIds = slots.map((s) => s._id);
  const changes = await loadEffectiveChanges({ collegeId, slotIds, dateKeys });
  const attachedByKey = {};
  const arrivingByKey = {};
  for (const change of changes) {
    const sourceKey = `${String(change.slotId)}|${change.date}`;
    if (change.type !== 'Makeup') (attachedByKey[sourceKey] ||= []).push(change);
    if (['Rescheduled', 'Makeup'].includes(change.type) && change.newDate && dateSet.has(change.newDate)) {
      const destKey = `${String(change.slotId)}|${change.newDate}`;
      (arrivingByKey[destKey] ||= []).push(change);
    }
  }
  const baseFaculty = await buildBaseFacultyResolver(slots, collegeId);
  const sessionMap = await loadSessionMap({
    collegeId, dateKeys, subjectIds: [...new Set(slots.map((s) => s.subjectId).filter(Boolean))]
  });
  const unique = new Map();

  for (const dateKey of dateKeys) {
    const dayKey = DAY_KEYS[parseYmd(dateKey).getDay()];
    for (const slot of slots) {
      const slotId = String(slot._id);
      const base = baseFaculty(slot, dateKey);
      if (slot.day === dayKey) {
        const occ = baseOccurrence({
          slot, baseFaculty: base, dateKey, settings, timezone: settings.academicTimezone || ''
        });
        applyAttachedChanges(occ, attachedByKey[`${slotId}|${dateKey}`] || []);
        applyTermPolicy(occ, settings);
        attachSession(occ, sessionMap);
        if (!unique.has(occ.occurrenceKey)) unique.set(occ.occurrenceKey, occ);
      }
      for (const change of arrivingByKey[`${slotId}|${dateKey}`] || []) {
        const occ = arrivingOccurrence({
          slot, baseFaculty: base, dateKey, change, settings, timezone: settings.academicTimezone || ''
        });
        applyTermPolicy(occ, settings);
        attachSession(occ, sessionMap);
        if (!unique.has(occ.occurrenceKey)) unique.set(occ.occurrenceKey, occ);
      }
    }
  }
  let list = [...unique.values()];
  list = filterByScope(list, { facultyId, subjectId, section, labGroup, batch, semesterId });
  list.sort((a, b) => a.date.localeCompare(b.date)
    || (a.startMin ?? 9999) - (b.startMin ?? 9999)
    || a.occurrenceKey.localeCompare(b.occurrenceKey));
  return { occurrences: list, dates: dateKeys, from: dateKeys[0], to: dateKeys[dateKeys.length - 1] };
}

/**
 * Resolve one occurrence for attendance submission / roster access.
 * Preserves the legacy `resolveAttendanceAccess` verdict semantics exactly so
 * Step 04.4 contract tests remain valid.
 */
export async function resolveOccurrence({
  subjectId, semesterId = '', date, section = '', labGroup = '', collegeId = 'MAIN', slotId = '', settings = {}
} = {}) {
  if (!isYmd(date)) return { matched: false, allowed: false, blocked: 'INVALID_DATE', message: 'A valid YYYY-MM-DD date is required.' };
  const access = await resolveAttendanceAccess({
    subjectId, semesterId, date, section, labGroup, collegeId, slotId
  });
  if (!access.matched || !access.slot) {
    return {
      matched: false, allowed: true, occurrence: null, slot: null, changes: access.changes || [],
      message: ''
    };
  }
  const slot = access.slot;
  const allChanges = access.changes || [];
  const baseChanges = allChanges.filter((c) => String(c.slotId) === String(slot._id)
    && c.date === date && c.type !== 'Makeup');
  let arrivingChosen = [];
  if (['Makeup', 'Moved', 'Rescheduled'].includes(access.occurrenceType)) {
    arrivingChosen = allChanges.filter((c) => String(c.slotId) === String(slot._id)
      && c.newDate === date && ['Rescheduled', 'Makeup'].includes(c.type)
      && (!access.changeId || String(c._id) === String(access.changeId)));
    if (!arrivingChosen.length && access.occurrenceKey && access.occurrenceKey.includes(':')) {
      arrivingChosen = allChanges.filter((c) => String(c.slotId) === String(slot._id)
        && c.newDate === date && ['Rescheduled', 'Makeup'].includes(c.type)
        && access.occurrenceKey.endsWith(`:${String(c._id)}`));
    }
  }
  const base = await buildBaseFacultyResolver([slot], collegeId);
  const baseFaculty = base(slot, date);
  let occurrence;
  if (['Makeup', 'Moved'].includes(access.occurrenceType) && arrivingChosen.length) {
    occurrence = arrivingOccurrence({
      slot, baseFaculty, dateKey: date, change: arrivingChosen[0], settings,
      timezone: settings.academicTimezone || ''
    });
  } else {
    occurrence = baseOccurrence({
      slot, baseFaculty, dateKey: date, settings, timezone: settings.academicTimezone || ''
    });
    applyAttachedChanges(occurrence, baseChanges);
  }
  applyTermPolicy(occurrence, settings);
  // Preserve the legacy access verdict exactly for existing callers/tests,
  // while keeping a configured holiday/term block from the calendar layer.
  if (!access.allowed) {
    occurrence.allowed = false;
    occurrence.blocked = access.blocked || occurrence.blocked;
    if (access.message) occurrence.message = access.message;
  } else if (occurrence.blocked === 'CANCELLED' || occurrence.blocked === 'RESCHEDULED') {
    occurrence.allowed = true;
    occurrence.blocked = '';
    occurrence.message = '';
  }
  if (access.substitute) {
    occurrence.substitute = true;
    occurrence.substituteFacultyId = access.substituteFacultyId || occurrence.substituteFacultyId;
    occurrence.facultyId = access.substituteFacultyId || occurrence.facultyId;
    occurrence.occurrenceType = access.occurrenceType || 'Substitute';
  }
  if (access.occurrenceKey) occurrence.occurrenceKey = access.occurrenceKey;
  if (access.changeId) occurrence.changeId = access.changeId;
  occurrence.occurrenceType = access.occurrenceType || occurrence.occurrenceType;
  occurrence.originalFacultyId = occurrence.originalFacultyId || slot.facultyId || '';
  occurrence.activeChange = access.activeChange || null;
  return {
    matched: true,
    allowed: occurrence.allowed,
    blocked: occurrence.blocked,
    message: occurrence.message,
    slot,
    occurrence,
    occurrenceKey: occurrence.occurrenceKey,
    occurrenceType: occurrence.occurrenceType,
    changeId: occurrence.changeId,
    substitute: Boolean(occurrence.substitute),
    substituteFacultyId: occurrence.substituteFacultyId || '',
    originalFacultyId: occurrence.originalFacultyId || '',
    changes: allChanges,
    access
  };
}

/** Resolve active changes that impact a date window for reporting/audit. */
export async function changesInWindow({ collegeId = 'MAIN', from, to, slotIds = [] }) {
  const dateKeys = dateRangeKeys(from, to);
  if (!slotIds.length) return [];
  return TimetableChange.find({
    slotId: { $in: slotIds },
    collegeId: collegeIdQuery(collegeId),
    $and: [effectiveChangeFilter(), { $or: [{ date: { $in: dateKeys } }, { newDate: { $in: dateKeys } }] }]
  }).lean();
}

/**
 * Step 04.7 — duration-weighted faculty workload attribution.
 *
 * Uses the centralized effective occurrence resolver so scheduled, cancelled,
 * rescheduled, substitute, makeup, moved and delivered classes follow the
 * same rules as attendance and reports. Counts and minutes are both kept;
 * hours are derived from the configured class duration (`startTime`/`endTime`
 * or `workloadDefaultClassMinutes`, 0 when unknown — never fabricated).
 */
import AttendanceSession from '../models/AttendanceSession.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';
import { resolveOccurrences } from './academicOccurrence.js';
import { academicDateKey } from './academicOccurrence.js';

const DELIVERED_STATUSES = new Set(['Submitted', 'Finalized', 'Locked', 'Reopened']);

const emptyStats = () => ({
  allocated: 0,
  scheduled: 0,
  delivered: 0,
  cancelled: 0,
  rescheduled: 0,
  substitute: 0,
  makeup: 0,
  moved: 0,
  blocked: 0,
  deliveryConfirmed: 0,
  unconfirmed: 0,
  // Planned occurrences that have not been delivered yet: `pending` are on or
  // after the academic today (future workload), `unconfirmedPast` are earlier
  // classes with no submitted register (never assumed to be delivered).
  pending: 0,
  unconfirmedPast: 0,
  scheduledMinutes: 0,
  deliveredMinutes: 0,
  cancelledMinutes: 0,
  rescheduledMinutes: 0,
  substituteMinutes: 0,
  makeupMinutes: 0,
  movedMinutes: 0
});

const hours = (minutes) => Math.round((Number(minutes || 0) / 60) * 100) / 100;

function statsFor(store, facultyId) {
  if (!facultyId) return null;
  if (!store[facultyId]) store[facultyId] = emptyStats();
  return store[facultyId];
}

export function workloadPublicRow(facultyId, name, stats, settings = {}, period = {}) {
  const s = { ...emptyStats(), ...(stats || {}) };
  const fullTimeHours = Number(settings.workloadWeeklyFullTimeHours || 0);
  const days = period.from && period.to
    ? Math.max(1, Math.round((new Date(`${period.to}T00:00:00Z`) - new Date(`${period.from}T00:00:00Z`)) / 86400000) + 1)
    : 0;
  const expectedHours = fullTimeHours > 0 && days > 0
    ? Math.round(fullTimeHours * (days / 7) * 100) / 100
    : null;
  const planned = s.scheduled + s.substitute + s.makeup;
  return {
    facultyId,
    name: name || facultyId,
    classes: s.scheduled + s.substitute + s.makeup,
    allocated: s.allocated,
    scheduled: s.scheduled,
    delivered: s.delivered,
    cancelled: s.cancelled,
    rescheduled: s.rescheduled,
    substitute: s.substitute,
    makeup: s.makeup,
    moved: s.moved,
    blocked: s.blocked,
    deliveryConfirmed: s.deliveryConfirmed,
    unconfirmed: s.unconfirmed,
    pending: s.pending,
    unconfirmedPast: s.unconfirmedPast,
    // Delivered share of the planned classes in the period (null when nothing
    // was planned, so an empty period never reads as 0 % or 100 %).
    compliancePercent: planned > 0 ? Math.round((s.delivered / planned) * 100) : null,
    scheduledMinutes: s.scheduledMinutes,
    deliveredMinutes: s.deliveredMinutes,
    cancelledMinutes: s.cancelledMinutes,
    rescheduledMinutes: s.rescheduledMinutes,
    substituteMinutes: s.substituteMinutes,
    makeupMinutes: s.makeupMinutes,
    movedMinutes: s.movedMinutes,
    scheduledHours: hours(s.scheduledMinutes),
    deliveredHours: hours(s.deliveredMinutes),
    cancelledHours: hours(s.cancelledMinutes),
    rescheduledHours: hours(s.rescheduledMinutes),
    substituteHours: hours(s.substituteMinutes),
    makeupHours: hours(s.makeupMinutes),
    totalAttributedMinutes: s.scheduledMinutes + s.substituteMinutes + s.makeupMinutes,
    totalAttributedHours: hours(s.scheduledMinutes + s.substituteMinutes + s.makeupMinutes),
    expectedHours,
    utilisationPercent: expectedHours ? Math.round((((s.scheduledMinutes + s.substituteMinutes + s.makeupMinutes) / 60) / expectedHours) * 1000) / 10 : null,
    fullTimeWeeklyHours: fullTimeHours || null,
    period
  };
}

export async function computeWorkload({
  collegeId = 'MAIN', departmentIds = [], facultyIds = [], from, to, settings = {},
  attendanceSessions = null, subjectIds = []
} = {}) {
  // Optional subject filter: occurrences and delivered sessions of other
  // subjects are left out of both the stats and the detail lines.
  const subjectSet = new Set((subjectIds || []).filter(Boolean));
  const subjectInScope = (id) => !subjectSet.size || subjectSet.has(id);
  const fromKey = from || academicDateKey(new Date());
  const toKey = to || fromKey;
  const period = { from: fromKey, to: toKey };

  // Resolve occurrences per department (or once college-wide when unfiltered).
  const deptList = departmentIds.length ? departmentIds : [''];
  const occurrenceMap = new Map();
  for (const departmentId of deptList) {
    const resolved = await resolveOccurrences({
      collegeId, departmentId, from: fromKey, to: toKey, settings, maxDays: 366,
      facultyId: facultyIds.length === 1 ? facultyIds[0] : ''
    });
    for (const occ of resolved.occurrences) {
      const existing = occurrenceMap.get(occ.occurrenceKey);
      if (!existing) occurrenceMap.set(occ.occurrenceKey, occ);
    }
  }
  const occurrences = [...occurrenceMap.values()].filter((o) => subjectInScope(o.subjectId)).sort((a, b) =>
    a.date.localeCompare(b.date) || (a.startMin ?? 9999) - (b.startMin ?? 9999));

  const todayKey = academicDateKey(new Date(), settings.academicTimezone || '');
  const facultySet = new Set(facultyIds);
  const inScope = (id) => !facultySet.size || facultySet.has(id);
  const stats = {};
  const lines = [];

  // Delivered sessions are authoritative AttendanceSession documents in the
  // window; match occurrence keys so a register is counted once.
  let sessions = attendanceSessions;
  if (!Array.isArray(sessions)) {
    const start = new Date(`${fromKey}T00:00:00.000Z`);
    const end = new Date(`${toKey}T23:59:59.999Z`);
    // Load every session in the window for the college: a substitute may have
    // submitted a register for an occurrence whose attributed faculty differs,
    // so faculty filtering happens per-row after attribution instead of here.
    sessions = await AttendanceSession.find({
      attendanceDate: { $gte: start, $lte: end },
      collegeId: collegeIdQuery(collegeId)
    }).lean();
  } else {
    sessions = sessions.filter((s) => {
      const key = new Date(s.attendanceDate).toISOString().slice(0, 10);
      return key >= fromKey && key <= toKey && inScope(s.facultyId);
    });
  }
  const sessionByOccurrence = new Map();
  for (const s of sessions) {
    if (s.occurrenceKey) sessionByOccurrence.set(s.occurrenceKey, s);
  }
  const sessionKey = (s) => {
    const day = new Date(s.attendanceDate).toISOString().slice(0, 10);
    return s.occurrenceKey || [s.subjectId, day, s.section || '', s.labGroup || '', s.facultyId || ''].join('|');
  };
  const sessionsByKey = new Map();
  for (const s of sessions) sessionsByKey.set(sessionKey(s), s);

  let deliveredSeen = new Set();
  for (const occ of occurrences) {
    const minutes = Number(occ.durationMinutes || 0);
    const baseFaculty = occ.originalFacultyId || occ.facultyId || '';
    let attribution = 'Scheduled';
    let attribFaculty = occ.facultyId || baseFaculty;
    let target = null;

    if (occ.status === 'Cancelled') {
      attribution = 'Cancelled';
      attribFaculty = baseFaculty;
      target = 'cancelled';
    } else if (occ.status === 'Rescheduled' && !occ.allowed) {
      attribution = 'Rescheduled';
      attribFaculty = baseFaculty;
      target = 'rescheduled';
    } else if (occ.status === 'Holiday' || (occ.blocked && !occ.allowed)) {
      attribution = occ.blocked || 'Blocked';
      attribFaculty = baseFaculty;
      target = 'blocked';
    } else if (occ.occurrenceType === 'Substitute') {
      attribution = 'Substitute';
      attribFaculty = occ.substituteFacultyId || occ.facultyId || baseFaculty;
      target = 'substitute';
    } else if (occ.occurrenceType === 'Makeup') {
      attribution = 'Makeup';
      attribFaculty = occ.facultyId || baseFaculty;
      target = 'makeup';
    } else if (occ.occurrenceType === 'Moved') {
      attribution = 'Moved';
      attribFaculty = occ.facultyId || baseFaculty;
      target = 'moved';
    }

    if (target && inScope(attribFaculty)) {
      const row = statsFor(stats, attribFaculty);
      if (row) {
        if (target === 'blocked') row.blocked += 1;
        else {
          row[target] += 1;
          row[`${target}Minutes`] += minutes;
        }
      }
    }

    // Scheduled credit: cancelled/rescheduled originals are not credited as
    // scheduled; substitute and makeup are tracked as their own additional
    // workload categories (and included in total attributed hours); a moved
    // (rescheduled) replacement is the scheduled class on its new date.
    const countedCredit = ['Scheduled', 'Moved'].includes(attribution);
    if (countedCredit && inScope(attribFaculty)) {
      const row = statsFor(stats, attribFaculty);
      if (row) {
        row.scheduled += 1;
        row.scheduledMinutes += minutes;
      }
    }

    const deliveredSession = sessionByOccurrence.get(occ.occurrenceKey)
      || sessionsByKey.get(occ.occurrenceKey)
      || (occ.session ? sessions.find((s) => String(s._id) === String(occ.session._id)) : null)
      || null;
    let delivered = false;
    let deliveryConfirmed = false;
    let sessionStatus = deliveredSession?.status || 'Not opened';
    let deliveredFaculty = attribFaculty;
    if (deliveredSession && DELIVERED_STATUSES.has(deliveredSession.status)) {
      // A session linked to the occurrence is authoritative; if a substitute
      // actually submitted it, credit the submitting faculty.
      deliveredFaculty = deliveredSession.facultyId || attribFaculty;
      const key = `${occ.occurrenceKey}|${deliveredFaculty}`;
      if (!deliveredSeen.has(key)) {
        deliveredSeen.add(key);
        delivered = true;
        deliveryConfirmed = Boolean(deliveredSession.deliveryConfirmed);
        if (inScope(deliveredFaculty)) {
          const row = statsFor(stats, deliveredFaculty);
          if (row) {
            row.delivered += 1;
            // A confirmed delivered duration overrides the scheduled duration.
            row.deliveredMinutes += Number(deliveredSession.deliveredMinutes || deliveredSession.durationMinutes || minutes);
            if (deliveryConfirmed) row.deliveryConfirmed += 1;
            else row.unconfirmed += 1;
          }
        }
      }
    }

    // Planned, still-undelivered credit is either future (pending) or a past
    // class without a register (unconfirmed) - never silently "delivered".
    const plannedCredit = ['Scheduled', 'Moved', 'Substitute', 'Makeup'].includes(attribution);
    let deliveryState = delivered ? 'Delivered' : '';
    if (!delivered && plannedCredit) {
      deliveryState = occ.date >= todayKey ? 'Pending' : 'Unconfirmed';
      if (inScope(attribFaculty)) {
        const row = statsFor(stats, attribFaculty);
        if (row) row[occ.date >= todayKey ? 'pending' : 'unconfirmedPast'] += 1;
      }
    }

    lines.push({
      occurrenceKey: occ.occurrenceKey,
      date: occ.date,
      day: occ.day,
      startTime: occ.startTime || occ.time || '',
      endTime: occ.endTime || '',
      subjectId: occ.subjectId,
      semesterId: occ.semesterId,
      section: occ.section || '',
      labGroup: occ.labGroup || '',
      room: occ.room || '',
      facultyId: attribFaculty,
      originalFacultyId: baseFaculty,
      attribution,
      occurrenceType: occ.occurrenceType,
      status: occ.status,
      changeId: occ.changeId || '',
      durationMinutes: minutes,
      durationHours: hours(minutes),
      allowed: Boolean(occ.allowed),
      delivered,
      deliveryConfirmed,
      sessionStatus,
      deliveryState: deliveryState || attribution,
      deliveredFacultyId: delivered ? deliveredFaculty : '',
      sessionId: deliveredSession?._id ? String(deliveredSession._id) : '',
      topicCovered: deliveredSession?.topicCovered || '',
      deliveredMinutes: Number(deliveredSession?.deliveredMinutes || 0),
      note: occ.note || occ.message || ''
    });
  }

  // Submitted sessions that do not resolve to a timetable occurrence (for
  // example legacy/ad-hoc sessions): still real delivered work, reported with
  // attribution 'Ad-hoc' rather than dropped.
  const occurrenceKeys = new Set(occurrences.map((o) => o.occurrenceKey));
  for (const s of sessions) {
    if (!DELIVERED_STATUSES.has(s.status)) continue;
    if (!subjectInScope(s.subjectId)) continue;
    if (s.occurrenceKey && occurrenceKeys.has(s.occurrenceKey)) continue;
    const key = sessionKey(s);
    if (deliveredSeen.has(key)) continue;
    // A legacy regular session may match occurrenceKey slot|date while the
    // occurrence key is the same; if not found it is an ad-hoc session.
    deliveredSeen.add(key);
    const facultyId = s.facultyId || '';
    if (!inScope(facultyId)) continue;
    const minutes = Number(s.deliveredMinutes || s.durationMinutes || 0);
    const row = statsFor(stats, facultyId);
    if (row) {
      row.delivered += 1;
      row.deliveredMinutes += minutes;
      if (s.deliveryConfirmed) row.deliveryConfirmed += 1;
      else row.unconfirmed += 1;
    }
    // Report as an unplanned/legacy delivered line only when no occurrence
    // lines exist for the same occurrence key.
    lines.push({
      occurrenceKey: s.occurrenceKey || key,
      date: new Date(s.attendanceDate).toISOString().slice(0, 10),
      day: '',
      startTime: '', endTime: '',
      subjectId: s.subjectId,
      semesterId: s.semesterId || '',
      section: s.section || '',
      labGroup: s.labGroup || '',
      room: s.room || '',
      facultyId,
      originalFacultyId: facultyId,
      attribution: 'Ad-hoc',
      occurrenceType: 'Session',
      status: s.status,
      changeId: s.changeId || '',
      durationMinutes: minutes,
      durationHours: hours(minutes),
      allowed: true,
      delivered: true,
      deliveryConfirmed: Boolean(s.deliveryConfirmed),
      sessionStatus: s.status,
      deliveredFacultyId: facultyId,
      note: 'Delivered session without a resolved timetable occurrence'
    });
  }

  return { period, stats, lines, occurrences };
}

export { hours as minutesToHours, DELIVERED_STATUSES };

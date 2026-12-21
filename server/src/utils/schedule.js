// Backward-compatible exports. The authoritative effective timetable resolver
// lives in services/effectiveTimetable.js (Step 04.4).
export {
  DAY_KEYS,
  ymd,
  isYmd,
  parseYmd,
  toMinutes,
  isPublished,
  slotAppliesTo,
  facultyResolver,
  isEffectiveChange,
  effectiveChangeFilter,
  occurrenceKeyFor,
  changeTypeOf,
  loadEffectiveChanges,
  changesForOccurrence,
  changesArrivingOn,
  buildSchedule,
  nextSession,
  buildFacultySchedule,
  resolveAttendanceAccess,
  facultyWorkloadBreakdown,
  summarizeWorkloadSessions
} from '../services/effectiveTimetable.js';

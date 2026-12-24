# Phase 1 Step 04.7 Implementation Report

Timetable-based attendance, faculty workload, academic reporting, PDF/CSV/XLSX export, audit, real-time and notifications.

## 1. Executive Summary

Step 04.7 builds on a partial implementation already in the working tree: the occurrence resolver, the attendance session lifecycle, the reporting framework with 20 report types, the CSV/XLSX/PDF writers, and the first integration test file. An audit at the start of this session found it about 55–60% complete. That file passed 129 of 149 tests, and several features in the specification were missing entirely: Late/Excused statuses, the Open lifecycle state, Returned corrections, delivery confirmation, timetable PDFs, the faculty workload page and the rebuilt attendance pages.

This session:

- fixed the 20 failing tests. Some were test bugs; others exposed real product bugs, listed in §6.
- implemented the missing backend behaviour: configurable statuses, complete-roster validation, time-window and backdate policy, explicit register opening, delivery confirmation, correction return/resubmit, self-approval and stale-target guards, and shortage-alert de-duplication.
- added a new report type, `timetable_schedule`, and added before/after values to the audit view.
- rebuilt the faculty and student attendance pages, and added a faculty **My Workload** page, timetable PDF buttons, and HOD/Dean attendance follow-up cards.
- added a second integration test file with 25 strict behaviour tests.

**Results:** the full integration suite passed **583/583 on two consecutive runs**. The client production build passes, and `git diff --check` is clean. No git staging, commits or pushes were made.

## 2. Scope and Objectives

- Mark attendance against effective timetable occurrences: regular, substitute, makeup, rescheduled and cancelled.
- Make every attendance policy configurable in Settings. Defaults reproduce the established behaviour.
- Track faculty workload from planned occurrences and submitted registers, with optional explicit delivery confirmation.
- Provide role-scoped reports with CSV, XLSX and PDF export, and timetable PDFs for each role.
- Audit every authority action with previous and updated values, and never store or render secrets.
- Keep real-time invalidation and notifications consistent with the Step 04.6 sync framework.

## 3. Preservation Constraints and Non-Goals

- No `git add`, commit, push, reset, PR or merge. Existing uncommitted work was preserved and extended, never discarded.
- No database resets. Every test file uses its own `dms_<step>_<pid>_<timestamp>` database and drops only that database.
- No hardcoded academic policy. Every new rule is a Setting, and its default reproduces previous behaviour.
- College isolation and department/school scoping are unchanged or stricter.
- No failing test was deleted or weakened, no timeout was raised to hide a failure, and no result was fabricated.
- Step 04.8 was not started.

## 4. Baseline Found at the Start of the Session

| Area | State before this session |
|---|---|
| Occurrence resolver (`academicOccurrence.js`) | Present; a lab-group filter excluded section-wide classes |
| Session lifecycle (`attendanceLifecycle.js`) | Present; no `Open` state; correction apply had a broken `select('_id -_id')` |
| Reporting (`reportingService.js`, 20 types) | Present; occurrence `blocked` not boolean; aggregates ignored Late/Excused credit |
| Attendance statuses | Present/Absent only |
| Corrections | No Returned state, no self-approval guard, no stale-target check; admin could decide HOD-stage requests |
| Faculty/Student attendance pages | Unchanged legacy pages (checkbox register) |
| Workload UI | None for faculty |
| Timetable PDFs | None |
| Tests | `academicStep047.int.mjs`: 129/149 passing |

## 5. Test Fixes (legacy file `academicStep047.int.mjs`)

These were genuine test defects, fixed without weakening the assertions:

- Twelve URLs used single-quoted `'/api/...${...}'` strings, so the parameters were never interpolated. They now use template literals.
- Wrong response paths: `summary.period.from/to`, `rows[].periodFrom`, `pageMetrics({ orientation })`.
- Date comparisons depended on the machine's time zone. They now use `academicToday({})` UTC keys.
- TC141 tried to make an admin mark a faculty-audience notification as read. It now checks that an outsider gets 404 and the owner can mark it read.
- TC06: the catalogue count went from 20 to 21 because this step adds `timetable_schedule`.

## 6. Product Bugs Found and Fixed

| Bug | Fix |
|---|---|
| `markRead` returned 500 on an invalid id | Returns 404 for any non-24-hex id |
| `applyApprovedCorrection` used `.select('_id -_id')` (invalid projection) | `.select('_id')` |
| Shortage flag used the rounded percentage (74.6% shown as 75% → not short) | Uses the exact ratio |
| `classesNeeded` returned 0 at a 100% threshold when already short | Returns `null` (unreachable), and the UI says so |
| Occurrence `blocked` was a code string, so clients treated `''` and codes inconsistently | Boolean `blocked` plus a `blockCode` string |
| A lab-group filter hid section-wide classes | Includes `labGroup ∈ {group, '', null}` |
| Admin could approve corrections at HOD stage | Admin decides only `Admin`-stage (escalated) requests |
| A reviewer could decide their own request | 403 `SELF_APPROVAL` |
| Approving a correction could overwrite a record that had changed since the request | 409 `CORRECTION_TARGET_CHANGED`; the apply filter also requires `status: oldStatus` |
| Shortage alert sent after every class while a student stayed short; suppressed when the class average was fine | Per-student evaluation; one alert per subject and percentage (`recordId: shortage:<subject>:<pct>`) |

## 7. Attendance Status Policy (Late / Excused)

- New Settings (whitelisted in `utils/settings.js`):
  - `attendanceLateEnabled` (false)
  - `attendanceExcusedEnabled` (false)
  - `attendanceLateWeight` (1)
  - `attendanceExcusedPolicy` (`exclude`, `present` or `absent`; default `exclude`)
- `attendanceStatusPolicy()` / `allowedAttendanceStatuses()` in `utils/attendancePolicy.js` are the single source of truth.
- `evaluateRecords` computes a per-record `credit`. Late earns `lateWeight` and counts as attended. Excused is excluded from the denominator by default.
- Summaries report `late`, `excused`, `credited`, `percentage` (from credit), `shortage` and `needed`.
- Reports (student/subject/daily/department/institutional) aggregate `credited`, summed in hundredths to avoid floating-point drift.

## 8. Register Submission

`POST /api/attendance` accepts two input shapes:

- the legacy `presentRollnos` (everyone else Absent), unchanged;
- explicit `records: [{ rollno, status, remark }]`.

Validation:

- `STATUS_NOT_ALLOWED`: a status the policy has not enabled.
- `DUPLICATE_STUDENT`: the same roll number twice.
- Out-of-roster students are rejected.
- `INCOMPLETE_ROSTER` (with an `unmarked` list): a final submission with unmarked students while `attendanceRequireCompleteRoster` is true (the default). Unmarked students are **never** saved as Absent.
- Drafts may be partial, and the roster endpoint resumes them with `''` statuses.

## 9. Faculty Remarks Privacy

`Attendance.remark` (max 300) is visible to staff only. `GET /api/attendance` strips it for students, and the student portal summary never includes it (verified by ATT05).

## 10. Time Window and Backdate Policy

Settings: `attendanceMaxBackdateDays`, `attendanceOpenBeforeMinutes`, `attendanceCloseAfterMinutes`. All default to `null`, meaning no restriction.

- Each rule is evaluated against the occurrence's start and end times in `academicTimezone`. If that is unset or invalid, server local time is used.
- Error codes: `BACKDATE_NOT_ALLOWED`, `ATTENDANCE_NOT_OPEN`, `ATTENDANCE_WINDOW_CLOSED`.
- A `Reopened` register is exempt because an authority explicitly reopened it.
- Rules apply to the faculty role only. HOD/admin corrections keep their existing paths.

## 11. Opening a Register

`POST /api/attendance/sessions/open` (faculty/HOD):

- resolves the authoritative occurrence; returns 409 `NO_OCCURRENCE` if there is none;
- applies the same authorization as submission (assigned faculty, accepted substitute, college isolation) and the time-window policy;
- is race-safe on the session's unique index, and idempotent: a repeat call returns the same session with `opened: false`;
- audits `attendance-opened`.

The lifecycle now allows Scheduled → Open → Draft/Submitted/Cancelled.

## 12. Class Delivery Confirmation

`POST /api/attendance/sessions/:id/delivery` takes `topicCovered`, `deliveredMinutes` (a whole number from 1 to 600), optional `teachingRemarks` and actual start/end times.

- Only the conducting faculty or the department HOD may call it, and only on a submitted register (409 `REGISTER_NOT_SUBMITTED` otherwise).
- Writes are version-guarded. An identical replay returns `replayed: true` and writes no second audit entry.
- Audit entries are `class-delivery-confirmed` or `class-delivery-adjusted`, with previous and updated values.
- New setting `workloadDeliveryRequiresConfirmation` (default false). When false, a submitted register confirms delivery, as before. When true, submission leaves `deliveryConfirmed: false` until the faculty confirms.
- Workload uses the confirmed `deliveredMinutes` when set, otherwise the scheduled duration.

## 13. Correction Workflow

- New state `Returned`: an HOD or admin returns a request with a reason (at least 3 characters). The requester is notified and the action is audited.
- `POST /api/student/corrections/:id/resubmit` and `/api/faculty/corrections/:id/resubmit` move Returned → Pending. Only the requester can resubmit, the write is version-guarded, and the action is audited.
- Withdraw now also works on Returned requests.
- Settings:
  - `attendanceStudentCorrections` (true): 403 `STUDENT_CORRECTIONS_DISABLED` when switched off.
  - `attendanceCorrectionWindowDays` (null): 403 `CORRECTION_WINDOW_CLOSED` once the window has passed.
- Requests may carry `evidence`. Approval records `appliedAt` and `appliedValues { previousStatus, updatedStatus, attendanceVersion }`, and marks the session `corrected`.
- Existing stage rule, preserved: on an open register the faculty's verification applies the change directly; on a locked register it goes to the HOD.

## 14. Substitute Authority

`TimetableChange` treats only `Approved` and `Completed` as effective. A substitute who has not accepted (`AwaitingSubstituteAcceptance`) or who declined therefore has no attendance authority, while the original faculty is blocked once an accepted substitute owns the occurrence. This was already implemented; it was verified during this step.

## 15. Faculty Workload

`computeWorkload` now reports, per line:

- `deliveryState`: Delivered, Pending (future) or Unconfirmed (past, no register)
- `sessionId`, `topicCovered`, `deliveredMinutes`

Per faculty it adds `pending`, `unconfirmedPast` and `compliancePercent` (delivered / (scheduled + substitute + makeup)).

`faculty_workload_detail` adds Delivery and Topic columns, and its summary adds `deliveryConfirmed`, `unconfirmed`, `pending`, `unconfirmedPast` and a whole-period `bySubject` breakdown. Rows are paginated; the breakdown is not.

`faculty_attendance_compliance` adds `notSubmitted` (past planned classes without a register).

## 16. Reporting Additions

- **`timetable_schedule`** (all roles, landscape): a printable effective timetable with Date, Day, Time, Subject, Class, Room, Faculty, Type and Remark (substitute for…, moved from…, cancelled). It uses the same scoped occurrence resolution as `timetable_occurrences`. New `room` filter (case-insensitive).
- `rescheduled_makeup_classes` summary: `makeupPending`.
- `attendance_audit` / `/api/step047/audit`: new **Before → after** column built by `auditChangeText()`. Keys matching password/token/secret/otp/hash/authorization are always rendered as `[redacted]`.

## 17. Notifications

- Shortage alerts are de-duplicated per subject and percentage. A further drop or change raises a new alert, and the message includes the classes needed to recover.
- A Returned correction notifies the requester.
- The HOD pending-attendance reminder is the existing `POST /api/hod/attendance/remind`.

## 18. Real-Time Synchronization

No new client mapping was needed. Writes under `/attendance/` and `*correction*` already invalidate the attendance, requests and workload domains through the Step 04.6 `syncPolicy`. The new pages subscribe to `attendance.updated`, `attendance.corrected`, `workload.updated` and `timetable.updated`.

## 19. Frontend: Faculty Attendance (`client/src/pages/faculty/Attendance.jsx`)

- Classes for the selected date come from `/api/attendance/occurrences`, with time, type badge (Substitute/Makeup/Rescheduled), room, and blocked reason.
- A fallback subject picker covers classes missing from the published timetable.
- The roster offers the enabled status buttons, search, filtering (unmarked or by status), mark all present or absent, clear, and a per-student faculty note.
- Live counts. Save draft / resume. Submission needs a confirmation step and is disabled while students are unmarked if a complete roster is required.
- Double submission is prevented with a ref-based busy guard. The existing roster-conflict guard is preserved.
- An "Open register" action, a delivery-confirmation form after submission, a correction request for submitted entries, the register PDF download, and a 30-day register history.

## 20. Frontend: Student Attendance (`client/src/pages/student/Attendance.jsx`)

- Policy notes that include the Late/Excused rules. Overall and subject cards with late/excused counts, shortage points, and a "requirement cannot be reached" message.
- A recovery planner (what-if projection). A monthly table. List and calendar views with subject, status and month filters.
- Correction requests with a chosen target status and evidence. Resubmit (showing the reviewer's question) and withdraw.
- Summary and detailed PDF downloads.

## 21. Frontend: My Workload (`client/src/pages/faculty/Workload.jsx`, route `/faculty/workload`)

- Cards: planned, delivered (hours), pending/not submitted, compliance.
- A subject-wise table, and a class-by-class list with a delivery-state filter and pagination.
- "Confirm" deep-links to the attendance page for that class. PDF, Excel and CSV download.

## 22. Frontend: Other Changes

- `TimetablePdfButton` on the student and faculty timetable pages (current week, server-scoped).
- `AcademicAlerts` on the HOD and Dean dashboards: students below threshold, pending corrections, registers not submitted this month (plus unconfirmed delivery), and upcoming makeup classes. Each card's count comes from the report it links to.
- Academic Reports accepts `?report=<type>` deep links and has a Room filter.
- Navigation entry: Faculty → My Workload.

## 23. Test Suites

| File | Tests | Notes |
|---|---|---|
| `academicStep047.int.mjs` (existing, fixed) | 149 | Uses its own TC01–TC150 numbering (see §25) |
| `attendanceStep047.int.mjs` (new) | 25 (ATT01–ATT25) | Strict behaviour tests for everything added in this session |
| All earlier suites | 409 | Unchanged, all passing |

## 24. New Behaviour Coverage Map (ATT01–ATT25)

| Area | Tests |
|---|---|
| Status policy, roster validation, drafts | ATT01–ATT04 |
| Late/Excused storage, remark privacy, weighted percentage | ATT05–ATT06 |
| Backdate, close-after and open-before windows; default open | ATT07–ATT10 |
| Open register (idempotent, audited, authorized) | ATT11–ATT12 |
| Delivery confirmation (validation, idempotency, audit, policy switch) | ATT13–ATT14 |
| Return/resubmit, stale target, apply plus audit, self-approval, window/switch | ATT15–ATT19 |
| Shortage alert de-duplication | ATT20 |
| Workload detail fields, not-submitted counts, timetable schedule plus PDF, audit before/after and redaction, dashboard sources | ATT21–ATT25 |

## 25. Known Test Gaps (stated plainly)

- `academicStep047.int.mjs` numbers its tests TC01–TC150 by its own scheme, not the specification's numbering. A one-to-one map from specification TC numbers to tests was **not** produced.
- Some tests in that file are weak placeholders written before this session: TC72, TC75, TC80, TC84, TC89 and TC91 assert `true`, and TC66–TC79 mostly assert only `status < 500`. They were left as found. ATT15–ATT19 now cover the correction workflow strictly, but the placeholders should be strengthened or removed in review.
- ATT09 (open-before window) skips itself if the suite runs between 23:57 and midnight local time, because its fixture class starts at 23:58.
- No automated UI tests exist for the rebuilt pages.

## 26. Automated Test Results

```
npm --prefix server run test:integration   (run 1)  tests 583  pass 583  fail 0
npm --prefix server run test:integration   (run 2)  tests 583  pass 583  fail 0
node --test tests/integration/attendanceStep047.int.mjs   tests 25  pass 25
node --test tests/integration/academicStep047.int.mjs     tests 149 pass 149
```

## 27. Build and Static Checks

- `npm --prefix client run build`: passes. Only the existing chunk-size warning (bundle above 500 kB) remains.
- `node --check` on every changed server file: passes.
- `git diff --check`: no whitespace errors. Git prints LF→CRLF notices only.

## 28. Browser Verification

**Not performed in this session.** The application was not run in a browser. The manual checklist below is pending.

## 29. Pending Manual Browser Checklist

1. Faculty → Attendance: today's classes list shows substitute/makeup/rescheduled badges; a cancelled class shows its reason and no button.
2. Mark a class with search, filter and mark-all; save a draft; reload; the draft resumes.
3. Submit with unmarked students (blocked); submit complete (confirmation shows counts); double-clicking Submit sends one request.
4. Enable Late/Excused in Settings; status buttons appear; student percentage reflects the Late weight.
5. Confirm delivery; My Workload shows the topic and minutes; Excel/CSV/PDF downloads open.
6. Student → Attendance: calendar view, monthly table, recovery planner; the faculty note is not visible anywhere.
7. Student correction → faculty verify on a locked register → HOD returns → student resubmits with clarification → HOD approves; each step updates other open portals without a manual refresh.
8. Timetable PDF from the student and faculty timetable pages: landscape, own classes only.
9. HOD/Dean dashboards: the follow-up cards link to the matching report, and the counts match.
10. Academic Reports → Audit: a delivery entry shows "Before → after".
11. Configure `attendanceCloseAfterMinutes`: a late submission is refused with a clear message; the HOD reopens and the faculty can submit.

## 30. Files Modified

**Server:**

- `controllers/attendanceController.js`: records, statuses, roster, window, open, delivery, shortage alerts, remark privacy
- `controllers/attendanceCorrectionController.js`: Returned, resubmit, window/switch, self-approval, stale target, evidence
- `controllers/notificationController.js`: invalid id returns 404
- `controllers/studentPortalController.js`: status policy, return reason and evidence in the student response
- `models/Attendance.js`, `models/AttendanceSession.js`, `models/AttendanceCorrection.js`, `models/Setting.js`
- `routes/index.js`: open, delivery, resubmit routes
- `utils/attendancePolicy.js`, `utils/attendance.js`, `utils/settings.js`

**Server, pre-existing untracked Step 04.7 files extended in this session:**

- `services/academicOccurrence.js`, `services/attendanceLifecycle.js`, `services/reportingService.js`, `services/workloadService.js`
- `tests/integration/academicStep047.int.mjs`

**Client:**

- `App.jsx`, `components/Layout.jsx`
- `pages/faculty/Attendance.jsx`, `pages/student/Attendance.jsx`
- `pages/faculty/Timetable.jsx`, `pages/student/Timetable.jsx`
- `pages/hod/Dashboard.jsx`, `pages/dean/Dashboard.jsx`
- `pages/AcademicReports.jsx`

Other files in `git status` (for example `collegeReportsController.js`, `deanController.js`, `hodController.js`, `Notification.js`, `Student.js`, `pdf.js`, `syncPolicy.js`, and the untracked reporting/roster/CSV/XLSX/PDF utilities) were changed by earlier Step 04.7 work before this session and were preserved as found.

## 31. New Files (this session)

- `server/tests/integration/attendanceStep047.int.mjs`
- `client/src/pages/faculty/Workload.jsx`
- `client/src/components/TimetablePdfButton.jsx`
- `client/src/components/AcademicAlerts.jsx`
- `Step047_Implementation_Report.md`

## 32. Database / Migration / Configuration Notes

- **No migration is required.** All new fields have defaults or are optional, and existing documents stay valid.
- New enum values: Attendance/draft status `Late` and `Excused`; session `Open`; correction `Returned`. Code that switches on these enums elsewhere should treat unknown values safely. All current code paths were checked.
- New Settings, all defaulting to the previous behaviour:
  - `attendanceLateEnabled`, `attendanceExcusedEnabled`, `attendanceLateWeight`, `attendanceExcusedPolicy`
  - `attendanceOpenBeforeMinutes`, `attendanceCloseAfterMinutes`, `attendanceMaxBackdateDays`
  - `attendanceCorrectionWindowDays`, `attendanceStudentCorrections`, `attendanceRequireCompleteRoster`
  - `workloadDeliveryRequiresConfirmation`
- Set `academicTimezone` in Settings if the server's time zone differs from the institution's. The time-window rules depend on it.
- Shortage notifications created before this change used the session id as `recordId`. After deployment, each currently-short student may receive one new alert under the `shortage:<subject>:<pct>` key.

## 33. Residual Limitations and Risks

- No settings UI was added for the new attendance policies. They are stored, validated and whitelisted for the existing settings endpoint, but an admin form for them is not part of this change.
- Pending makeup is reported (dashboard card and report), but no automatic makeup reminder notification is sent.
- The "Registers not submitted" dashboard card resolves a month of occurrences per load. It is fine at current scale but worth caching for large colleges.
- The faculty attendance page reads up to 60 history sessions. Longer history lives in the reports.
- Client bundle size warning (pre-existing).

## 34. Suggested Commit Message (not executed)

```
Phase 1 step 4.7: timetable attendance, workload, reporting and audit

- Late/Excused status policy with weighted credit; complete-roster validation,
  drafts, faculty-only remarks, time-window and backdate policy
- Explicit register opening and class delivery confirmation (idempotent, audited)
- Correction return/resubmit, self-approval and stale-target guards,
  correction window and student-request switch
- Shortage alerts de-duplicated per subject and percentage
- Workload delivery state, confirmed minutes, compliance and subject breakdown
- timetable_schedule report and timetable PDFs; audit before/after column
- Rebuilt faculty/student attendance pages, My Workload page,
  HOD/Dean follow-up cards
- Fix markRead 500, invalid correction projection, rounded shortage flag,
  lab-group occurrence filter, admin HOD-stage approval
- Tests: academicStep047 fixed (149), attendanceStep047 added (25); suite 583/583
```

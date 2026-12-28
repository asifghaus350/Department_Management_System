# Phase 1 Step 04.8: Final Regression and Implementation Report

Date: 2026-12-28 · Branch `user/asif/22june` · Baseline HEAD `a5c06dc`

---

## 1. Executive summary
I verified the timetable system (Steps 04.1–04.7) across all roles and colleges.

**Evidence collected:**
- **Integration suite:** run three times after the fixes.
- **Live isolation probe:** 116 timetable-domain routes × 5 roles from a second college, 580 calls.
- **Frontend contract audit:** every timetable-related client call checked against the server.
- **New end-to-end tests:** cover the workload example from the specification and parse the PDF, XLSX and CSV contents.

**Defects:**
- 20 confirmed: 5 CRITICAL, 3 HIGH, 5 MEDIUM, 7 LOW.
- 14 fixed, each with a regression test that fails on the old code and passes now.
- 6 remain, all LOW: navigation polish, out-of-scope links, and test quality.

**Not done:** browser end-to-end testing. No browser automation is installed in the repository, so every browser check below is listed as **not executed**.

**Overall status: C (FIXES REQUIRED, low severity only).** Every CRITICAL, HIGH and MEDIUM defect is fixed. Six LOW items remain open, and browser verification is still pending.

## 2. Current branch and baseline reference
- **Branch and commit:** `user/asif/22june`, HEAD `a5c06dc` ("Fix date-dependent TC106/TC107 by requesting the fixture week explicitly").
- **Working tree at start:** clean except the untracked `Settings_Per_College_Proposal.md`. That is the Phase A proposal; Phase B is **not approved and not implemented**.

## 3. Existing implementation inventory
| Area | Implementation |
|---|---|
| Timetable draft/review/publish | `timetableController`, `academicsAdminController`, `hodController` |
| Teaching allocation | `hodController`, `teachingScope` service, `TeachingAllocation` model |
| Conflict detection | `timetableConflictService` |
| Class changes (Step 04.4) | `timetableChangeService`, `TimetableChange` model |
| Acting authority (Steps 03, 04.5) | `effectiveAuthority`, `authorityLifecycle`, `adminOperationsController` |
| Dean oversight | `deanOversightController` |
| Occurrence resolution | `academicOccurrence`, `effectiveTimetable` |
| Attendance | `attendanceController`, `attendanceCorrectionController` |
| Workload | `workloadService` |
| Reports | `reportingService`, `utils/pdf.js`, `utils/xlsx.js` |
| Real-time | `src/realtime`, sync middleware |

**Existing reports:** Step044–Step047. Step041–043 reports are not in the repository.

## 4. Baseline test results
| Check | Result |
|---|---|
| `npm test` (unit) | 16 / 16 pass |
| `npm --prefix server run test:integration` | 602 tests, 89 suites, 602 pass, 0 fail/skip/cancel, ~100.6 s |
| Client build | success; existing chunk-size warning (>500 kB) |
| `git diff --check` | clean |

## 5. Total modules inspected
20 modules, as listed in the final status table (§53).

## 6. Backend files inspected
- **Routes:** `routes/index.js`, all timetable, attendance, report, acting and dean routes.
- **Middleware:** `collegeScope.js`, `auth.js`, `hodAccess.js`.
- **Controllers:** `timetableController`, `academicsAdminController`, `hodController`, `deanOversightController`, `attendanceController`, `attendanceCorrectionController`, `catalogController`, `reportController`, `adminOperationsController`, `academicAuthorityController`.
- **Services:** `timetableConflictService`, `timetableChangeService`, `effectiveTimetable`, `academicOccurrence`, `workloadService`, `reportingService`.
- **Utilities:** `utils/crud.js`, `utils/pdf.js`, `utils/xlsx.js`.
- **Models:** `Timetable`, `TimetableChange`, `TeachingAllocation`, `AttendanceSession`, `Attendance`, `AttendanceCorrection`, `ActingAssignment`, `Semester`, `Subject`, `Course`.

## 7. Frontend files inspected
- **HOD pages:** Timetable, Allocations, Attendance, Reports, Marks, Overview, Dashboard.
- **Faculty pages:** Timetable, Subjects, Attendance, Workload.
- **Student pages:** Timetable, Attendance.
- **Dean pages:** TimetableOversight, Reports, Dashboard.
- **Admin pages:** ActionableTasks, Dashboard, timetable draft pages.
- **Shared components:** TimetableChangePanel/Form, ConflictPreview, TimetablePdfButton, ActingBanner, NotificationBell, Layout.
- **Other client code:** `App.jsx` routes, `api/http.js`, `AuthorityContext`.

## 8. Database relationships verified
- **College chain:** `Course.collegeId` → `Semester.courseId` → `Subject.semesterId`. Semester and Subject have **no** `collegeId` field. This was the root cause of defects D3 and D5.
- `Timetable.collegeId/courseId/semesterId/subjectId`, and its section, lab group and batch placement.
- `TeachingAllocation.identityCore`, with a unique index on Approved rows.
- `TimetableChange.slotId` and `occurrenceKey = <slotId>|<date>`; `activeKey` for de-duplication.
- `AttendanceSession.occurrenceKey`, which links a session to an occurrence for workload delivery.
- `ActingAssignment` statuses run `Pending Approval → Approved → (accept) Active`, with `RoleAssignment.appointmentRef`.

## 9. API contracts verified
The frontend contract audit covered every timetable-related client call: route, role, request body and response shape.

**Matching:** faculty timetable, effective view, allocations and attendance; HOD timetable, allocations, attendance and corrections; the whole change-request flow; student timetable and attendance; the step047 catalogue, reports and exports; TimetablePdfButton; ConflictPreview; admin draft operations.

**Mismatched:** defects D6–D13 (§32).

## 10. Complete role-permission matrix
Verified by automated tests (existing suites plus Step 04.8):

| Action | Admin | HOD | Acting HOD | Dean | Faculty | Student |
|---|---|---|---|---|---|---|
| Create/edit timetable draft | ✔ own college | ✖ 403 | ✖ | ✖ | ✖ 403 | ✖ 403 |
| Review/approve slot | ✖ 403 | ✔ own dept (approve perm) | ✔ with `timetable.approve` | ✖ | ✖ | ✖ |
| Publish slot | ✖ 403 | ✔ (publish perm) | ✔ with `timetable.publish` | ✖ | ✖ | ✖ |
| Teaching allocation create/review/revoke | admin entry only | ✔ | ✔ per delegated perms; self-approval blocked | ✖ | ✖ | ✖ |
| Change request create | ✔ | ✔ | ✔ | ✖ 403 | ✔ own slot | ✖ |
| Change review / assign substitute / reverse | ✖ 403 | ✔ | ✔ per perms | read-only | substitute accepts or declines own invitation | ✖ |
| Legacy one-day change / undo | ✔ (admin route) | ✔ permanent only | ✖ 403 (UI now hides it) | ✖ | ✖ | ✖ |
| Attendance session lock/reopen | ✔ own college | ✔ own dept | ✔ | ✖ | submit/cancel own | ✖ |
| Attendance record edit/delete | ✔ own college | ✔ own dept | ✔ | ✖ | ✖ | ✖ |
| Workload report | ✔ | ✔ dept | ✔ | ✔ school | own row only | ✖ 403 |
| Dean oversight | ✖ 403 | ✖ | ✖ | ✔ school, read-only | ✖ | ✖ |
| Approve acting assignment | ✔ | ✖ | ✖ | ✖ | accept/decline own | ✖ |

## 11. Cross-role synchronization matrix
- **Covered by existing suites** (`crossPortalRealtimeStep046`, `realtimeSync`, `crossRoleConnectivity`, `timetableChangesStep044` socket tests):
  - publish → faculty and student views
  - change approval → student and faculty effective views
  - substitute invitation → the substitute
  - attendance submission → HOD registers
- **Not re-tested in a browser:** the socket-driven UI refresh.

## 12. Timetable lifecycle verification
Existing `timetableWorkflow.int.mjs` covers:
- draft, review (approve, reject, return) and publish
- idempotent republish, and visibility only after publication
- placement filters (section, lab group, batch, programme, elective)
- audit actions

All pass in every run. Step 04.8 added no new lifecycle defects.

## 13. Teaching allocation verification
`teachingAllocationStep042` and `allocationDuplicates` cover:
- create, review, revoke and `Proposed` status when approve is denied
- duplicate rejection (`DUPLICATE_TEACHING_ALLOCATION`) and self-approval blocking

All pass. Gap: transfer has no dedicated endpoint (Replaced via review) and none of these suites exercise it.

## 14. Conflict detection verification
`timetableConflicts.int.mjs` covers the faculty, room, section, lab group, unavailable, holiday, break and capacity checks, the boundary rule (start inclusive, end exclusive) and concurrent publish (exactly one 200).

**New in Step 04.8:** the stored-slot conflict indicator is now one shared helper, `annotateConflictCounts`, used by the admin/HOD list and by Dean oversight (D9). E3.1 tests it.

**Weak existing test:** the `ELECTIVE_CONFLICT` case only asserts `conflicts.length >= 0`.

## 15. Cancellation verification
- **Existing:** `timetableChangesStep044` covers create, review, reject, return, withdraw and reverse.
- **New:** E1 checks that cancelled classes are excluded from scheduled credit and counted as cancelled (2 classes, 2 h). E4 checks that only effective changes appear in, and can be undone from, the legacy HOD panel.

## 16. Rescheduling verification
Existing `timetableChangesStep044` covers new-date validation and the effective view, where the original occurrence shows `Rescheduled`/`movedTo` and the new one shows `Moved`. All pass.

## 17. Substitution verification
- **Existing:** eligibility, leave and busy checks, invitation, accept and decline, and the original faculty being blocked from attendance after acceptance.
- **New (E1):** the substitute class is credited to B (1 substitute class, 1 h, 1 delivered) and not to A.

## 18. Makeup class verification
Existing coverage: `DUPLICATE_MAKEUP`, wrong weekday, past date, `MAKEUP_LINKED` blocking reversal, and the makeup session in the effective view. All pass.

## 19. Acting authority verification
- **Existing** (`actingTimetableAuthorityStep045`, `userRoles`): delegated permission strings, expiry, revocation, 410 on acceptance after expiry, self-approval blocking and handover.
- **Defect D6:** the lifecycle could not be completed from the UI.
- **New (E5):** the full sequence create → admin approval list → approve → appointee list → accept → active-role switch now works. Acting Dean requires `schoolId`, which the form now sends.

## 20. Dean oversight verification
Fixed D5, D9, D10 and D11:
- school-scoped filter lists
- computed conflict counts
- correct date comparison
- faculty filter applied, and the faculty/subject filters mapped onto change fields
- drill-down keeps the filters

New tests E3.1–E3.4.

## 21. Attendance verification
- **Existing:** `attendanceStep047` (25 tests) and `academicStep047` cover the attendance lifecycle.
- **Fixed CRITICAL D1/D2:** session actions, record edits and corrections treated every caller as MAIN.
- **New tests:** `collegeIsolationStep048` D1/D2, including positive tests that COL-B staff can now manage their own registers.

## 22. Workload verification
Specification example, end to end (E1.1–E1.6):

| | A | B | Total |
|---|---|---|---|
| Delivered classes | 6 | 1 (substitute) | 7 |
| Delivered hours | 6 | 1 | **7** |
| Cancelled | 2 (2 h) | 0 | 2 |
| Pending | 1 | 0 | 1 |
| Scheduled credit | 7 (6 delivered + 1 pending) | — | — |

- **On the old code:** the core attribution was already correct. E1.1 failed there only because the subject filter was ignored (D14).
- **New:** the subject filter now flows into `computeWorkload`. E2.1 checks that unfiltered shows 7 delivered (including an ad-hoc OS session) and `subjectId=OS` shows 1.

## 23. PDF verification
- **E1.6** parses the PDF text operators (`(...) Tj`): the report title, both faculty names and the period dates are present. It also checks the `%PDF-` header and `%%EOF` trailer.
- **Existing TC119/TC122/TC125:** header, MIME type and multi-page output.

## 24. Excel and CSV verification
- **E1.4 (CSV):** an RFC 4180 parser looks up columns by header label. A's Delivered = 6, Deliv. hrs = 6, Cancelled = 2; B's Substitute = 1, Deliv. hrs = 1.
- **E1.5 (XLSX):** the stored ZIP is unpacked, the worksheet XML parsed, and the same figures checked as typed numeric cells.
- **Existing tests:** BOM, formula-injection safety and leading-zero roll numbers.

## 25. Audit verification
Existing suites check the audit actions and fields for the timetable, allocation, change, acting and attendance lifecycles (`timetable-*`, `allocation.*`, `timetable-change-withdrawn`, ...). All pass. Step 04.8 added no new audit defects.

## 26. Real-time verification
- **Existing suites:** `realtimeSync` (10), `crossPortalRealtimeStep046`, and the socket tests in `timetableChangesStep044`.
- **Observation:** in 1 of 3 full runs, `realtimeSync` TEST03 missed its 3-second invalidation window under suite load. Its late sync checks then pushed TEST59's counter from 16 to 18. The file passes 3/3 on its own and in the other two full runs. It is listed as remaining item R6.
- **Not done:** I did not raise the timeouts, because the spec forbids hiding defects that way.

## 27. College isolation verification
**Live probe:** throwaway DB, 116 timetable-domain routes × 5 COL-B roles (admin, HOD, dean, faculty, student), with MAIN marker strings and before/after snapshots of MAIN data.

| | Leaks | MAIN-changing writes | 5xx |
|---|---|---|---|
| Before fixes | 4 | 5 | 0 |
| After D1–D4 fixes | **0** | **0** | **0** |

Fixed: D1–D5. New tests: `collegeIsolationStep048.int.mjs` (23 tests) and E3.4.

## 28. Concurrency verification
- **Existing real-DB concurrency tests (pass):**
  - concurrent publish of one slot returns exactly one 200 (`timetableConflicts`)
  - duplicate allocation uniqueness (unique index on `identityCore`)
  - duplicate occurrence attendance gives 409 `DUPLICATE_OCCURRENCE_ATTENDANCE`
  - optimistic `expectedVersion` on corrections
- **Not added in Step 04.8:** new concurrency tests.
- **Configuration:** the suite runs with `--test-concurrency=4`; no serial forcing was added.

## 29. Responsive UI verification
**Not executed.** There is no browser tooling, so this needs manual checking (§51).

## 30. Performance observations
- Full integration suite: 86–127 s for 641 tests at concurrency 4. Slower runs coincide with the realtime timing observation.
- Workload reports compute occurrences on the fly per department. The 10-day fixture responds in under 100 ms.
- Client bundle exceeds 500 kB (an existing warning).

## 31. Browser end-to-end results
**Not executed.** No Playwright or Cypress is installed, and I did not drive a browser. Scenarios 01–06 were executed at the API level only, through the integration tests. They are **not** claimed as browser-tested.

## 32. Complete defect inventory
| ID | Sev | Area | Defect | Status |
|---|---|---|---|---|
| D1 | CRITICAL | Attendance sessions/records | `sameCollege()` was passed a string instead of the request object, so every caller was treated as MAIN. College B could submit/lock/reopen/cancel MAIN sessions and edit/delete MAIN attendance. Non-MAIN colleges could not manage their own | Fixed |
| D2 | CRITICAL | Attendance corrections | The same bug in 6 correction handlers: cross-college decisions possible, own-college verification blocked | Fixed |
| D3 | CRITICAL | Catalog | `/api/subjects` and `/api/semesters` listed every college's rows. Admin PUT/DELETE/POST could alter, or attach rows to, another college's catalog | Fixed |
| D4 | CRITICAL | Legacy reports | `/api/reports/attendance` and `/api/reports/shortage` read all colleges' attendance and students | Fixed |
| D5 | CRITICAL | Dean oversight | Filter lists queried a `collegeId` that Semester/Subject lack. MAIN deans received other colleges' subject and semester names; other deans got empty lists | Fixed |
| D6 | HIGH | Acting HOD/Dean UI | New assignments never appeared (no approve action), there was no appointee accept/decline UI, and the acting-Dean form had no `schoolId`. The lifecycle could not be completed in the UI | Fixed |
| D7 | HIGH | HOD/Dean exports | Plain `<a href="/api/...">` export links (HOD Reports ×5, HOD Marks ×2, Dean Reports ×5) cannot send the Bearer token, so they always got 401 | Fixed |
| D8 | HIGH | HOD class-changes panel | Pending/Draft/Returned/awaiting-substitute requests were listed as changes. "Undo" withdrew them, bypassing review and notifications. Undo/Change-date were shown to Acting HODs, who always got 403 | Fixed |
| D9 | MEDIUM | Dean oversight | Conflict counts read a stored `conflictCount` field that does not exist, so they were always 0 | Fixed |
| D10 | MEDIUM | Dean oversight | The date filter compared `Date.toString()` text against `YYYY-MM-DD`. "To date" removed every slot | Fixed |
| D11 | MEDIUM | Dean oversight | The faculty filter was ignored. Drill-down dropped the filters. Change filters used fields that only exist under `original` | Fixed |
| D12 | MEDIUM | Faculty My Subjects | "Open register" chose the allocation by subject only, so it could open the wrong section's register | Fixed |
| D13 | MEDIUM | Notifications | Correction notifications linked to `/faculty/corrections` and `/hod/corrections`, which do not exist, so users bounced to the dashboard | Fixed |
| D14 | LOW | Faculty Workload | The summary cards ignored the subject filter | Fixed |
| R1 | LOW | Deep links | `?change=`, `?subject=` and `?semesterId=` query parameters are not read by their target pages | Open |
| R2 | LOW | Dean dashboard | "Open" links target `/dean/*/:id` routes that do not exist. Outside timetable scope | Open |
| R3 | LOW | HOD dashboard | `pending.timetableChanges` is returned but has no action card | Open |
| R4 | LOW | Faculty My Subjects | Plain `<a href>` in-app links cause full page reloads. Nothing breaks | Open |
| R5 | LOW | Test quality | Vacuous Step047 assertions: TC80 is `assert.ok(true)`; several tests assert only `if (rows.length > 0)`; the `ELECTIVE_CONFLICT` test asserts `>= 0` | Open (not deleted or weakened; flagged for strengthening) |
| R6 | LOW | Test stability | `realtimeSync` TEST03/TEST59 failed once under full-suite load (§26) | Open |

**Suspected, not confirmed** (not counted):
- `GET /api/admin/academic/shared-requests`: SharedFacultyRequest/LabBooking have no `collegeId`.
- A deep-linked register opens with `slotId: ''`.
- The class-register PDF omits `labGroup`.

## 33. Critical defects discovered
D1, D2, D3, D4, D5. All are college data exposure or unauthorized cross-college academic operations.

## 34. High-severity defects discovered
D6, D7, D8.

## 35. Medium-severity defects discovered
D9, D10, D11, D12, D13.

## 36. Low-severity defects discovered
D14, R1, R2, R3, R4, R5, R6.

## 37. Defects fixed
D1–D14 (14).

## 38. Defects remaining
R1–R6 (6, all LOW). There is also no endpoint for the `Approved → Completed` change transition; the enum and transition table allow it, but nothing calls it. That is an observation, not counted as a defect.

## 39. Every modified file with exact path
**Server:**
- `server/src/controllers/attendanceController.js`
- `server/src/controllers/attendanceCorrectionController.js`
- `server/src/controllers/catalogController.js`
- `server/src/controllers/reportController.js`
- `server/src/controllers/deanOversightController.js`
- `server/src/controllers/academicsAdminController.js`
- `server/src/controllers/adminOperationsController.js`
- `server/src/controllers/timetableController.js`
- `server/src/services/timetableConflictService.js`
- `server/src/services/workloadService.js`
- `server/src/services/reportingService.js`
- `server/src/routes/index.js`

**Client:**
- `client/src/components/ActingAppointments.jsx` (new)
- `client/src/components/Layout.jsx`
- `client/src/pages/admin/ActionableTasks.jsx`
- `client/src/pages/admin/Dashboard.jsx`
- `client/src/pages/dean/Reports.jsx`
- `client/src/pages/dean/TimetableOversight.jsx`
- `client/src/pages/faculty/Subjects.jsx`
- `client/src/pages/hod/Marks.jsx`
- `client/src/pages/hod/Reports.jsx`
- `client/src/pages/hod/Timetable.jsx`

**Tests:**
- `server/tests/integration/collegeIsolationStep048.int.mjs` (new)
- `server/tests/integration/timetableEndToEndStep048.int.mjs` (new)

**Documents:**
- `Step048_Progress_Checkpoint.md` (new)
- `Step048_Final_Regression_Report.md` (new)

## 40. What changed in each file
- **attendanceController.js:** 3 calls `sameCollege(req.collegeId ?? ..., x)` changed to `sameCollege(req, x)`. These cover session actions and record update/delete.
- **attendanceCorrectionController.js:**
  - 6 identical `sameCollege` fixes.
  - Notification links changed to `/faculty/attendance` and `/hod/attendance`.
- **catalogController.js:**
  - New `collegeCatalogIds()` resolves college → courses → semesters.
  - New `scopeSemesters` / `scopeSubjects` middleware: sets `req.scopeFilter` for list/update/delete, and returns 403 when create/update targets another college's course or semester.
  - `listSubjects` is college-scoped and keeps the HOD department filter.
  - Legacy MAIN rows without links stay visible to MAIN.
- **reportController.js:** `collegeId` filter on Attendance and Student in the attendance and shortage reports.
- **deanOversightController.js:**
  - `dateKey()` normalisation and a `slotInRange` effective-period check.
  - Faculty filter for slots (directly or via an approved allocation), allocations and changes.
  - Subject and semester filters for changes.
  - `changeMatchQuery` maps detail filters onto `original.*`, `substituteFacultyId` and `requestedBy`.
  - Conflicts computed with `annotateConflictCounts` over non-rejected slots.
  - Filter lists scoped through school departments.
- **academicsAdminController.js:**
  - The legacy change list returns only effective changes unless `status` is given.
  - Undo returns 409 `INVALID_TRANSITION` for requests still in review.
- **adminOperationsController.js:**
  - New `actingPending` actionable group (Pending Approval / Approved, not expired).
  - New `myActingAssignments` handler (`canRespond`).
- **timetableController.js:** uses the shared `annotateConflictCounts`. Behaviour is unchanged.
- **timetableConflictService.js:** new exported `annotateConflictCounts(rows, college)`, moved from `timetableController`.
- **workloadService.js:** `computeWorkload` accepts `subjectIds` and filters occurrences and ad-hoc sessions by them.
- **reportingService.js:** passes `filters.subjectId` to `computeWorkload`.
- **routes/index.js:**
  - scope middleware on semester/subject routes
  - `GET /api/acting-assignments/mine` for faculty, hod, dean and examCell
- **ActingAppointments.jsx:** Accept/Decline card for approved appointments; refreshes authority afterwards.
- **Layout.jsx:** shows the ActingAppointments card for staff roles.
- **ActionableTasks.jsx:**
  - "Acting roles awaiting approval" tab with Approve and Revoke.
  - School field when the role is dean.
  - The create form is available on both acting tabs.
- **admin Dashboard.jsx:** new action card for acting roles awaiting approval.
- **dean/Reports.jsx, hod/Reports.jsx, hod/Marks.jsx:** export links replaced by `downloadFile` buttons that show errors.
- **dean/TimetableOversight.jsx:** the drill-down passes the semester, faculty and subject filters.
- **faculty/Subjects.jsx:** today's class matches its allocation by subject, section and lab group.
- **hod/Timetable.jsx:** Undo and Change-a-date appear only for permanent HODs with publish permission.

## 41. Why each change was required
Each change fixes the defect listed against its file in §32 and §40:

| Files | Defects |
|---|---|
| attendanceController, attendanceCorrectionController (sameCollege) | D1, D2 |
| catalogController, routes | D3 |
| reportController | D4 |
| deanOversightController | D5, D9, D10, D11 |
| adminOperationsController, routes, ActingAppointments, Layout, ActionableTasks, Dashboard | D6 |
| Reports and Marks pages | D7 |
| academicsAdminController, hod/Timetable | D8 |
| faculty/Subjects | D12 |
| correction links | D13 |
| workloadService, reportingService | D14 |
| timetableConflictService, timetableController | one shared helper, so dean and HOD conflict figures cannot diverge (D9) |

## 42. New regression tests
**`collegeIsolationStep048.int.mjs`** (23 tests, 4 suites):
- D1: COL-B admin cannot submit/lock/reopen/cancel MAIN sessions or edit/delete MAIN records, with snapshot equality. Positive: COL-B can lock and edit its own.
- D2: no cross-college correction decision; no MAIN rows in the COL-B list. Positive: COL-B faculty verifies its own.
- D3: 5 roles see only own-college subjects and semesters; no cross-college PUT/DELETE/POST. Positive: own CRUD works.
- D4: report scoping for admin, dean and HOD. Positive: MAIN admin still sees MAIN rows.
- **On HEAD code:** 19 of 23 fail.

**`timetableEndToEndStep048.int.mjs`** (16 tests, 6 suites): E1.1–E1.6 workload example plus CSV/XLSX/PDF parsing, E2.1 subject filter, E3.1–E3.4 dean oversight, E4.1–E4.2 legacy change panel, E5.1–E5.2 acting lifecycle, E6.1 notification link.
- **On HEAD code:** 12 of 16 fail.

**Also run:** the scratch isolation probe (not committed). It found D1–D4.

## 43. Consolidated acceptance coverage matrix
| Requirement | Automated evidence | Browser |
|---|---|---|
| Draft → review → publish, visibility | timetableWorkflow | not executed |
| Allocation create/review/revoke/duplicates | teachingAllocationStep042, allocationDuplicates | not executed |
| Conflict types and boundary rule | timetableConflicts, E3.1 | not executed |
| Cancel / reschedule / substitute / room / makeup | timetableChangesStep044, E1 | not executed |
| Acting HOD / Dean authority | actingTimetableAuthorityStep045, E5 | not executed |
| Dean oversight read-only | actingTimetableAuthorityStep045, E3 | not executed |
| Attendance lifecycle and corrections | attendanceStep047, academicStep047, collegeIsolationStep048 | not executed |
| Workload calculation (spec example) | E1.1–E1.3, E2.1, academicStep047 TC81–95 | not executed |
| PDF content | E1.6, TC119/122/125 | not executed |
| CSV/XLSX content | E1.4, E1.5, TC117–130 | n/a |
| Audit | timetableWorkflow, teachingAllocationStep042, attendanceStep047 | n/a |
| Real-time | realtimeSync, crossPortalRealtimeStep046 | not executed |
| College isolation | collegeIsolationStep048, collegeIsolationResults, probe (0 leaks / 0 writes) | n/a |
| Concurrency | timetableConflicts concurrent publish, unique indexes | n/a |

## 44. Final unit testing results
`npm test`: 16 / 16 pass.

## 45. First complete integration run
641 tests, 99 suites: 639 pass, **2 fail** (`realtimeSync` TEST03 timeout, then TEST59 counter 18 vs 16), 0 skipped, 127.3 s. The failure is load-related (§26, R6).

## 46. Second complete integration run
641 tests, 99 suites: **641 pass**, 0 fail/skip/cancel, 110.8 s.

**Third run** (extra, to check stability): 641 / 641 pass, 124.5 s.

## 47. Frontend production build results
`npm --prefix client run build` succeeded (built in 5.1 s), with the existing chunk-size warning only.

## 48. Lint and type check results
Not available. No lint or type-check scripts or configuration exist in the root, client or server `package.json`, so nothing was run.

## 49. Git diff validation
- `git diff --check`: clean.
- Line-ending warnings (LF→CRLF) are git autocrlf normalisation only. Per-file numstat shows only the intended lines changed.
- 21 tracked files modified; 5 untracked new files, plus the pre-existing untracked `Settings_Per_College_Proposal.md`.
- No git add, commit, push or reset was run.

## 50. Database configuration requirements
- Tests use `TEST_MONGO_URI` (default `mongodb://127.0.0.1:27017`).
- Each test file creates and then drops its own database: `dms_coliso048_*` and `dms_tte2e048_*`.
- No development or production database was used or modified.
- No migration is needed. Legacy MAIN catalog rows without course/semester links stay visible to MAIN.

## 51. Remaining manual testing requirements
Browser checks, on desktop and mobile widths:
1. **Admin, acting HOD:** create → "Acting roles awaiting approval" → Approve. Then as the faculty appointee: Accept card → role switcher → HOD pages.
2. **Admin, acting Dean:** create with the School field.
3. **HOD Reports and Marks, Dean Reports:** every Export button downloads a CSV, and an error shows if export is not permitted.
4. **HOD Timetable:** the "Upcoming class changes" panel shows only approved changes. Undo is hidden for an Acting HOD.
5. **Dean Timetable Oversight:** conflict card and column, date and faculty filters, drill-down with filters.
6. **Faculty My Subjects:** "Open register" for a subject taught to two sections opens the right section.
7. **Notification bell:** a correction notification opens the Attendance page.
8. **Real-time:** publish or approve a change while the student and faculty pages are open.
9. **Workload page:** the cards change with the subject filter.
10. **Responsive layout** of the pages above.

## 52. Known limitations
- No browser automation, so browser, responsive and visual checks were not executed.
- R1–R6 are open (LOW).
- No new concurrency tests were added; existing coverage only.
- Legacy `/api/reports/*` for a dean are college-scoped, not school-scoped. Step047 reports are school-scoped.
- Settings per college: Phase B is not approved and not implemented.
- There is no endpoint for the `Completed` change status.

## 53. Final Step 04 acceptance decision
| Module | Implemented | Automated Tests | Browser Tests | Status |
|---|---|---|---|---|
| Timetable Approval | Yes | Pass | Not executed | Verification pending (browser) |
| Teaching Allocation | Yes | Pass | Not executed | Verification pending (browser) |
| Conflict Detection | Yes | Pass (D9 fixed) | Not executed | Verification pending (browser) |
| Class Cancellation | Yes | Pass (D8 fixed) | Not executed | Verification pending (browser) |
| Rescheduling | Yes | Pass | Not executed | Verification pending (browser) |
| Faculty Substitution | Yes | Pass | Not executed | Verification pending (browser) |
| Room Changes | Yes | Pass | Not executed | Verification pending (browser) |
| Makeup Classes | Yes | Pass | Not executed | Verification pending (browser) |
| Acting HOD | Yes (UI completed, D6) | Pass | Not executed | Verification pending (browser) |
| Acting Dean | Yes (UI completed, D6) | Pass | Not executed | Verification pending (browser) |
| Dean Oversight | Yes (D5, D9–D11 fixed) | Pass | Not executed | Verification pending (browser) |
| Real-Time Synchronization | Yes | Pass (1 load flake, R6) | Not executed | Verification pending |
| Attendance | Yes (D1, D2 fixed) | Pass | Not executed | Verification pending (browser) |
| Workload | Yes (D14 fixed) | Pass (spec example exact) | Not executed | Verification pending (browser) |
| PDF Reports | Yes | Pass (content parsed) | Not executed | Verification pending (visual) |
| Spreadsheet Exports | Yes (D7 fixed) | Pass (content parsed) | Not executed | Verification pending (download in browser) |
| Audit History | Yes | Pass | Not executed | Verification pending (browser) |
| Notifications | Yes (D13 fixed) | Pass | Not executed | Verification pending (browser) |
| College Isolation | Yes (D1–D5 fixed) | Pass; probe 0 leaks / 0 writes | n/a | Verified (API) |
| Cross-Role Connectivity | Yes | Pass | Not executed | Verification pending (browser); R1–R4 open |

**Defect counts:**
| Category | Count |
|---|---|
| Total confirmed | 20 |
| Critical | 5 |
| High | 3 |
| Medium | 5 |
| Low | 7 |
| Fixed | 14 |
| Remaining | 6 (all LOW) |

**Overall status: C. FIXES REQUIRED.** Confirmed defects remain unresolved, though only LOW ones (R1–R6), and browser verification has not been executed. Once R1–R4 are fixed or accepted and the manual checks in §51 pass, the status can move to A.

Phase 1 Step 05 has **not** been started.

## 54. Suggested commit message only
```
Step 04.8: fix college isolation and timetable cross-role defects, add regression tests

- Fix sameCollege() misuse in attendance sessions/records and corrections
  (cross-college writes; non-MAIN colleges blocked from own registers)
- Scope /api/subjects, /api/semesters and catalog writes by college
- Scope legacy attendance/shortage reports by college
- Dean oversight: computed conflict counts, real date comparison, faculty
  filter, school-scoped filter lists, filtered drill-down
- Legacy HOD change panel lists and undoes only effective changes
- Acting HOD/Dean lifecycle reachable in UI (approve list, appointee
  accept/decline, acting dean school field)
- Authenticated HOD/Dean CSV exports; correct correction notification links
- Faculty register link matches section/lab group; workload subject filter
- Add collegeIsolationStep048 and timetableEndToEndStep048 integration tests

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

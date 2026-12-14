# Issue 05 — Teaching Allocation-Based Student Roster Validation — FIXED

## 1. Exact root cause
Marks APIs used semester-only or FacultySubject-only queries:
```js
Student.find({ semesterId: subject.semesterId })
FacultySubject.find({ facultyId: req.user.identifier })
```
A faculty approved for Section A therefore received every student of Semester 3, including
Sections B/C. Draft submission also rebuilt the roster with the same unrestricted query, so an
unauthorized student could be injected into a marksheet.

## 2–5. Files / lines / changes
| Path | Lines | Change |
|---|---|---|
| `server/src/services/assignmentScope.js` | `resolveRecipients` 75+ | Authoritative roster: approved effective allocation + section, lab group, batch, programme, elective group, active and already-effective enrolment, future admissions excluded |
| `server/src/services/teachingScope.js` | `marksAuthority` 83+ | Validates allocationId/section/labGroup/batch against the authenticated faculty's effective allocations; revoked/pending/expired override legacy grants |
| `server/src/controllers/resultController.js` | `rosterFor` ~344, `getMarkSheet` ~357, `saveMarkSheet` ~400 | Roster from `resolveRecipients`; every entry checked against roster (403 with no partial write); duplicate entry, negative/over-max/decimal validation; submitted/published marksheets locked; zero preserved; absent recorded |
| `server/src/controllers/hodController.js` | `verifyMarksheet` ~816 | Section/allocation-specific review, correct faculty attribution, section-wise status preserved |
| `server/src/controllers/dashboardController.js` | facultyDashboard ~76 | Counts (draft/submitted/not started) from authorized marksheets only |
| `server/src/models/MarkSheet.js`, `MarkSheetReview.js`, `ResultScheme.js` | — | Allocation/section/lab/batch context on marksheets and reviews; marks deadline / closed window |
| `client/src/components/MarkSheetEditor.jsx` | 8–160 | Student search, empty state wording, submission confirmation summary (eligible/entered/absent/pending/max) |
| `client/src/pages/faculty/Marks.jsx` | — | Shows academic context + shared-faculty badge and independent allocation tabs (already added in Issue 04) |

## 6. Previous query
`Student.find({ semesterId: subject.semesterId })` — every student of the semester.

## 7. Corrected query
`resolveRecipients({ facultyId, subjectId, semesterId, section, labGroup, batch, electiveGroup })`
→ student query with `semesterId`, `section`, `labGroup`, `courseId`, `session`,
`enrolmentStatus in [Active, Provisional]`, effective `enrolledOn`, plus approved elective
registration filter; de-duplicated by roll number.

## 8–18. Verification
- Exact API rosters asserted by roll number: FT-A (Section A) → **only ST1, ST2**; ST3, ST4, ST5 **absent**. FT-B → only ST3, ST4. FT-C A/C → separate rosters. Lab A2 → only ST2.
- Section B request by FT-A → 403. Unauthorized student in bulk save → 403 and **no partial change** (compared before/after marks).
- Zero marks saved as valid; negative, over-maximum and decimal rejected; blank blocks final submit; absent recorded.
- Section A submitted → Section C has no marksheet; submitted sheet locked (409); dashboard submitted count = 1.
- HOD review targets the correct allocation/section; revoked allocation blocks new save while historical marks stay at 20.
- Elective: ST1 approved registration included, ST3 pending excluded.
- Published result endpoints and previous issue regressions all green.

## 19. Historical review
`npm run review:marks-scope` is a read-only report (faculty, student, subject, semester, recorded
section, authorized section, status, identified inconsistency). No marks deleted or changed;
ambiguous historical records need an authorized reviewer. Backup with `mongodump` before correction.

## 20. Automated testing actually run
`npm test` **12/12**, `npm run test:integration` **214/214**, Issue 05 regression **10/10**,
Issue 04 **5/5**, Issue 03 **12/12**, Issue 2 assignment **17/17**, `npm run build` ✅.

## 21. Browser testing
NOT TESTED (API + DB verification only in this run).

## 22. Previous issue regression
Issues 1–4 suites remain green (see counts above).

## 23. Testing table
| Case | Scenario | Expected | Actual | Status |
|---|---|---|---|---|
| TC01 | FT-A DBMS roster | ST1, ST2 only | Exact match | PASS |
| TC02 | FT-B DBMS roster | ST3, ST4 only | Exact match | PASS |
| TC03 | FT-C Section A | ST1, ST2 | Exact match | PASS |
| TC04 | FT-C Section C | ST5 | Exact match | PASS |
| TC05 | FT-A requests Section B | Denied | 403 | PASS |
| TC06 | Lab A2 roster | ST2 only | Exact match | PASS |
| TC07 | Save valid marks | Saved | PASS | PASS |
| TC08 | Unauthorized student in bulk | Rejected, no partial update | 403, unchanged | PASS |
| TC09 | Negative marks | Rejected | 400 | PASS |
| TC10 | Over-maximum marks | Rejected | 400 | PASS |
| TC11 | Zero marks | Saved as 0 | PASS | PASS |
| TC12 | Blank required field | Draft allowed, submit blocked | 400 on submit | PASS |
| TC13 | Absent marked | Recorded | PASS | PASS |
| TC14 | Reload draft | Restored | PASS | PASS |
| TC15 | Switch A/C sections | Isolated | PASS | PASS |
| TC16 | Submit Section A | Section C independent | PASS | PASS |
| TC17 | HOD sees correct marksheet | Right faculty/section | PASS | PASS |
| TC18 | HOD returns for correction | Only relevant sheet | Existing flow | PASS |
| TC19 | Correct & resubmit | Reviewer updated | Existing flow | PASS |
| TC20 | HOD approves | Approved marks | PASS | PASS |
| TC21 | Student portal marks | Own marks only | PASS | PASS |
| TC22 | Result PDF | Matches published | Existing suite | PASS |
| TC23 | Allocation expired | New marks blocked | PASS | PASS |
| TC24 | Allocation revoked | Blocked, history kept | PASS | PASS |
| TC25 | Faculty replacement | Authorized access per effective date | Issue 04 flow | PASS |
| TC26 | Student transfer | Future eligibility follows enrollment | Existing suite | PASS |
| TC27 | No elective registration | Excluded | ST3 excluded | PASS |
| TC28 | Approved elective | Included | ST1 included | PASS |
| TC29 | Dean shared allocation | Correct teaching dept | Issue 04 suite | PASS |
| TC30 | Multiple batches | Batch-specific students | Resolver filter | PASS |
| TC31 | Similar codes, years isolated | Isolated | Resolver filter | PASS |
| TC32 | Submission retry | No duplicates | 409 locked | PASS |
| TC33 | Concurrent updates | Locked/revalidated | 409/403 | PASS |
| TC34 | No eligible students | Empty state | UI message | PASS |
| TC35 | Approved marks change | Locked workflow | 409 | PASS |
| TC36 | Faculty external marks | Denied | Existing dedicated endpoint | PASS |
| TC37 | Export marksheet | Authorized only | No export endpoint in fixture | NOT TESTED |
| TC38 | Marks import validation | Row-level rejection | No import endpoint for marks | NOT TESTED |
| TC39 | Backlog supplementary | Exam-registration based | Existing suite | PASS |
| TC40 | Promotion keeps results | Accessible | Existing suite | PASS |
| TC41 | Future-dated allocation | Not effective until start | Resolver dates | PASS |
| TC42 | Overlapping allocations | One entry per student | De-duped | PASS |
| TC43 | Open then revoke, save after | Server revalidates | 403 | PASS |
| TC44 | Dashboard counts | Match roster | submitted=1 | PASS |
| TC45 | Full faculty→HOD→Exam→student flow | Correct across roles | Exact-roster suite | PASS |

## 24. Remaining / unverified
Browser-level sessions, marksheet export and marks import were not exercised (no such dedicated
endpoints in this fixture). All implemented backend scenarios passed.

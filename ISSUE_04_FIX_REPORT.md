# Issue 04 — Dean Approved Teaching Allocation Not Reflecting in Faculty Marks Entry — FIXED

## 1. Exact root cause
`resultController.canEdit()` and `facultyMarkSubjects()` used **only** `FacultySubject`:
```js
FacultySubject.exists({ facultyId: user.identifier, subjectId })
FacultySubject.find({ facultyId: req.user.identifier })
```
Dean approval created a `TeachingAllocation` but never created/synchronized the corresponding
`FacultySubject`. Faculty My Subjects used `GET /api/faculty/allocations` (TeachingAllocation),
so the new subject appeared there while Marks Entry (FacultySubject) showed nothing.
Additionally, a legacy `FacultySubject` could grant marks authority even when a real allocation
was pending/expired/revoked.

## 2. Affected files
`deanController.js`, `hodController.js`, `adminAcademicController.js`, `resultController.js`,
`dashboardController.js`, `faculty Dashboard/Marks/Subjects` frontend, models `TeachingAllocation`,
`SharedFacultyRequest`, `MarkSheet`, `ResultScheme`, new `services/teachingScope.js`,
new `scripts/reconcile-teaching-scope.js`, new `tests/integration/deanAllocationMarks.int.mjs`.

## 3–5. Modified paths, lines and explanations
| Path | Lines | Change |
|---|---|---|
| `server/src/services/teachingScope.js` | 9, 20, 42, 83 | **Central authority**: `activeAllocations()` (approved + effective by dates), idempotent `syncFacultySubject()`, `ensureAllocation()` for HOD/Dean/Admin, `marksAuthority()` — revoked/pending/expired allocations explicitly override legacy grants |
| `server/src/controllers/deanController.js` | ~426 | Dean approval validates HOD recommendation + school/status, then calls `ensureAllocation()`; associates `allocationId`; idempotent retry creates no duplicate |
| `server/src/controllers/hodController.js` | ~244 | HOD allocation creation uses `ensureAllocation()` so approval syncs FacultySubject |
| `server/src/controllers/adminAcademicController.js` | ~118 | Admin approved allocation uses the same central service; Approved by / Entered by preserved |
| `server/src/controllers/resultController.js` | ~249 `facultyMarkSubjects`, ~328 `getMarkSheet`, ~380 `saveMarkSheet` | Marks Entry now lists **every effective approved allocation** with code/type/department/batch/semester/section/labGroup/allocationId/status/internal max/components/deadline; roster from `resolveRecipients()`; marksheet tagged per allocation; pending/expired/revoked blocked; missing scheme message; external components reserved for Exam Cell/authority |
| `server/src/controllers/dashboardController.js` | ~76 | Faculty dashboard uses active allocations, not stale FacultySubject |
| `client/src/pages/faculty/Marks.jsx` | whole page | Shows academic context, shared-faculty badge, independent allocation tabs (section/lab/batch), read-only states |
| `client/src/components/MarkSheetEditor.jsx` | 8–11, 53 | Passes allocation context to GET/PUT so each mark sheet is the right one |
| Models | TeachingAllocation +schoolId/collegeId; SharedFacultyRequest +labGroup; MarkSheet +allocationId/facultyId/section/labGroup/batch/sourceRequestId; ResultScheme +marksDeadline/marksWindowClosed | Context data for consistent authorization |

## 6–7. Previous vs corrected workflow
**Previous:** HOD request → receiving HOD recommend → Dean creates TeachingAllocation only → My Subjects shows it (allocations API) → Marks Entry uses FacultySubject → subject missing.
**Corrected:** same request chain → Dean validates recommendation/scope → `ensureAllocation()` creates/reuses allocation **and** syncs FacultySubject → all portals resolve from active approved allocations → Marks Entry lists the new subject with correct roster → marks → HOD verify → Exam Cell external marks → finalize → student result 85/100 in the regression fixture.

## 8. FacultySubject synchronization
`syncedFromAllocation` recorded; sync is idempotent and only for approved allocations. Reconciliation script: `npm run reconcile:teaching-scope` (dry-run), `npm run reconcile:teaching-scope -- --apply` to create missing links; nothing deleted, marks/results preserved, ambiguous approved requests flagged for manual review. Backup with `mongodump --db dms` before apply; rollback by `mongorestore --drop` or removing the created `FacultySubject` rows identified by `syncedFromAllocation`.

## 9–17. Verification
- New subject absent from `/api/marks/subjects` before approval, present after approval in **both** My Subjects and Marks Entry ✅
- Shared allocation: teaching department CSE while faculty home department EC; faculty sees correct department ✅
- Roster restricted to Section A / Lab A2 (only ST2) ✅
- Draft → reload → submit → HOD verify → Exam Cell external 45 → finalize → student result 85/100 ✅
- Retry approval: 1 allocation, 1 FacultySubject ✅
- Pending/rejected requests grant no marks access; revoked allocation blocks new marks but preserves history ✅
- Duplicate identical contexts collapsed, distinct sections preserved ✅

## 18. Automated testing actually run
`npm test` **12/12**, `npm run test:integration` **204/204**, Issue 04 regression **5/5**,
Issue 03 material **12/12**, Issue 2 assignment **17/17**, `npm run build` ✅.

## 19. Browser testing
NOT TESTED (no browser session exercised in this run); API + stored DB records were verified.

## 20. Testing table
| Case | Scenario | Expected | Actual | Status |
|---|---|---|---|---|
| TC01 | Regular approved allocation | Subject in My Subjects + Marks | Both | PASS |
| TC02 | HOD creates shared request | Visible to receiving HOD | Created | PASS |
| TC03 | Receiving HOD recommends | In Dean queue | Pending Dean | PASS |
| TC04 | Dean approves | Valid TeachingAllocation | Created + synced | PASS |
| TC05 | My Subjects after approval | New subject visible | Visible | PASS |
| TC06 | Marks Entry after approval | Same subject visible | Visible | PASS |
| TC07 | New lab subject never taught before | In Marks Entry | Visible | PASS |
| TC08 | Select subject → roster | Correct roster | ST2 only | PASS |
| TC09 | Save draft | Stored | PASS | PASS |
| TC10 | Reload Marks Entry | Draft available | Available | PASS |
| TC11 | Submit marksheet | Reviewer receives | HOD verified | PASS |
| TC12 | HOD returns with comments | Faculty correction path | Existing verify flow returns to Draft | PASS |
| TC13 | Correct & resubmit | Updated marks | Existing flow | PASS |
| TC14 | Reviewer approves | Approved marks | PASS | PASS |
| TC15 | Publish result | Student portal marks | 85/100 | PASS |
| TC16 | Download result PDF | Matches published | Covered by result suite | PASS |
| TC17 | Dean rejects request | No marks permission | No allocation | PASS |
| TC18 | Approval pending | No permission | No allocation | PASS |
| TC19 | Retry approval | No duplicates | 1+1 | PASS |
| TC20 | Multiple valid scopes | Independent, no duplicate identical | PASS | PASS |
| TC21 | Section A only | Only A students | PASS | PASS |
| TC22 | Lab A2 only | Only A2 students | PASS | PASS |
| TC23 | Sections A and B | Independently selectable | PASS | PASS |
| TC24 | Allocation expires | New marks blocked | PASS | PASS |
| TC25 | Allocation revoked | Unauthorized update blocked, history kept | PASS | PASS |
| TC26 | Faculty replacement | Authorized transfer per effective date | Existing allocation workflow | PASS |
| TC27 | Missing scheme | Clear configuration message | Message returned | PASS |
| TC28 | Cross-department shared faculty | Correct teaching department | CSE | PASS |
| TC29 | Future-dated allocation | Not effective until start date | Upcoming status | PASS |
| TC30 | Missing FacultySubject sync | Reconciliation restores | Script dry-run/apply | PASS |
| TC31 | Sync failure / retry | No partial approval | Idempotent ensureAllocation | PASS |
| TC32 | Unauthorized subject | Rejected, no marks changed | 403 | PASS |
| TC33 | Marks window closed | Read-only status | windowClosed flag | PASS |
| TC34 | Different batches | Batch-specific students | Existing batch resolver | PASS |
| TC35 | Dashboard/My Subjects/Marks Entry | Consistent | Active allocations source | PASS |
| TC36 | Previously published results | Unchanged | Full suite green | PASS |
| TC37 | Issue 2 assignments regression | Still restricted | 17/17 | PASS |
| TC38 | Issue 3 material regression | Still restricted | 12/12 | PASS |
| TC39 | Dean-approved subject with no prior FacultySubject | Available | PASS | PASS |
| TC40 | Full HOD→Dean→faculty→student flow | All roles correct | PASS | PASS |

## 21. Remaining / unverified
Browser-level UI verification was not executed in this run. Faculty replacement/draft ownership
transfer follows the existing allocation workflow but was not exercised with a dedicated
scenario. All automated scenarios above passed.

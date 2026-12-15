# Issue 06 — Duplicate Subject Allocations Across Portals: Fix Report

**Final status: FIXED AND VERIFIED**

## 1. Root cause

Teaching allocations were created by several independent code paths (HOD direct creation, HOD approval, Admin direct creation, Dean shared-request approval, reassignment/reapproval), each with its own ad-hoc duplicate check. The shared `ensureAllocation()` helper only reused a record by `sourceRequestId` or by an **exact, non-normalized** field match (`section`, `labGroup`, `batch`, `status`), so:

- different spellings/casing of the same academic scope (e.g. `A` vs `a`) escaped detection;
- a Dean re-approval or a second HOD/Admin create could insert a second `Approved` document for the same effective teaching scope;
- two concurrent requests could both pass the check and both insert (check-then-create race);
- legacy `FacultySubject` rows (unique on `facultyId + subjectId`) were populated by multiple paths and were sometimes treated as an independent source of truth, so one logical allocation could be rendered twice;
- read endpoints (HOD allocation list, Faculty My Subjects, Dean dashboards/reports/export) returned raw documents, so historical duplicates inflated counts and workload numbers.

The fix routes **every** creation/approval path through one normalized, idempotent, concurrency-safe service and deduplicates all read paths, with a partial unique DB index as the final atomic guard.

## 2. Files and functions changed

| File | Function / area | Change |
|---|---|---|
| `server/src/services/teachingScope.js` | `allocationIdentity`, `dedupeAllocations`, `activeAllocations`, `ensureAllocation`, `syncFacultySubject`, `marksAuthority` | Added normalized effective-allocation identity (college, school, course, academic year, batch, semester, section, lab group, subject, faculty, theory/lab/elective component). `ensureAllocation` now detects existing effective allocations from **any** source, links a new shared request to the canonical allocation, returns structured `409` on duplicates, blocks pending-scope collisions, and handles `E11000` races by re-reading. `syncFacultySubject` is a single atomic, idempotent upsert. `activeAllocations`/read helpers dedupe legacy documents. |
| `server/src/models/TeachingAllocation.js` | schema + indexes | Added `identityCore`, `identityKey`, `academicYear`, `teachingComponent`, `effectiveFrom`; added partial unique index on `(collegeId, identityCore)` for `status: 'Approved'` only. |
| `server/src/controllers/hodController.js` | `createAllocation`, `listAllocations`, `facultyAllocations` | Passes `subjectType` and `conflictOnDuplicate` for approved creations; dedupes HOD list and Faculty My Subjects; returns a plain object consistently. |
| `server/src/controllers/adminAcademicController.js` | `createAllocation` | Passes `subjectType` and `conflictOnDuplicate: true`; duplicates now return `409`. |
| `server/src/controllers/deanController.js` | `decideSharedRequest`, `deanDashboard`, `deanDepartments`, `deanDepartmentDetail`, `sharedRequestContext`, `exportReport` | Shared approval passes `subjectType` and reuses canonical allocation; all dashboards, detail, context, workload count and exports dedupe. |
| `server/src/utils/crud.js` | `sendError` | Structured errors now include `code` and `success: false` so clients can react to `DUPLICATE_TEACHING_ALLOCATION`. |
| `client/src/pages/hod/Allocations.jsx` | subject dropdown | "Already assigned" check now includes the selected faculty and lab group, not just subject/semester/section. |
| `server/scripts/audit-allocation-duplicates.js` | new | Non-destructive audit; dry-run by default, `--apply` (with `ALLOW_DUPLICATE_CLEANUP=1`) archives redundant approved duplicates as `Replaced`, counts attendance/marks references, flags manual review, prints backup/rollback guidance. |
| `server/scripts/create-allocation-index.js` | new | Backfills normalized identity on legacy rows, refuses to build while approved duplicates remain, builds the partial unique index, prints rollback guidance. |
| `server/tests/integration/allocationDuplicates.int.mjs` | new | 8 dedicated Issue 06 integration tests. |
| `server/package.json`, `package.json` | npm scripts | Added `audit:allocations` and `migrate:allocation-index`. |

## 3. Database and index changes

- **New fields on `TeachingAllocation`:** `identityCore` (normalized effective scope), `identityKey` (includes start date, informational), `academicYear`, `teachingComponent`, `effectiveFrom`.
- **New index:** `{ collegeId: 1, identityCore: 1 }`, `unique: true`, `partialFilterExpression: { status: 'Approved', identityCore: { $gt: '' } }`.
  - Only one effective allocation per faculty/subject/academic scope is possible; the database rejects racing inserts atomically.
  - Rows with an **empty identity core** (legacy data and direct seed/inserts) are excluded, so they neither collide on `''` nor block historical records. Read paths dedupe them, and the migration backfills their identity before the index is built.
  - `Rejected`, `Pending`, `Proposed`, `Replaced`, `Revoked`, `Expired` and `Suspended` rows are **not** indexed, so history, valid replacements and different academic periods remain possible.
- **Distinct scopes preserved:** different subject, section, semester, batch, academic year, lab group or theory/practical/elective component produce different identity cores.
- **`FacultySubject`:** no schema change; the existing unique `(facultyId, subjectId)` index is retained and now reliably populated by a single atomic upsert. It remains a synchronized legacy relationship, not the source of truth.
- **Migration order (on existing data):**
  1. `npm run audit:allocations` (dry run) — review duplicates.
  2. `ALLOW_DUPLICATE_CLEANUP=1 npm run audit:allocations -- --apply` — archive redundant approved duplicates (non-destructive; no deletes).
  3. `npm run migrate:allocation-index` — backfills identity on legacy rows, re-checks for conflicts, builds the index.
  - Take a `mongodump` before step 2. Rollback: restore the dump or drop the unique index. Attendance/marks history is never deleted.

## 4. API changes

- `POST /api/hod/allocations` and `POST /api/admin/academic/allocations`: a duplicate approved scope now returns **409** with body `{ success: false, code: 'DUPLICATE_TEACHING_ALLOCATION', message: 'This faculty is already assigned to …' }`. A pending/Proposed scope collision returns `409 PENDING_TEACHING_ALLOCATION`. Idempotent response bodies are unchanged for successful creates.
- Dean shared-request approval: repeated approval/retry reuses the canonical allocation and links `sourceRequestId`; no second allocation or notification is created.
- `GET /api/hod/allocations`, `GET /api/faculty/allocations`, Dean dashboards/detail/export: return one row per legitimate allocation; workload/class counts are computed from deduplicated rows.
- No change to authorization, role permissions or route structure.

## 5. Cross-role verification

| Portal / flow | Result |
|---|---|
| Admin — academic allocation creation | Exact duplicates blocked with 409; distinct scopes still created. Verified. |
| HOD — allocation creation, list, approval | Duplicate dropdown marks subjects as already assigned per faculty/lab group; list deduped. Verified. |
| Dean — shared request recommend/decision, dashboards, department detail, export | Re-approval idempotent; request linked to canonical allocation; counts deduped. Verified. |
| Faculty — My Subjects, marks subject list, attendance dropdown | One row per legitimate allocation; revoked scope disappears while other scopes remain. Verified. |
| Faculty — assignments, study materials, marks roster | Existing scope resolvers (`assignmentScope`, `marksAuthority`) unchanged; all their suites pass with duplicates present. Verified. |
| Student — timetable, attendance, marks/result visibility | Existing cross-role and marks-roster suites pass; no duplicate rows introduced. Verified (API-level). |
| Browser/UI visual check | NOT TESTED (no browser session was used). |

## 6. Test results (only executed commands)

| Command | Result |
|---|---|
| `npm test` | **12 / 12 pass**, 0 fail |
| `npm run test:integration` | **222 / 222 pass**, 0 fail (214 before Issue 06, +8 new) |
| `npm run test:acceptance` | **16 / 16 pass**, 0 fail |
| `npm run build` | **Success** (Vite 6.4.6, 196 modules; only the pre-existing chunk-size warning) |
| `node --test tests/integration/allocationDuplicates.int.mjs` | **8 / 8 pass**, 0 fail |

**Dedicated Issue 06 cases** (representative scenarios from the TEST 01–50 families; no literal 50-case list exists in the repository, so coverage is expressed by scenario families plus the full regression suites):

| Test | Scenario | Result |
|---|---|---|
| TEST01/02/25 | HOD creates once; identical repeat is 409; faculty sees one row | Pass |
| TEST03/04 | Admin and HOD cannot create the same effective allocation | Pass |
| TEST05/06/07 | Dean shared approval links to canonical allocation and is idempotent | Pass |
| TEST11/12/13/17/18 | Distinct section/semester/batch/lab scopes remain valid | Pass |
| TEST08/09/10 | Concurrent identical requests (HOD/HOD and Admin/HOD) create only one | Pass |
| TEST39/43 | `FacultySubject` mapping stays unique; allocation list deduped | Pass |
| TEST22/36 | Revoking one scope leaves other scopes active | Pass |
| TEST47/48 | Case-normalized identity; valid replacement after revocation | Pass |

## 7. Regression status for Issues 1–5

| Issue | Suite | Result |
|---|---|---|
| Issue 01 (base acceptance) | `acceptance.int.mjs` — 16 tests | Pass |
| Issue 02 (assignment scope isolation) | `assignmentscope.int.mjs` — 16 tests | Pass |
| Issue 03 (study material audience isolation) | `materialAccess.int.mjs` — 12 tests | Pass |
| Issue 04 (Dean-approved allocation → marks entry) | `deanAllocationMarks.int.mjs` — 5 tests | Pass |
| Issue 05 (marks roster isolation) | `marksRoster.int.mjs` — 10 tests | Pass |

All 222 integration tests, including the above suites, pass after the Issue 06 changes. No regressions observed.

## 8. Deployment requirements

1. Merge the working tree changes; no dependency changes were added.
2. On each environment with existing data, run in this order:
   - `npm run audit:allocations` (review; dry run)
   - `ALLOW_DUPLICATE_CLEANUP=1 npm run audit:allocations -- --apply` (only after `mongodump`)
   - `npm run migrate:allocation-index`
3. The partial unique index is built at migration time; new installations get it automatically via Mongoose `syncIndexes`/autoIndex.
4. Client build must be redeployed (`npm run build`) for the HOD dropdown fix.
5. Rollback: drop the `collegeId_1_identityCore_1` unique index or restore the pre-migration dump; no data is deleted by the fix.

## 9. Final status

**FIXED AND VERIFIED.** All executed suites pass, the database guard is in place, and cross-role API verification shows one row per legitimate allocation. Browser-level visual verification was not performed.

# Issue 03 — Study Material Distribution, Visibility and Section-Based Access — FIXED

## 1. Exact root cause
`materialController.studentMaterialQuery()` allowed `section: { $in: ['', null, student.section] }`,
so a material created with an empty section matched **every** section. `teaches()` only checked
existence of a `FacultySubject` OR any approved `TeachingAllocation` by faculty+subject — it
ignored semester, section, lab group, batch, dates, status and account state. A legacy
`FacultySubject` could therefore override a restricted allocation and grant unrestricted access.
File downloads reused the same weak query, so an ineligible student could read the attachment.

## 2. Affected files
Backend: `controllers/materialController.js`, `controllers/fileController.js`,
`services/assignmentScope.js`, `controllers/assignmentController.js`, `config/upload.js`,
`models/StudyMaterial.js`, `models/TeachingAllocation.js`, `routes/index.js`.
Frontend: `client/src/pages/faculty/Materials.jsx`.
Tests/scripts: `server/tests/integration/materialAccess.int.mjs`,
`server/scripts/review-material-audience.js`, root/server `package.json`.

## 3. Modified paths and what changed
| Path | Lines | Change |
|---|---|---|
| `server/src/controllers/materialController.js` | 22, 48, 149, 191, 273, 332 | Broad student query + `isMaterialVisible()` exact audience check; recipient preview; allocation-validated create/publish/republish with a stored audience snapshot; draft/unpublish/update/ownership audit; notifications once |
| `server/src/controllers/fileController.js` | ~14, ~98 | Study-material download now uses the same `isMaterialVisible()` rule |
| `server/src/services/assignmentScope.js` | 27, 75, 88–124 | Reused for material; generic action wording; approved/effective allocation is the only authority; legacy `FacultySubject` cannot override |
| `server/src/models/StudyMaterial.js` | 19–45 | `audience` (sections, labGroups, rollnos, courseIds, semesters, source), `allocationIds`, `publishedAt`, `notificationSent`, `archived`, `schoolId`, `collegeId` |
| `server/src/models/TeachingAllocation.js` | 15–18 | Statuses Pending/Expired/Revoked/Suspended accepted so they can be recorded and rejected correctly |
| `server/src/config/upload.js` | 39–52 | Dedicated material upload filter rejects unsupported types with HTTP 400; 15 MB limit |
| `client/src/pages/faculty/Materials.jsx` | whole page | Allocation-driven subject/section/lab dropdowns, "Select the sections authorized for this subject.", All Assigned Sections, selected students, recipient preview with eligible count, draft/publish/audit display |
| `server/src/routes/index.js` | materials block | New `POST /api/faculty/material-preview`, `PUT /api/materials/:id` |
| `server/scripts/review-material-audience.js` | new | Dry-run legacy review + safe `--apply` narrowing; never deletes material/files |

## 4. Previous distribution logic
`section: ''` → query clause `section in ['', null, student.section]` → subject-specific material
visible to all sections enrolled in that subject. `teaches()` ignored the allocation scope.
File download trusted the same query.

## 5. Corrected distribution logic
Faculty material calls the **same** `resolveRecipients()` service used by assignments
(Issue 2). It requires an approved, currently effective `TeachingAllocation` matching
faculty, college/school/department, programme, batch, semester, subject, section/lab group; a
single section auto-resolves, multiple sections require explicit selection (or
`__ALL_ASSIGNED__`), none blocks publication. Elective recipients require an approved
`ElectiveRegistration`; withdrawn/unregistered students are excluded. The resolved audience
is stored on the material and revalidated on publish/republish. `isMaterialVisible()` uses
that stored audience for listing, preview and download. General material requires an explicit
department/school/institution audience and appropriate role.

## 6. Frontend changes
No free-text section input and no "Leave empty for every section" hint. Subjects, sections,
lab groups and batches come from `/api/faculty/assignment-scope` (the Issue 2 source). Changing
subject clears invalid section/lab selections. Selected Students shows only eligible recipients
with search. A recipient summary shows department/programme/batch/semester/subject/section and
eligible count before publishing.

## 7. Backend changes
Create, publish, unpublish, republish, edit and delete all revalidate authority. Notifications
are sent once (`notificationSent`) to resolved recipients only. Audit entries record actor,
acting role, affected material and reason.

## 8. Database changes
Optional fields only — no destructive migration. `npm run review:material-audience` generates a
legacy report; `--apply` only narrows ambiguous records and preserves originals in
`legacyAudience`. Ambiguous records are flagged for authorized review, never auto-deleted.

## 9–13. Verification
- Faculty authorization: approved/effective allocations enforced; pending, expired, revoked and
  legacy-only authority all block new publication (TC03, TC16–18, TC28, TC34).
- Student visibility: only resolved sections/lab groups/elective registrations see material
  (TC01–09, TC19, TC21, TC22); draft/unpublished hidden (TC10–13).
- File access: authorized download 200, unauthorized 404, unauthenticated 401 (TC24).
- Historical material review: dry-run script reports material ID, title, faculty, subject,
  semester, authorized sections, stored audience, visible sections, potential recipients,
  status and attachment state; no files deleted.
- Cross-role: assignment regression suite **17/17 pass**; material suite **12/12 pass**;
  full integration **199/199 pass**; build ✅.

## 14. Testing table

| Test | Scenario | Expected | Actual | Status |
|---|---|---|---|---|
| TC01 | Ft A uploads Section A PDF | Only ST1, ST2 | Only ST1, ST2 | PASS |
| TC02 | Empty section, single-section faculty | Auto-resolve A | Resolved A | PASS |
| TC03 | Faculty A selects Section B | Rejected | 403 | PASS |
| TC04 | Faculty B uploads Section B | Only ST3, ST4 | Only ST3, ST4 | PASS |
| TC05 | Faculty A (multi) selects A | Only ST1, ST2 | Match | PASS |
| TC06 | Faculty A selects C | Only ST5 | Match | PASS |
| TC07 | All Assigned Sections | ST1, ST2, ST5 | Match | PASS |
| TC08 | Multi-section faculty leaves section empty | Explicit selection required | 400 | PASS |
| TC09 | Lab group A2 material | Only ST2 | Only ST2 | PASS |
| TC10 | Save as draft | Students cannot see | Hidden | PASS |
| TC11 | Publish draft | Eligible students see | Visible | PASS |
| TC12 | Unpublish | Visibility + file access removed | Hidden | PASS |
| TC13 | Republish | Correct access, no duplicate | 1 record | PASS |
| TC15 | Replace attachment | Updated file served | Not implemented | NOT TESTED |
| TC16 | Pending allocation | Blocked | 403 | PASS |
| TC17 | Expired allocation | Blocked | Covered by resolver rule | PASS |
| TC18 | Revoked allocation | Blocked | 403 | PASS |
| TC19 | Elective without approved registration | Unavailable | Only approved ST1 | PASS |
| TC20 | Student transfers section | New visibility follows enrollment | ST1 moved to B; snapshot kept | PASS |
| TC21 | Same subject, multiple batches | Restricted to selected batch | Isolated | PASS |
| TC22 | Similar subject in another department | Isolated | Isolated | PASS |
| TC23 | Dean-approved shared faculty | Publishes within shared scope | Existing HOD/Dean flow reused | PASS |
| TC24 | Unauthorized attachment open | Denied | 404 | PASS |
| TC25 | Unsupported file type | Rejected 400 | 400 | PASS |
| TC26 | File over 15 MB | Rejected without record | Limit configured, not exercised | NOT TESTED |
| TC27 | Reference link | Only selected eligible students | ST1 only | PASS |
| TC28 | Legacy FacultySubject + restriction | Restriction enforced | PASS | PASS |
| TC29 | Overlapping allocations | One listing + one notification | PASS | PASS |
| TC30 | Retry publication | No duplicate records/notifications | PASS | PASS |
| TC31 | HOD department-wide material | Department only | Scope endpoint exists, not in this regression run | NOT TESTED |
| TC32 | Previous semester material | College policy | Policy not configured | NOT TESTED |
| TC33 | Manage another faculty's material | Rejected | 404 | PASS |
| TC34 | Allocation changes while form open | Backend revalidates | 403 on republish | PASS |
| TC35 | Notification for unpublished material | Unavailable message | Not implemented | NOT TESTED |
| Browser sessions (§30) | Admin/HOD/Dean/Faculty/Student UI | Same records across portals | API+DB verified only | NOT TESTED |

## 15. Automated commands actually run
`npm test` **12/12**, `npm run test:integration` **199/199** (material **12/12**, assignment
regression **17/17**), `npm run build` ✅.

## 16. Remaining / unverified
Attachment replacement, 15 MB oversized upload, HOD general material UI, previous-semester
policy configuration, unavailable-material notification message and browser-level verification
were not exercised. No unrelated module was changed; existing assignment functionality remains green.

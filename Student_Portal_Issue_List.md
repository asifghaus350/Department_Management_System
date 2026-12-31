# Student Portal: Issue List

**Source:** live API probe (115 student routes, 353 calls) and code audit, 2026-12-28.

**Overall:** the main student features work (26/26 flows passed), and students cannot see each other's data. The problems below remain.

**Status values:** `Open`, `In progress`, `Fixed`, `Needs decision`

---

## Step-by-step order

| Step | IDs | Why this order |
|---|---|---|
| 1 | S1 | Security; the smallest change |
| 2 | S8, S7, S6 | Data visible across colleges or before it should be |
| 3 | S4, S5 | Student can change records without approval |
| 4 | S2, S3 | Menus open admin pages; need student pages |
| 5 | C1–C7 | Needs a model change; decision required first |
| 6 | M1–M6 | Wrong data or weaker exposure |
| 7 | L1–L8 | Small fixes |

---

## Serious (8)

| ID | Problem | Location | Planned fix | Status |
|---|---|---|---|---|
| S1 | Any student can read the college audit log and authority handover history: who did what, old/new values, reasons | `server/src/routes/index.js:363-364`, `academicAuthorityController.js:74-102` | Admin, HOD and Dean only (others 403). HOD/Dean narrowed to their resolved department/school, and refused if the scope is missing. Test: `studentPortalSecurity.int.mjs` | **Fixed** |
| S2 | "Support Requests" menu opens the admin page (Publish notice form, admin queue). No route lets a student create a support request | `client/src/App.jsx:181`, `pages/admin/NoticesSupport.jsx` | New student page `pages/student/SupportRequests.jsx`. A student's own open requests are tracked automatically. Admin queue/sync/assign/forward/decide scoped to college. Test: `studentPortalSecurity.int.mjs` | **Fixed** |
| S3 | "Download Help" menu opens the admin page. Students can submit a complaint but never see its status; session and semester are free text | `client/src/App.jsx:180`, `pages/admin/FeesExamsAuthority.jsx:21,146,161-177` | New student page `pages/student/DocumentHelp.jsx` with dropdowns and a "My complaints" table. Server validates session/semester, blocks duplicates, stores college; Exam Cell is college-scoped; complaints appear in My Requests | **Fixed** |
| S4 | Transport pass: the student types the fee (can be 0), the pass is Active at once, and there is no duplicate check | `client/src/pages/Transport.jsx:22,46`, `transportController.js:37-38` | Fee taken from the bus or settings on the server; pass created as `Pending`; duplicates blocked | **Fixed** |
| S5 | A student can mark a library book returned themselves: fines stop and the copy is freed while they still hold it | `routes/index.js:745`, `studentServicesController.js:64-80` | Student can only request a return; the librarian or admin confirms | **Fixed** |
| S6 | Feedback: students see faculty from every college and can rate anyone, for any subject | `feedbackController.js:21-27, 49-52` | Only faculty who teach the student's subjects, in the student's college, in both the list and the save | **Fixed** |
| S7 | Study material with scope "institution" is visible and downloadable in every college | `materialController.js:38,74`, `fileController.js:105-110` | Add a college condition to that branch | **Fixed** |
| S8 | Exam date sheet: `?sessionId=` shows any session's papers, including drafts. The dashboard shows the schedule before it is published | `catalogController.js:81-86`, `studentDashboardController.js:90` | Students see only their own sessions and published schedules | **Fixed** |

## Other colleges' data visible (7)

These models had **no `collegeId` field**. Each now has `collegeId` (default MAIN). Existing records with no college count as MAIN; the database was not rewritten.

| ID | Data | Location | Status |
|---|---|---|---|
| C1 | Notices: list, by id, dashboard widget | `models/Announcement.js`, `announcementController.js:11-97`, `studentDashboardController.js:150` | **Fixed** |
| C2 | Events, including the dashboard | `models/Event.js`, `eventController.js:4-10`, dashboard line 155 | **Fixed** |
| C3 | Library books | `models/Book.js`, `libraryController.js:7-19` | **Fixed** |
| C4 | Hostel rooms | `models/HostelRoom.js`, `hostelController.js:9-11` | **Fixed** |
| C5 | Buses (a student can also book a pass on another college's bus) | `models/Bus.js`, `transportController.js:9-22` | **Fixed** |
| C6 | Placement drives | `models/PlacementDrive.js`, `studentServicesController.js:143` | **Fixed** |
| C7 | Academic sessions (the response also includes a global student count) | `models/AcademicSession.js`, `academicController.js:14-16` | **Fixed** |

## Medium (6)

| ID | Problem | Location | Planned fix | Status |
|---|---|---|---|---|
| M1 | Every student can see roll numbers of hostel room occupants | `hostelController.js:11`, `routes/index.js:766` | Remove `occupants` from the student response | **Fixed** |
| M2 | Staff-only notifications and events from the student's department show to students; "mark read" on them returns 404 | `notificationController.js:15-23,60-66`, `eventController.js:6-9` | Combine the department condition with the audience (AND) | **Fixed** |
| M3 | Any faculty in any college can read or reply to a student's request thread; staff do not get proper notification of student replies | `requestThreadController.js:47-92` | Reviewer scope check; recipient's role used for the notification | **Fixed** |
| M4 | "My Requests" leaves out transport, hostel, complaints, support, placement, project and offline fee claims. Requests marked `Returned` or `Under Review` show as "Decided" | `studentPortalController.js:333-339`, `client/src/pages/student/Requests.jsx:91` | Add the missing sources and correct the status mapping | **Fixed** |
| M5 | Certificate requests skip the service flag, eligibility (fee dues, passed final semester) and duplicate checks | `certificateController.js:6-21`, `Certificates.jsx:29` | Check these on the server | **Fixed** |
| M6 | Dashboard admit-card widget can pick a draft exam session (suspected) | `studentDashboardController.js:101` | Add `status: 'Published'` | **Fixed** (in S8) |

## Small (8)

| ID | Problem | Location | Status |
|---|---|---|---|
| L1 | Pages ignore notification link parameters: `?receipt=` (Fees), `?subjectId=` (Materials), `?change=` (Timetable) | `Fees.jsx:36`, `Materials.jsx:18`, `Timetable.jsx` | **Fixed** |
| L2 | Assignment submit can return 500 if the master record is missing, even though the submission saved (suspected) | `assignmentController.js:631` | **Fixed** (confirmed) |
| L3 | Reply errors show in a success-style alert. Profile requests without a stored reference get a `PCR-…` id, and replying to them returns 404 | `Requests.jsx:47`, `requestThreadController.js:31` | **Fixed** |
| L4 | Admit-card correction accepts any active session, not only the student's own | `studentExamController.js:375` | **Fixed** |
| L5 | Students cannot withdraw a leave, profile correction or certificate request | `leaveController`, `profileRequestController`, `certificateController` | **Fixed** |
| L6 | Raw database validation message shown on invalid certificate type or hostel complaint input | `certificateController`, `hostelController` | **Fixed** |
| L7 | Withdrawing or resubmitting another student's correction returns 403 instead of 404, which reveals that the record exists | `attendanceCorrectionController.js:477,764` | **Fixed** (by decision; ATT15 updated) |
| L8 | "Progress Reports" nav item has no icon; `Notices.jsx` imports `api` but never uses it | `Layout.jsx:66`, `Notices.jsx:2` | **Fixed** |

### Found while fixing (new)
| # | Problem | Where | Status |
|---|---|---|---|
| N2 | Admin certificate list and review are not limited to the admin's college: `CertificateRequest` has no `collegeId` and the admin query is `{}`. Admin portal, same kind of fix as C1–C7. | `certificateController.js` (`listCertificateRequests`, `reviewCertificateRequest`, `printCertificate`) | **Fixed** |
| N1 | Study material published at upload time never notifies students. `createMaterial` sets `notificationSent = true` before calling `notifyRecipients`, which then returns early. Only draft-then-publish notifies. Affects every college, not a security leak. | `materialController.js` (createMaterial, `if (published)` block) | **Fixed** |

---

## Totals
| Category | Count |
|---|---|
| Serious | 8 |
| Cross-college (needs decision) | 7 |
| Medium | 6 (1 suspected) |
| Small | 8 (1 suspected) |
| **Total** | **29** (+2 new: N1, N2) |
| Fixed so far | **29 of 29 + N1, N2** (all items) |

---

## Fix log
### S1 (fixed)
- **Problem found while fixing:** besides the missing role guard, nothing set `req.authority` on these routes, so the HOD/Dean narrowing never ran. Any HOD or Dean saw the whole college's audit log.
- **Changes:**
  - `server/src/routes/index.js`: `requireRole('admin','hod','dean')` on `/authority/handover` and `/authority/audit`.
  - `server/src/controllers/academicAuthorityController.js`: new `governanceScope()`. Admin sees the college. HOD/Dean authority is resolved and narrowed to their department/school, failing closed if the scope is missing. Used by both handlers.
- **Test:** new `server/tests/integration/studentPortalSecurity.int.mjs`, 6 tests. On the old code 4 of them fail (student, faculty, HOD, dean).
- **Verification:** full integration suite 647/647 pass; `git diff --check` clean.

### S2 (fixed)
- **Found while fixing:**
  - `SupportRequest` tracks existing requests (profile, fee, admit card, marks review). Those rows were created only when an admin pressed "sync", so a student saw nothing until then.
  - The admin queue, sync, assign, forward and decide had **no college filter**. Sync also stamped every college's requests with the admin's college.
  - Titles showed garbled characters (`Â·`).
- **Changes:**
  - `server/src/controllers/supportController.js`: shared `trackSources()`; `mine` tracks the student's own open requests on demand; sync limited to the admin's college students, stamped with the student's college; queue filtered by college; assign/forward/decide refuse other colleges (404) and invalid ids. Garbled characters fixed.
  - `client/src/pages/student/SupportRequests.jsx` (new): reference, office, status, pending duration, final response, history, and links to raise each kind of request.
  - `client/src/App.jsx`: `/student/notices-support` uses the new page.
- **Tests:** 5 in `studentPortalSecurity.int.mjs`.

### S3 (fixed)
- **Found while fixing:** `DocumentComplaint` had **no college field**. The Exam Cell list and decide covered every college.
- **Changes:**
  - `server/src/models/DocumentComplaint.js`: `collegeId` (default MAIN; legacy rows count as MAIN).
  - `server/src/controllers/serviceAuthorityController.js`: semester must be the student's own; session must be a Published session of that semester (required for admit card); open duplicates return 409; college stored. List: student sees own, Exam Cell/Admin see own college, others 403. Decide is college-scoped with an id check. New `documentComplaintOptions`.
  - `server/src/routes/index.js`: `GET /api/student/document-complaints/options`.
  - `server/src/controllers/studentPortalController.js`: document complaints in My Requests (kind `document`).
  - `server/src/controllers/requestThreadController.js`: reply threads work for `document`.
  - `client/src/pages/student/DocumentHelp.jsx` (new); `client/src/App.jsx` route; `client/src/pages/student/Requests.jsx` filter "Download issues".
- **Tests:** 6 in `studentPortalSecurity.int.mjs`.

### Verification after S1–S3
- `studentPortalSecurity.int.mjs`: 17/17. On the old code, 10 of the 11 S2/S3 tests fail.
- Full integration suite 658/658, unit 16/16, client build OK, `git diff --check` clean.

### S4 (fixed)
- **Changes:**
  - `server/src/models/Bus.js`: `fee` (≥ 0), set by the office.
  - `server/src/models/TransportPass.js`: status now `Pending/Active/Expired/Rejected` (default `Pending`), plus `decidedBy`, `decidedAt`, `remark`. A partial unique index allows only one `Pending` request per member, so two requests sent at the same moment cannot both get through.
  - `server/src/controllers/transportController.js`: the fee comes from the bus, and any fee in the request body is ignored. The bus must be Active. The end date must be in the future and after the start date. If the member already has a Pending or still-valid Active pass, the request returns 409 `DUPLICATE_PASS`. The office decides with fixed steps only: Pending→Active/Rejected and Active→Expired. Any other change returns 409 `INVALID_TRANSITION`. A fee below 0 returns 400 and an invalid id returns 404. Stats now count `pending`.
  - `client/src/pages/Transport.jsx`: the fee is shown read-only from the bus, along with the status ("Awaiting approval") and the office remark.
  - `client/src/pages/admin/Transport.jsx`: bus fee field and column, an "Awaiting approval" count, and Approve/Reject/Expire buttons.
- **Tests:** 5 in `studentPortalSecurity.int.mjs`. They cover the fee from the bus, Pending status, duplicate/inactive bus/past date, 4 requests sent at once (exactly 1 created), a student trying to approve (403), the fixed steps, and asking again after a rejection.
- **Old passes:** existing `Active` passes keep working. Existing buses get fee 0 until the office sets one.

### S5 (fixed)
- **Changes:**
  - `server/src/models/BookIssue.js`: `returnRequestedAt`, `returnRequestNote`, `receivedBy`.
  - `server/src/controllers/studentServicesController.js`: "return" by a student now only records a request. The book stays `Issued`, the fine keeps running and the copy is not freed. A second request returns 409 `RETURN_ALREADY_REQUESTED`. The student's list shows "Return requested".
  - `server/src/controllers/libraryController.js`: the library/admin confirm step is atomic. Only one confirm can succeed, so the stock is not counted twice. It records `receivedBy`; an invalid id returns 404 and a book already returned returns 400.
  - `client/src/pages/student/Library.jsx`: a "Request return" button and a "Waiting for library to confirm" note.
  - `client/src/pages/admin/Library.jsx`: a "Return requested" badge and a "Confirm received" button.
- **Existing test changed:** the library test in `services.int.mjs` checked that a student could return a book themselves, which is the S5 bug. It now checks the request-then-confirm flow instead (request leaves the book Issued with stock unchanged; a repeat request returns 409; a student calling the library return gets 403; admin confirm sets Returned with fine > 0 and stock +1; a second confirm returns 400 with stock unchanged). A comment in the test explains the change.

### Verification after S4–S5
- On the old code, all 6 new or changed S4/S5 tests fail; on the new code they pass.
- Full integration suite 663/663, unit 16/16, client build OK, `git diff --check` clean.
- **Cross-college group (fixed later, commit 6191aec):** `Bus`, `TransportPass` and `BookIssue` now have `collegeId`, are stamped on create, and every transport and library query checks the college (test: `studentPortalCollege.int.mjs`). Bus numbers are unique per college since the follow-up below.

### S6 (fixed)
- **Changes:**
  - `server/src/controllers/feedbackController.js`: new `teachersOf(rollno)`. A student's teachers are faculty with an Approved, currently effective `TeachingAllocation` for one of the student's enrolled subjects, in the student's semester, section (or all sections) and college. A legacy `FacultySubject` grant counts only when that faculty has no allocation for the subject, which is the same rule as `scopeFor`.
    - The faculty list for a student shows only these teachers, each with the subjects they teach the student.
    - Saving feedback for anyone else gives 403 `NOT_YOUR_TEACHER`. A subject the teacher does not teach the student gives 400 `SUBJECT_MISMATCH`. "General" (no subject) is still allowed for the student's own teachers.
    - Staff views of the list are unchanged.
  - `server/src/services/assignmentScope.js`: `activeOn` is exported (no change in behaviour).
  - `client/src/pages/student/Feedback.jsx`: the subject dropdown now follows the chosen teacher. It shows a "No teachers assigned to you yet" message and disables submit when the list is empty.
- **Tests:** 3 in `studentPortalSecurity.int.mjs`. They cover pending, other-section, expired, other-programme and other-college allocations, the legacy grant, a wrong subject, and a valid save.

### S7 (fixed)
- **Changes:**
  - `server/src/controllers/materialController.js`:
    - "Institution" material now means the publisher's college. Both the database filter (`studentMaterialQuery`) and the final check (`isMaterialVisible`) require the same college, and file download uses the same two functions.
    - New `generalRecipients()` keeps preview, upload and publish recipients inside the publisher's college. School scope is also narrowed to the school.
    - Before this fix, institution/school material reached students in every college. Publishing a draft as institution reached nobody, because the course list was empty.
- **Tests:** 3. They cover both colleges' lists, `canAccessFile` for each college, and a college-B material reaching only the college-B student.
- **Note:** see new issue N1 (no notification when material is published at upload time). Not changed here.

### S8 (fixed)
- **Changes:**
  - `server/src/controllers/studentExamController.js`: new `studentExamVisibility(student)`. A student sees papers from sessions that are Published, belong to their own semesters and have a published date sheet (`schedulePublished`). Papers with no session (the admin's plain date sheet) stay visible.
  - `server/src/controllers/catalogController.js` `listExams`:
    - Students get only their own semester's visible papers.
    - `?sessionId=` for a session they cannot see returns an empty list, so the response does not reveal whether the session exists.
    - Staff behaviour is unchanged.
  - `server/src/controllers/studentDashboardController.js`:
    - The exams widget uses the same rule.
    - The admit widget picks only a Published session, and counts papers only after the date sheet is published.
- **Tests:** 3. They cover the hidden draft, other-programme and other-college sessions, the unpublished date sheet, the dashboard before and after publishing, and staff still seeing the draft.

### Verification after S6–S8
- On the old code, 8 of the 9 new tests fail. The 9th checks that staff can still read every session, so it should pass on both versions.
- Full integration suite 672/672, unit 16/16, client build OK, `git diff --check` clean.

### C1–C7 (fixed)
- **Decision used:** the rule the project already uses. Records with no `collegeId` belong to MAIN (`collegeIdQuery` matches `''`, `null` and missing). The college of a new record always comes from the login, never from the request body. No data migration was run.
- **Models (`collegeId`, default MAIN, indexed):** Announcement, Event, Book, HostelRoom, Bus, PlacementDrive, AcademicSession. The child records get the same field so the office can only act on its own college: BookIssue, TransportPass, HostelAllocation, HostelComplaint, PlacementApplication.
- **Shared fix, `server/src/utils/crud.js`:** the generic list/get/update/delete scope for MAIN was `{$in: ['MAIN','']}`, which skipped records where the field is missing. Every existing book, room, bus, session and notice would have become uneditable, so it now uses `collegeIdQuery`.
- **C1 Notices:** `audienceFilter` requires the reader's college, which covers the list, get by id, student dashboard and attachment download. The staff "all" list, HOD list/create, admin publish, generic create and attachment upload are college-scoped. The admin dashboard notice count and recent list are college-scoped.
- **C2 Events:** list, create, edit and delete are college-scoped (id check; `collegeId` cannot be changed by an edit). The student, HOD and Dean dashboard event widgets are college-scoped.
- **C3 Library:** the book list, stats and book CRUD are college-scoped. Issuing a book requires the book **and the member** to be in the admin's college (an unknown member now gets 404 instead of an issue with a blank name). Issue records carry the college; staff lists and return are college-scoped.
- **C4 Hostel:** rooms, stats and room CRUD are college-scoped. Allocation requires the room and the student in the same college. Deallocate, the allocation list, the complaint list and resolve are college-scoped, with id checks.
- **C5 Transport:** buses and stats are college-scoped. A member can book only a bus of their own college (another college's bus returns 404). The pass list and decision are college-scoped. The decision is also atomic now (`STALE_PASS` 409 if two people decide at once).
- **C6 Placements:** students see and apply to their own college's drives only. The admin list, edit (`_id` must be own college), create (a drive id owned by another college returns 409 `DRIVE_ID_TAKEN`), application list and application decision are college-scoped.
- **C7 Academic sessions:** the list is college-scoped, and the counts (students, subjects, marks) are for the caller's college only. Create and edit stamp or keep the college. "Current" is cleared only inside the same college. Edit and delete of another college's session return 404. The setup overview count is college-scoped.
- **Tests:** new file `server/tests/integration/studentPortalCollege.int.mjs` (12 tests, DB `dms_stucol_*`). Legacy records are inserted without the field to prove they stay MAIN's.

### Verification after C1–C7
- On the old code, all 12 new tests fail. On the new code they pass.
- Full integration suite 684/684, unit 16/16, client build OK, `git diff --check` clean.

### Known limits (not changed)
- **Existing data:** a college other than MAIN that already created notices, books, buses and so on in a real database will now see those records as MAIN's, because they were saved without a college. They must be reassigned (for example `updateMany({ ... }, { $set: { collegeId: 'COL-X' } })`) by someone who knows which college owns them. No script was run.
- **Unique numbers are still global:** `HostelRoom.roomNo`, `Bus.busNo`, `PlacementDrive.driveId` and `AcademicSession.sessionId` are unique across all colleges, so two colleges cannot both have room "101". Making them unique per college means dropping and rebuilding indexes on the live database. Not done.
- **Admin and Dean dashboards** still count students, faculty and courses across all colleges. That is the admin portal, outside this student-portal list.

### M1–M6 (fixed)
- **M1 Hostel occupants:** `hostelController.listRooms`. Students get `occupied` and `available` counts instead of `occupants` roll numbers. Staff still get the occupant list.
- **M2 Department-targeted notifications and events:** `notificationController` (list and mark read) and `eventController.listEvents`. The department now *narrows* a row (AND) instead of widening it (OR):
  - A row reaches users whose role matches its audience **and** whose department matches, or the row has no department.
  - A staff notice for CSE no longer reaches CSE students, and an ECE notice no longer reaches CSE.
  - Mark read uses the same rule.
- **M3 Request threads:** `requestThreadController`.
  - Besides the owner, only the offices that decide that request type can read or reply:
    - fee: admin / accounts
    - profile, leave, certificate: admin / HOD / Dean
    - admit card, document, revaluation: admin / Exam Cell
    - attendance: admin / HOD / the assigned faculty
    - elective: admin / HOD
  - They must be in the owner's college; HOD must match the department, Dean the school, faculty the correction's `facultyId`. Users holding several roles are checked against all of them.
  - Reviewer messages are stored with the reviewing role.
  - Notifications use the **recipient's** role, so staff now see the student's reply in their bell, and staff links no longer point to student pages.
- **M4 My Requests:** `studentPortalController.collectRequests` adds transport passes, hostel complaints, placement applications, project submissions and offline fee claims.
  - Every row has `state` = `open` / `returned` / `decided`. "Under Review", "Applied", "Shortlisted" and "Submitted" are open; "Returned" is returned.
  - Support requests are not added separately: they only track profile/fee/admit/revaluation requests, which are already listed.
  - `client/src/pages/student/Requests.jsx` uses `state`, shows a "Returned to you" note and a returned count, adds the new filters, and shows the reply button only for types that support threads.
- **M5 Certificates:** `certificateController.createCertificateRequest` + `certificateBlockers()`.
  - The service switch is enforced (403).
  - A Pending request of the same type returns 409 `DUPLICATE_REQUEST`. Transfer/Migration already approved or issued returns 409 `ALREADY_ISSUED`.
  - Eligibility returns 400 `NOT_ELIGIBLE` with reasons:
    - Bonafide and Character: active enrolment
    - Transfer: no fee dues and no library books
    - Migration: graduated (passed final semester) and no fee dues
  - `/api/student/certificates/options` returns `eligible` and `reasons`; `client/src/pages/Certificates.jsx` shows them and disables submit.
  - **Decision:** Bonafide does **not** require clear fee dues. The existing acceptance test issues a Bonafide "for a bank loan" to a student who owes fees, so the "No pending fee dues" text was removed from Bonafide instead of changing that test.
  - "No disciplinary action" is still listed but not checked, because there is no disciplinary record in the system.
- **M6:** already fixed in S8 (admit widget only picks a Published session; covered by the S8 tests).
- **Tests:** new file `server/tests/integration/studentPortalMedium.int.mjs` (10 tests, DB `dms_stumed_*`).

### Verification after M1–M6
- On the old controllers, 9 of the 10 new tests fail. The 10th checks that another student sees none of S1's requests, so it should pass on both versions.
- Full integration suite 694/694, unit 16/16, client build OK, `git diff --check` clean.

### L1–L8
- **L1 (fixed, client only):** the pages now act on the links in notifications:
  - `Fees.jsx`: `?receipt=<paymentId>` opens that receipt (the server only serves the student's own); closing it removes the parameter.
  - `Materials.jsx`: `?subjectId=` preselects the subject.
  - `Timetable.jsx`: `?change=<id>` looks the change up in `/api/student/timetable-changes` (the student's own changes only), opens that week and day, and highlights the class; it shows a note if the change is gone.
- **L2 (confirmed and fixed):** `assignmentController.submitAssignmentFile`.
  - With no master assignment (`facultyAssignmentId` empty), `own.master.createdBy` threw **after** the submission was saved. The `catch` then deleted the uploaded file and returned 500, so the student saw an error, the submission was recorded, and its file was gone.
  - Now `own.master?.createdBy`, and once the row is saved the uploaded file is never deleted.
- **L3 (fixed, wider than listed):** My Requests showed short references (`LV-ABC123`, the last 6 id characters), but the thread API needs the full id, so replies to **leave, certificate, attendance, elective and revaluation** requests all returned 404, not only profile.
  - Each row now also has `threadRef` (prefix + full id). Profile requests without a stored reference use `PCR-<id>`, which the thread API now resolves (only for rows with no reference).
  - Reply errors show as an error alert inside the reply window.
- **L4 (fixed):** `raiseAdmitCorrection` accepts only a session from `accessibleSessions` (Published, active, the student's own semesters).
- **L5 (fixed):** new `POST /api/leave-requests/:id/withdraw`, `/api/profile-requests/:id/withdraw` and `/api/certificates/:id/withdraw`.
  - The owner only (others get 404), Pending only (409 otherwise); atomic on status. New status `Withdrawn` / `withdrawn` + `withdrawnAt`.
  - Leave and certificate review now refuse a withdrawn request (409); profile review already refused non-pending ones.
  - A support-desk decision now updates a profile request only while it is pending, so it cannot overwrite a withdrawn or reviewed one.
  - My Requests has a Withdraw button for open leave/profile/certificate requests.
- **L6 (fixed):** the hostel complaint type and description are checked first, with plain messages. The certificate type was already checked in M5.
- **L7 (not changed, needs decision):** returning 404 instead of 403 for someone else's correction breaks the Step 04.7 spec test ATT15 ("only its requester can resubmit it": a stranger must get 403). The change was reverted rather than editing that test. The risk is low (the id is a random ObjectId). If you want 404, ATT15's expected value has to be changed too.
- **L8 (fixed):** "Progress Reports" has an icon; the unused `api` import was removed from `Notices.jsx`.
- **Tests:** new file `server/tests/integration/studentPortalSmall.int.mjs` (7 tests, DB `dms_stusmall_*`). L1 and L8 are client-only and covered by the client build only. They were **not** checked in a browser.

### Verification after L1–L8
- On the old code (all of `server/src` taken from HEAD, then restored and checked identical with `diff -r`), every one of the new tests fails.
- First full run: 3 failures in `attendanceStep047` (ATT15, then ATT16 and ATT17, which depend on it), caused by L7. L7 was reverted.
- Final run: full integration suite 701/701, unit 16/16, client build OK, `git diff --check` clean.

### L7, N1, N2 (fixed)
- **L7 (by your decision):** `attendanceCorrectionController` withdraw and resubmit return 404 "Request not found" for anyone who is not the requester, so the response no longer confirms that the record exists. **Existing test changed:** `attendanceStep047.int.mjs` ATT15 expected 403 for a stranger's resubmit and now expects 404. A new assertion checks that the stranger changed nothing, and a comment points to L7.
- **N1:** `materialController.createMaterial` now calls `notifyRecipients` **before** marking `notificationSent`. Material published at upload notifies its students once; publishing it again does not notify a second time.
- **N2:** `CertificateRequest` has `collegeId` (default MAIN; older requests without it count as MAIN). It is stamped with the student's college. Staff list, review and print are limited to the caller's college (HOD department and Dean school rules unchanged); review and print check the id.
- **Tests:** 3 more in `studentPortalSmall.int.mjs` (now 10). On the old code all 3 fail.

### Final verification
- Full integration suite 704/704, unit 16/16, client build OK, `git diff --check` clean.
- Not done: browser testing of the client changes.

---

## Second audit (29 Dec 2026)

A second check of the whole student portal: three code-reading agents (pages ↔ APIs, links/redirects, backend scenarios) and a live smoke test (239 API calls against an isolated, dropped database). All 25 `/student/*` routes, every sidebar/dashboard/notification link and every page ↔ API call were found to exist and match. The defects below were found. Low, High and Medium items are all fixed.

### High (fixed)
- **HA1** `GET /api/marks` for a student now returns only the published result (the same source as the Results page): rows of published `ResultPublication`s, without withheld rows and without final-scope rows that still have no external marks. Raw `Marks` rows (unpublished externals, grades, withheld) are never sent to a student. Staff are unchanged.
- **HA2** Support desk `decide`:
  - A closed request (Resolved/Rejected) returns 409 `ALREADY_DECIDED`. The row is closed atomically, so of two simultaneous decisions only one wins.
  - Every source is changed only while it is still open (fee: Open/In review; profile: pending; admit card: Pending; revaluation: Pending/Under Review). A decision already taken in its own module is not overwritten.
  - A refund/concession is created only when this decision actually closed the fee complaint.
  - An approved profile correction is written to the account, through the same helper as the Department Office review (`applyCorrection`).
  - An approved admit-card correction follows the Exam Cell path (`completeAdmitCorrection`): the card is corrected and reissued, and the student is told.
  - **Decision taken:** a revaluation cannot be **approved** from the support desk (409 `USE_EXAM_CELL_REVIEW`), because approval needs the revised marks entered in the Exam Cell revaluation review. It can be rejected here, and the student is notified.
- **HA3** Leave, profile correction, fee complaint, feedback, project and project submission now store `collegeId`, stamped on create from the person's college.
  - Staff lists, reviews, responses, routing and the enrolment "profile corrections" list/verify (found during the fix) are limited to the caller's college. Another college's record answers 404.
  - Older records saved without a college are matched through the person they belong to (`requestCollegeFilter` in `middleware/collegeScope.js`), not assumed to be MAIN. So a non-MAIN college keeps seeing its own older requests, and MAIN does not see another college's.
  - Projects: the guide and every team member must be of the caller's college. A project ID used by another college returns 409 `PROJECT_ID_TAKEN`. A faculty member reviews only submissions of projects they guide; an HOD only their department's.
  - Faculty lists for feedback (admin/HOD) are limited to the college.
- **Existing test changed:** `enrolmentRecords.int.mjs`: its two students are in a COL-ENR batch but had no `collegeId`, so they defaulted to MAIN, and the COL-ENR admin could decide their correction only because reviews had no college check. The fixture now gives them `collegeId: 'COL-ENR'`. No assertion changed.
- **Tests:** new `server/tests/integration/studentPortalHigh.int.mjs` (12 tests, DB `dms_stuhigh_*`). On the old code (`server/src` from HEAD, restored and checked identical with `diff -r`) all 12 fail.
- **Verification:** full integration 728/728 on two runs, unit 16/16, client build OK, `git diff --check` clean. Not done: browser testing.

### Medium (fixed)
- **MA1** Hostel complaint and transport pass are refused with 403 `SERVICE_DISABLED` while the service is switched off in Settings (the portal already hid them).
- **MA2** Leave/OD: both dates must be real calendar days (`parseStrictDate`), "to" cannot be before "from", the type must be Leave/OD/Permission and a reason is required.
- **MA3** A Suspended, Detained, Withdrawn or Graduated student cannot submit an exam form: 403 `ENROLMENT_BLOCKED` (same list as elective selection, `BLOCKED_STATUSES`).
- **MA4** A subject notice reaches the semester's non-elective subjects plus the student's approved electives only; an elective's notice no longer reaches the whole semester.
- **MA5** The dashboard events card uses the Events page rule (`eventAudienceQuery`): the student's role or "all", and no department or their own.
- **MA6** A placement deadline saved as a date lasts the whole of that day in the college time zone (`academicTimezone`), instead of closing at 05:30 IST. A deadline saved with a time of day is kept to that moment.
- **MA7** `/api/admit/me` lists only papers of the student's own subjects (approved electives, not every elective) and of sessions whose date sheet is published, the same rule as the Exams page.
- **MA8** The dashboard result card is built from the Results page payload (`resultsPayload`): unpublished publications are not shown, withheld and pending subjects do not count, and the card shows "Withheld"/"Awaited" (amber) instead of a red fail.
- **MA9** Exam Cell review of an admit-card correction checks the college before changing anything. Another college's Exam Cell is refused and the request stays untouched. An invalid id answers 404.
- **MA10** A photo correction must come with an uploaded JPG/PNG (400 `PHOTO_REQUIRED`), and on approval that file is put on the card. An older photo correction without a photo cannot be approved (409 `PHOTO_REQUIRED`, Exam Cell and support desk); it can be rejected. The student form asks for the photo instead of a text value.
- **MA11** An overdue book shows the fine accrued so far (₹10 per started late day, the same rule as on return via `lateFine`), and the summary shows the total.
- **MA12** Decisions are final, and the current status is part of the update, so two reviewers cannot both decide (409 `ALREADY_DECIDED`):
  - Leave: only a Pending request.
  - Certificate: Pending → Approved/Rejected/Issued; Approved → Issued only; Rejected and Issued are closed.
  - Document complaint: only Open or In review.
  - Exam form: only Submitted. A rejected student submits again, which makes it Submitted.
- **Existing test changed:** `studentPortalSecurity.int.mjs`: its transport-pass tests ran with the transport service at its default (off). The fixture now switches transport on, as the other student-portal fixtures do. No assertion changed.
- **Tests:** new `server/tests/integration/studentPortalMedium2.int.mjs` (17 tests, DB `dms_stumed2_*`; the first audit's Medium tests remain in `studentPortalMedium.int.mjs`). On the old code (`server/src` from HEAD, restored and checked identical with `diff -r`) all 17 fail. The MA12 leave and exam-form tests use the records created by the MA2/MA3 tests.
- **Verification:** full integration 745/745 on two runs, unit 16/16, client tests 10/10, client build OK, `git diff --check` clean. Not done: browser testing.

### Low (fixed)
- **LB1** Library search with `(`, `*` etc. answered 500 → the search text is escaped (`utils/validate.js` `escapeRegex`).
- **LB2** A non-text profile field (object/array) answered 500 → 400 "must be text".
- **LB3** A DOB correction of `2005-02-30` was stored as 2 March → strict date check (`parseStrictDate`).
- **LB4** Offline payment claim: refused when no fee is due or the amount is more than the balance; `paidOn` is checked strictly.
- **LB5** Hostel complaint: only a student with an active allocation can raise one, and the room comes from the allocation (typed room ignored). Hostel page shows the form only to residents. **Existing test changed:** `studentPortalSmall.int.mjs` L6 now gives its student a room before the valid complaint; its assertions are unchanged.
- **LB6** A Pending bus pass past its end date is marked Expired when the member applies again, so it no longer blocks; a current Pending pass still blocks (409).
- **LB7** A second identical Pending admit-card correction (same session and field) → 409 `DUPLICATE_CORRECTION`.
- **LB8** A rejected revaluation now notifies the student (with the remark), linking to Results.
- **LB9** Refused uploads are deleted (`middleware/discardUpload.js` on profile photo, admit correction and project submission; kept on success).
- **LB10** Links added to fee notifications (payment verified/failed, online payment, adjustment, reminder) and to the elective decision notification.
- **LB11** Timetable change link (`?change=`) opened after the change date said "no longer available" → `GET /api/student/timetable-changes?id=` returns that change regardless of the date window, still limited to the student's own classes.
- **LB12 (client)** Bell: an already-read notification now still opens its record.
- **LB13 (client)** Exams, Results and Materials follow a new `?sessionId/tab`, `?semesterId`, `?subjectId` when a notification is opened on the same page; `#electives` scrolls once the electives card loads.
- **LB14 (client)** Login returns to the page that was asked for (protected route `state.from`, or `?next=` after an expired session); only a path inside the user's own portal is accepted (`utils/roleHome.js`).
- **LB15 (client)** My Requests highlights a request opened by its thread reference too.
- **LB16 (client)** Change Password has a "Back to portal" link.
- **LB17 (client)** Events lists upcoming events first (soonest on top) and past events in a separate section.
- **LB18 (client)** Transport shows an error when the pass list fails; Certificates shows an error when "Open certificate" fails and no longer shows a made-up list of types when the options request fails.
- **LB19 (client)** The Exam Cell portal is `/exam-cell`, but several places built `/${role}` (`/examCell`, a blank page). Home, Login, ProtectedRoute, role switch and the bell use `homeFor(role)`; the Exam Cell portal now has the profile and notifications routes.
- **Not changed (needs decision):** forced password change on first login. `passwordChanged` exists on the models but nothing sets it, so turning it on would force every existing account to change its password.
- **Dropped:** the agent's "HOD attendance-correction decision has no link" pointed at `hodController.reviewCorrection`, which no route uses; the routed `hodReviewCorrection` already links.

### Verification after the Low fixes
- New `server/tests/integration/studentPortalLow.int.mjs` (11 tests, DB `dms_stulow_*`), plus an LB11 check added to `timetableChangesStep044.int.mjs`. On the old code (`server/src` from HEAD, restored and checked identical with `diff -r`) 10 of the 11 fail and the LB11 check fails; the one that passes is the "valid claim is accepted" guard.
- TC53/TC59 in `academicStep047.int.mjs` failed on Tuesdays (403). They sent no date, so the server used today, and on the fixture week's Tuesday F1's DBMS class is covered by substitute F2. The 403 is correct behaviour; the tests were date-dependent. Fixed the same way as TC106/TC107 (PR #59): they now ask for `week.MONDAY` (the day TC54 already uses). TC53 also asserts that F1 gets 403 "substitute" on `week.TUESDAY`. No server code changed and no expected value was changed.
- Full integration after that: 716/716.
- One earlier run also had `realtimeSync` TEST03/TEST59 time out waiting for a socket event; the file passed 3 of 3 runs alone. Timeouts were not changed.
- Unit 16/16, client tests 10/10, client build OK, `git diff --check` clean.
- Not done: browser testing of the client changes.

---

## Third audit (31 Dec 2026)

Three read-only agents (client pages ↔ APIs, backend security/validation, staff → student flows) and a re-run of the live smoke test (239 calls on an isolated database: no 500s). Backend items B1–B23 are fixed; client items C1–C11 and cross-module items X1–X17 are open.

### Backend (fixed)
- **B1 (High)** Password reset requests now store the account's college. Admins list and decide only their own college's requests, and the password changed is always an account of the admin's college. A college-B admin could reset any college-A account, its admin included.
- **B2** The public reset request answers the same message whether or not the account exists and returns no stored data (no name). One pending request per account; text only; length limits.
- **B3 (High)** Login accepts only text for username, password and user type. `{"$ne": ""}` used to match the first student and test the password on that account.
- **B4** Profile correction review decides atomically while still pending; a request the student withdrew meanwhile, or one decided by another reviewer, answers 409 and nothing is written to the account.
- **B5** Support rows are closed with the real outcome once their request is decided (or withdrawn) in its own module: on the student's and the admin's support list, and when the desk tries to decide it (200 with the recorded outcome and `alreadyDecided: true`, nothing else changed). Revaluation tracking now uses the real open statuses (Pending, Under Review).
- **B6** The no-dues check for Transfer/Migration certificates covers every semester the student studied (`duesAcrossSemesters`).
- **B7** Placement eligibility uses the student's published results (`publishedPercentages`); a manually entered `Student.percentage` only when no published result exists.
- **B8** A graded assignment can no longer be replaced (409 `ALREADY_GRADED`).
- **B9** The Accounts verification queue and fee reminders include MAIN students saved without a `collegeId`.
- **B10** One pending elective per group, also enforced by a partial unique index.
- **B11** One revaluation request per published subject result, whatever session id is sent when the publication has none. Components are checked against the model list.
- **B12** 400 instead of 500 for: `?from=abc` on attendance, certificate type `constructor`, non-text passwords.
- **B13** Profile and password use the login account (`loginRole`), so a faculty member acting as HOD can open their profile and change their password. (Not covered by a test.)
- **B14** Profile request and fee complaint references get a random suffix. (Not covered by a test.)
- **B15** One open request is enforced by partial unique indexes on: certificate (per type), admit-card correction (per session and field), student attendance correction (per class), profile request (per field). A simultaneous duplicate answers 409. Offline-claim UTR duplicates are still checked only in code.
- **B16** Pending offline claims together cannot exceed the balance (400 `CLAIMS_EXCEED_BALANCE`).
- **B17** The legacy `GET /admit/me` (not used by the client) refuses a suspended/detained/withdrawn/graduated student and lists a session's papers only once that student's card is issued.
- **B18** Exam registration, elective selection, assignment due/late dates, fee instalments and the dashboard's assignment "overdue" end at the end of the day in `academicTimezone` (`utils/academicTime.js`). With no time zone set, the server's day is used as before.
- **B19** Project submission needs a file or a note, is refused for a completed project or a milestone already reviewed, and is marked `late` after the milestone due day. The Projects page hides Submit in those cases and shows "Late".
- **B20** Bus pass dates are strict (no 2027-02-30), start at most a month back, and a pass is valid for at most a year.
- **B21** Verification-code attempts are reserved atomically, so parallel guesses get exactly 5 tries. Not changed: with `VERIFICATION_PROVIDER` set, codes are still only logged, because no SMS/e-mail provider is connected.
- **B22** File downloads check the account live (`liveUser`): a suspended account or a revoked role loses access at once.
- **B23** Length limits on leave reason, certificate purpose, profile request value/reason, revaluation reason, admit-correction values, project note, offline-claim note and profile text fields.
- **Test changed:** `studentPortalMedium2.int.mjs` MA7/MA10: the admit card is now issued in the MA7 test (the legacy card needs an issued card, B17), and MA10 uses that card. Assertions unchanged.
- **Tests:** new `server/tests/integration/studentPortalThirdB.int.mjs` (22 tests). On the old code (HEAD `server/src`, restored and checked identical) 20 fail; the two that pass are the B18 helper (the new file was copied in so the test file could load) and B4's withdraw-then-review case, which the old code already refused (the race was the defect).
- **Verification:** full integration 767/767 on runs 1 and 3; run 2 had 765/767 (realtimeSync TEST17 timed out waiting for an invalidation under load, and TEST59 then counted that late check). `realtimeSync.int.mjs` alone passed 4 of 4 runs. Unit 16/16, client tests 10/10, client build OK, `git diff --check` clean. Not done: browser testing.

### Client (fixed)
- **C1** Dashboard "My requests" counts every request awaiting a decision (pending, open, in review, under review…), the same as the My Requests page; returned requests are shown separately. (`studentDashboardController`, `Dashboard.jsx`)
- **C2** Dashboard attendance % is the class-count weighted overall figure from the Attendance page. (`studentDashboardController`)
- **C3** Leave form errors show inside the open form. (`LeaveRequests.jsx`)
- **C4** Project submission errors show inside the form, in the error style. (`Projects.jsx`)
- **C5** Admit-card PDF download errors are shown. (`Exams.jsx`)
- **C6** Library: a failed return is shown as an error; a load failure shows an error with Retry (counts show "—", not 0); a Fine total card is added. (`Library.jsx`)
- **C7** Placement apply errors show in the error style. (`Placements.jsx`)
- **C8** Offline payment date defaults to the student's local date. The server treats a date-only `paidOn` as future only if it is after today in `academicTimezone` (new `academicToday()`), so today's date is accepted between 00:00 and 05:30 IST. (`Fees.jsx`, `feeController`, `utils/academicTime.js`)
- **C9** Dashboard admit paper count counts only the student's own papers (`eligiblePapers`), as on the Exams page. (`studentDashboardController`)
- **C10** Dashboard Announcements "All" opens Notices. (`Dashboard.jsx`)
- **C11** A success message (subject, reference if any) is shown after a revaluation request. (`Results.jsx`)

Tests: `studentPortalThirdC.int.mjs` (5 tests). On the previous code C1, C2 and C9 fail. The C8 API test passes on the previous code outside 00:00–05:30 IST (the bug depends on the time of day); `academicToday` is tested with fixed times. C3–C7, C10, C11 are UI-only: covered by the client build, not browser-tested.
Results: integration 772/772, unit 16/16, client 10/10, client build OK.

### Cross-module (open)
- **X1 (High) — option (b) fixed, (a) still open.** One result publication per semester id: re-finalising after promotion, or the next batch's result, dropped earlier students' rows.
  - Fixed (b): `storePublication` (`services/resultPublication.js`, new `carryForwardRows`) carries forward every row of a student who is not in the new rows, with `carriedFromVersion` (new field on the row), and keeps that student's `internalSnapshot` / `externalMarks` / `finalTotals` entries. A student in the new rows gets only the new rows. Rows are carried only within the same scope (an internal row never enters a final result). Re-finalising with nothing changed still creates no new version.
  - Still open (a): a separate publication per batch/session. Until then, if an earlier batch already has a final result for a semester, the next batch cannot publish an internal-only result for it (existing 409 rule).
  - Tests: `resultCarryForwardX1.int.mjs` (5 tests). The promoted-student and next-batch tests fail on the previous code. Integration 777/777 (one earlier full run had 3 `realtimeSync` load timeouts; that file passed 3/3 alone and the next full run passed).
- **X2 (fixed)** Results now notify on every new version, not only the first. `notifyResultChanges` (`services/resultPublication.js`) is used by exam-cell finalize and by HOD/Dean internal publication. A student is told only when their own rows changed and they have something to see: a published or absent subject in a final result, any row in an internal result. Rows carried forward unchanged (X1) send nothing. The first notice is "Result published" (or "Internal result published"), later ones "Result revised", and each links to the semester result.
- **X3 (fixed)** Date-sheet changes after issue were not reflected on issued admit cards. `savePaper` and `removePaper` (`examCellController`) now call `refreshIssuedCards`. It rebuilds the papers of every live card (Available/Reissued) in the session that carries the paper or is registered for it. When the papers differ, it reissues the next version through `reissueCard`: the student is notified, the old version is superseded, reviewed corrections are kept (`preserveSnapshot`), and a student who no longer qualifies gets the card on hold. Saving an unchanged paper reissues nothing. The response includes `cardsReissued`. A failure for one card is logged and never undoes the date-sheet change. Tests: `admitDateSheetX3.int.mjs` (3 tests; all fail on the previous code). Integration 784/784.
- **X4 (fixed)** Detained/suspended/withdrawn students could still be issued and download an admit card. `eligibilityFor` (`admitController`) now reads each student's enrolment status from the database. A blocked status adds a reason and `blocked: true`, and the student is never eligible. An override still lifts fee and attendance holds, but not an enrolment block (`issueAdmit`, `eligibilityBlockers`, `admitStateFor`). Issue and reissue store the card on hold, and the student's PDF download and Exams page show it as on hold. Tests: `admitEnrolmentX4.int.mjs` (4 tests; 3 fail on the previous code). Integration 781/781.
- **X5 (fixed)** Withdrawing a timetable change (`DELETE /api/admin|hod/timetable-changes/:id`) tells the class's students "Class restored: <subject>", linked to the timetable. A failed notice is logged and does not undo the withdrawal.
- **X6 (fixed)** Assignments reached only the students in scope when they were created. A new assignment now records `openScope` (true unless the faculty hand-picked students) and `courseIds` (`FacultyAssignment`). When a student opens their assignments (`GET /api/assignments`) or their dashboard, `syncLateRecipients` (`assignmentController`) adds every whole-scope assignment the student now falls in: same college, semester and enrolled subject (approved elective), matching section, lab group, course and batch, active or provisional enrolment, and submission window still open. It uses an upsert on the unique `{rollno, facultyAssignmentId}`, so a repeat or a race adds nothing twice. Hand-picked and closed assignments are not extended. Assignments created before this change are not extended either, because their hand-picked status is unknown. Tests: `assignmentLateJoinX6.int.mjs` (4 tests; 3 fail on the previous code). Integration 802/802.
- **X7 (fixed)** The requester is now told of the decision (`notifyDecision` in `utils/notify.js`, category `request`, linked to My Requests for students): leave review, certificate request, profile change request, document complaint, hostel complaint resolved, bus pass approved or rejected, support-desk decision. A failed notice is logged and does not undo the decision.
- **X8 (fixed)** Editing a semester's fee structure changed promoted students' fee history. `saveStructure` now keeps the replaced version in `FeeStructure.revisions`, with `validUntil` and `replacedBy`. The change and its revision are written in one update, and a concurrent edit gets 409. A save with no change adds no revision. New helpers in `utils/fees.js`: `structureAsOf`, `leftSemesterAt` and `structureForStudent`. A student who has left a semester (`semesterHistory.until`) is charged the version in force when they left. This applies to the student's fee account (`buildAccount`) and to the no-dues check (`duesAcrossSemesters`). Students still in the semester get the current version. A receipt shows the version in force when it was paid. Tests: `feeHistoryX8.int.mjs` (4 tests; the 3 API tests fail on the previous code). Integration 788/788.
- **X9 (fixed)** Changing a semester through "placement" dropped the student's history. `setPlacement` (`PUT /admin/enrolments/:rollno/placement`) and `assignSection` (`PUT /admin/enrolments/:rollno/section`) now push the earlier semester, section, lab group and academic year to `semesterHistory`, with `until`, `effectiveDate` and `decidedBy`, as a transfer or promotion does. A first placement (blank section or lab group) and an unchanged save add no entry. An unknown semester gets 400. The update applies only to the placement that was read, so a concurrent change gets 409 instead of losing an entry. Tests: `placementHistoryX9.int.mjs` (6 tests; 5 fail on the previous code). Integration 794/794.
  - **Enrolment college isolation (found while fixing X9; fixed).** `enrolmentController` looked students and promotion decisions up without a college filter, so an admin of one college could list, read, place, transfer or promote another college's students. Fixed in `listEnrolments`, `verifyRollNumber`, `setPlacement`, `transferEnrolment`, `recordHistory`, `promotionDecision`, `listPromotionDecisions` and `applyPromotion`. The target semester of a placement or transfer must belong to the admin's college (else 400), and both semesters of a promotion decision must too (else 404). A decision is applied only by its own college, and only to that college's students. Tests: `enrolmentCollegeScope.int.mjs` (4 tests; all fail on the previous code). `enrolmentRecords.int.mjs` fixture: its course and its legacy promotion decision now carry the admin's college `COL-ENR`. They had no college, which by the system's rule means MAIN. No assertion changed. Integration 798/798.
- **X10 (fixed)** An edited timetable change with new text is announced again; the same text is still never sent twice (dedupe now includes the message).
- **X11 (fixed)** Timetable change notices go only to the students the class is for (`cohortStudents` in `timetableChangeService.js`): the same section, lab group, batch and programme rule as the student timetable, and for an elective only students with an approved registration.
- **X12 (fixed)** New notifications: new assignment, assignment marks published, date sheet published, fee published or its amount or due date changed, and fee adjustment cancelled. Each student gets the same notice at most once (`notifyStudents` in `utils/notify.js`). Tests for X2, X5, X7, X10, X11 and X12: `notificationsX.int.mjs` (8 tests; the 5 API tests fail on the previous code, and the 3 X2 service tests need the new function). Integration 810/810.
- **X13 (fixed by C1)** Dashboard "My requests" count.
- **X14 (fixed)** The dashboard pending-assignments count (`studentDashboardController`) included unsubmitted assignments from earlier semesters. It now counts only the student's current semester; a legacy row without a semester counts when its subject is a current subject. The Assignments page still lists all assignments as history.
- **X15 (fixed by C9)** Dashboard admit paper count.
- **X16 (fixed)** The My Requests link of an admit-card correction (`studentPortalController` `collectRequests`) now carries the correction's session (`/student/exams?sessionId=…&tab=requests`), so the Exams page opens that session instead of the default one.
- **X17 (fixed)** Live refresh (`client/src/api/syncPolicy.js`, used by the browser and the server dispatcher). These pages now refresh at once after another office's decision: My Requests (elective review, marks review, fee verify, exam form review, bus pass, placement status, project review, admit reissue), Support (marks review), Exams and exam options (attendance finalise, elective review, support-desk decision), Profile (profile request review, support-desk decision), Fees (support-desk decision) and Certificates (fee verify). `domains.add('exams', 'requests')` for document complaints now adds both domains.
  - Tests for X14, X16, X17: `studentPortalX14to17.int.mjs` (11 tests). On the previous code X14, X16 and 7 of the 9 X17 tests fail; the 2 guard tests (unrelated writes do not refresh; document complaint domains) pass on both. Integration 821/821, unit 16/16, client 10/10, client build OK.

### Follow-ups after the third audit
- **Legacy MAIN records in admin screens (fixed).** Hand-written filters `{ $in: ['MAIN', ''] }` (and `$or` on `'MAIN'`/`''`) missed MAIN records saved with a null or missing `collegeId`, so they were missing from the admin student and faculty lists and could not be opened, updated or have their account status changed; the admin audit trail and operations dashboard missed them too. `peopleController`, `managementController`, `userAccountsController`, `adminOperationsController` and `attendanceCorrectionController` now use `collegeIdQuery`. A missing college context on the people lists is MAIN, never an unfiltered list.
- **Academic setup isolation (fixed).** `academicSetupController` listed and counted `{ $in: [college, 'MAIN', ''] }`, so another college's admin saw MAIN's schools, departments, programmes, batches, sections, lab groups and rooms; create accepted a `collegeId` from the body; archive and delete found records by id only. Lists and counts now use `collegeIdQuery`, create always uses the admin's college, and archive, delete and previous-version links check ownership (404). Subjects have no college: one in a semester belongs to that semester's college (create and archive/delete checked), one without a semester stays in the shared catalogue.
- **Verification codes (fixed).** With `VERIFICATION_PROVIDER` set the flow answered "code sent" while the code was only written to the server log. Now `deliveryMode()` is `provider` only when a sender is registered (`setVerificationSender` in `utils/verification.js`); otherwise production or `VERIFICATION_PROVIDER` without a sender answers 503. A registered sender gets the code; the response and the log never contain it (the target is masked). A failed send answers 503 and deletes the stored code. Still open: no real SMS/e-mail provider is connected.
- **Bus numbers per college (fixed).** `Bus.busNo` was unique across all colleges. The unique index is now `{ collegeId, busNo }`. Existing databases must run `npm --prefix server run migrate:buses` once: it marks buses without a college as MAIN, stops and lists duplicates if a college would have the same number twice, and otherwise drops `busNo_1` and builds the new index.
- Tests: `collegeLegacyMain.int.mjs` (8; all fail on the previous code), `verificationProvider.int.mjs` (4; 3 fail on the previous code, the development flow passes on both), `busNumberPerCollege.int.mjs` (3; 2 fail on the previous code, the "duplicate stops the migration" case passes on both). Integration 836/836, unit 16/16, client 10/10.


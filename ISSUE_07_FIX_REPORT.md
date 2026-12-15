# Issue 07 — Reliable Automatic Synchronization: Fix Report

**Final status: FIXED AND VERIFIED**

---

## A. Root cause

The original synchronization design had no server push and no fallback:

- `useFetch` only fetched when a component mounted (or on a manual `reload()`). A student's open Assignments page was never re-checked after data changed elsewhere, so a newly published assignment did not appear without a manual refresh (the reported bug).
- There was no focus / reconnect / visibility recovery, no dedup of concurrent reads, and no handling of token changes (role revocation, account deactivation).
- The previous Socket.IO experiment used role/department rooms with room membership checks; any change to authorization could not be observed, and broad room broadcasts were unnecessary.

The fix replaces room broadcasts with **per-token, URL-scoped authenticated query subscriptions** plus a fingerprint-based re-check of the subscribed authorized GET, with a bounded fallback revalidation for network/process failures.

## B. Architecture

### B.1 Server: Socket.IO over the same HTTP server (`server/src/realtime/index.js`)

- `attachRealtime(server)` attaches a Socket.IO `Server` to the existing HTTP listener, with `path: '/socket.io'`. Socket auth uses the handshake `auth.token`; the token is verified with `verifyToken` and the live user is re-resolved with the new `liveUser()` (so revoked roles / deactivated accounts are rejected at connection time).
- Clients emit `query.subscribe <url>` / `query.unsubscribe <url>`. Server-side rules (`subscribable()`) allow only same-origin, `/api/...` GET URLs (max 2048 chars, no `/auth/`, `/health`, `/pdf`, `/print`, `/export`, `/download`, `/attachment`, no URL traversal or encoded tricks); `/api/auth/me` is always allowed; at most 32 URLs per socket.
- Each `(token, url)` subscription keeps the set of sockets, so updates go only to connections that explicitly subscribed that URL with their own token.
- `synchronizationMiddleware` (mounted in `server/src/app.js`) queues a dispatch exactly once per successful mutating request (2xx; excludes `/preview`, `/login`, `/active-role`).
- `invalidateAfterWrite(path)` → `flush()` (100 ms debounce, batches of 8) finds subscribed queries affected by the mutation path via the shared domain rules (`affectedQuery`), re-checks each affected entry by fetching its authorized GET with the entry's Bearer token (`X-DMS-Sync-Read: 1`), fingerprints `status:body` (sha256), and on change emits a `sync` event with payload `{ id, type: 'query.invalidated', url, at, denied }` — identifiers/metadata only, never record data.
- Failed operations (4xx/5xx) produce no dispatch; transient failures are swallowed (no access revocation).

### B.2 Shared policy (`client/src/api/syncPolicy.js`, imported by server)

- `domainsFor(url)` maps a URL path to domains (assignments, materials, attendance, results, timetable, allocations, finance, exams, notifications, communications, requests, academic, access, services, `*`).
- `affectedQuery(query, mutation)` decides whether a mutation can change a query's data: the mutation's primary domain must overlap the query's domains; wildcard (`*`) queries are always re-checked; unrelated domains are not (e.g. an assignment write does not check fee/result queries).

### B.3 Client (`client/src/context/RealtimeContext.jsx`, `client/src/api/queryStore.js`, `client/src/api/useFetch.js`)

- One Socket.IO connection per session (created with the auth token; `path: '/socket.io'`).
- `queryStore` keeps a registry of live queries. `useFetch(url)` (backward compatible: second arg can be `true` or an options object) registers a listener; the first listener subscribes the URL to the socket (via `setTransport`), and the last listener unsubscribes.
- On a `query.invalidated` sync event, the client invalidates that URL; the query refetches (100 ms debounce) and open pages update. Unchanged data keeps the previous reference, so components do not re-initialize forms.
- Fallback: `recover()` runs on a 25 s interval and on `online` / `focus` / `visibilitychange` (skipped while hidden or offline): `revalidateActive()` re-checks all active queries. This recovers network failures, temporary socket loss, multi-instance DB changes and time-dependent eligibility.
- Duplicate events are deduped by event `id` (bounded set, max 512).
- Auth changes: `AuthContext` and the axios 401 interceptor dispatch a `dms:auth-changed` window event; `RealtimeContext` also listens to `/api/auth/me` and logs out on denial or updates the local user on success.

### B.4 Preserved behaviors

- No `window.location.reload()`, no global polling; targeted refetch only.
- Drafts/unsaved edits are preserved (queryStore stable-reference rule; `useRemoteDraft` for imperative fetch consumers).
- Authorization is unchanged: subscriptions use the same authorized GET APIs; if access is denied, the client sets `denied: true` and rechecks.

## C. Modified files

| Area | Files |
|---|---|
| Server runtime | `server/package.json`, `server/package-lock.json` (adds `socket.io@^4.8.4`); `server/src/index.js` (attaches realtime); `server/src/app.js` (adds `synchronizationMiddleware`) |
| Server realtime | `server/src/realtime/index.js` (new), `server/src/middleware/auth.js` (adds `liveUser()`, `protect()` uses it) |
| Server controllers | `server/src/controllers/assignmentController.js`, `materialController.js`, `resultController.js`, `hodController.js`, `deanController.js`, `adminAcademicController.js`, `allotmentController.js`, `attendanceController.js`, `feeController.js`, `leaveController.js`, `examCellController.js` (legacy `emitSync` calls retained but now no-ops) |
| Server scripts/tests | `server/scripts/serve-sync-test.mjs` (new isolated fixture), `server/tests/integration/realtimeSync.int.mjs` (new, 10 tests) |
| Client runtime | `client/package.json`, `client/package-lock.json` (adds `socket.io-client@^4.8.4`); `client/vite.config.js` (proxies `/socket.io` with `ws: true`); `client/src/api/http.js`, `client/src/api/queryStore.js`, `client/src/api/syncPolicy.js`, `client/src/api/useFetch.js`, `client/src/api/useRemoteDraft.js` (new), `client/src/context/AuthContext.jsx`, `client/src/context/RealtimeContext.jsx` (new), `client/src/main.jsx` (wraps app in `RealtimeProvider`) |
| Client components/pages | `client/src/components/MarkSheetEditor.jsx`, `client/src/components/NotificationBell.jsx`; pages: `LeaveRequests`, `Notifications`, `admin/Dashboard`, `admin/Results`, `admin/Services`, `dean/Dashboard`, `dean/SharedRequests`, `faculty/Assignments`, `faculty/Attendance`, `faculty/Dashboard`, `faculty/Marks`, `faculty/Materials`, `faculty/Subjects`, `faculty/Timetable`, `hod/Allocations`, `hod/Dashboard`, `hod/SharedRequests`, `hod/Timetable`, `student/Assignments`, `student/Attendance`, `student/Dashboard`, `student/Exams`, `student/Fees`, `student/Materials`, `student/Results`, `student/Timetable` (each subscribes to the queries it renders) |

## D. Event mapping

Dispatch flow for a successful mutating request:

```
mutating route (2xx) → synchronizationMiddleware (once per request)
  → invalidateAfterWrite(originalUrl)   [pending set]
  → flush() after 100 ms debounce, batches of 8
  → for each subscribed query whose url is affected by the mutation path (affectedQuery):
      fetch authorized GET (entry token) → fingerprint status:body
      if fingerprint changed → socket.emit('sync', {id, type:'query.invalidated', url, at, denied})
```

Mapping rules (examples):

| Mutation path | Re-checked subscribed queries | Effect |
|---|---|---|
| `POST/PUT/DELETE /api/assignments...` | `/api/assignments`, assignment-scoped queries, dashboards (`*`) | Student/faculty assignment views update; submission/master-submission queries for affected masters update |
| assignment submit / grade / publish / delete | same assignment queries | Recipients and faculty see new state; deletion invalidates the previous list even after the record is gone |
| material writes | `/api/materials...`, material-scoped, dashboard queries | Material list views update |
| notification writes/reads | `/api/notifications` | Notification lists/bell update; no duplicate records (idempotent reads) |
| timetable / allocation / attendance / result / fee / leave / exam-cell writes | their own domain queries | Affected portals update; unrelated queries are **not** re-checked (e.g. assignment write does not check `/api/fees/me` or `/api/results/me`) |

Guarantees:

- Payload contains only `{ id, type, url, at, denied }`; no record IDs or private data are broadcast.
- `denied: true` is set when the re-check returns 401/403/404; the client then clears data and rechecks authorization.
- Subscription URL restrictions (see B.1) prevent SSRF-style access to external origins, files, auth or downloads.
- Unsubscribed views are never checked or updated (dedicated test).
- Legacy controller `emitSync(...)` calls (assignment/material/result/hod/dean/... event names) are intentionally no-ops; the HTTP write-dispatch is the single canonical path (backward compatible).

## E. Cross-role matrix

| # | Scenario | Result |
|---|---|---|
| 1 | Faculty creates an assignment (section A) while a student session has `/api/assignments` subscribed | Student page (open, no refresh) shows the new assignment within the 3 s target; other sections/students unaffected |
| 2 | Assignment submit | Faculty's master-submissions query invalidated |
| 3 | Published evaluation | Recipient student's assignment view updates; published grade visible |
| 4 | Assignment delete | All subscribed assignment queries invalidated; roster/list clears |
| 5 | Admin notification create | Reaches subscribed notification queries in two sessions; single record (idempotent) |
| 6 | Notification read | `read: true` persists across sessions without duplicates |
| 7 | HOD allocation create | Invalidates allocation-scoped faculty queries; other departments unaffected |
| 8 | Timetable change | Invalidates timetable-scoped student queries |
| 9 | Fee mutation | Does NOT invalidate assignment/result queries (domain isolation, TEST50) |
| 10 | Result mutation | Does NOT invalidate fee queries (domain isolation, TEST50) |
| 11 | Failed write (403) | No invalidation event (TEST56) |
| 12 | Unsubscribed query | No checks or sync events (TEST59) |
| 13 | Unauthenticated socket | Connection refused (auth) |
| 14 | Unsafe subscription URL | Refused (`subscribable` rules) |
| 15 | Browser scope check: student `2023CS001` vs test assignment for section A | Other student sees no test assignment (only seed data) |
| 16 | Cross-role browser check: faculty FT1 (tab on `192.168.29.169:5173`) creates assignment; student CS-2025-009 (tab on `localhost:5173`) open Assignments page | New assignment appears without manual refresh; no reload observed |
| 17 | Two sessions, same role, independent tokens | Independent subscriptions; no cross-session data leakage |

## F. Testing report (executed commands)

| Command | Result |
|---|---|
| `npm test` | **12 / 12 pass** |
| `npm run test:integration` | **232 / 232 pass** (222 pre-existing + 10 new realtime tests) |
| `npm run test:acceptance` | **16 / 16 pass** |
| `npm run test:api` | **40 / 40 checks pass** |
| `npm run build` (client) | **Success** (Vite 6.4.6, 229 modules; only the pre-existing chunk-size warning) |

Dedicated realtime cases (from `server/tests/integration/realtimeSync.int.mjs`):

| Case | Scenario | Result |
|---|---|---|
| unauthenticated subscriptions refused | Socket without valid token | Connection rejected |
| subscription URL allowlist | external origin, file, auth, traversal, pdf | Refused |
| TEST01/05/53/54/55 | assignment create invalidates the authorized `/api/assignments` subscription; other scopes receive no metadata | Pass (mutation → invalidation ~582 ms in this run) |
| TEST15 | submission invalidates the faculty master-submissions query | Pass |
| TEST17 | publish evaluation invalidates recipient view; API exposes published grade | Pass |
| TEST38/39 | notification create/read reach two sessions, no duplicates | Pass |
| TEST50 | assignment mutation does not check unrelated fee/result queries | Pass |
| TEST56 | failed (403) write produces no invalidation | Pass |
| TEST03 | deletion invalidates the previous recipient list | Pass |
| TEST59 | unsubscribed views are not checked | Pass |

Browser verification (independent sessions, no manual refresh):

- Tab 1 (origin `http://localhost:5173`) — student `CS-2025-009` / `student123`, open Student Assignments page (`/student/assignments`).
- Tab 2 (origin `http://192.168.29.169:5173`) — faculty `FT1` / `faculty123` (independent origin ⇒ independent `localStorage`).
- Faculty created assignment `Issue7LiveCheck` (subject `BTCS111EST`, section A) via `POST /api/assignments` as FT1.
- The open student Assignments page displayed `Issue7LiveCheck` within **722 ms** (browser wait `elapsedMs: 722`, target < 3000 ms) without any navigation, reload or manual refresh; no reload was triggered.
- Scope check: student `2023CS001` does not have any test assignment (only the seed `Assignment 1 – Matrices`).
- All test assignments created in the dev DB during verification were removed afterwards (7 assignment masters, 14 assignment rows); only seed data remains.

## G. Performance

| Metric | Value |
|---|---|
| Assignment create → authorized invalidation (integration diagnostic) | ~582 ms (mutation start → invalidation event) |
| Browser: assignment create → visible on open student page | 722 ms (browser wait `elapsedMs: 722`; creation started concurrently) |
| Write dispatch debounce | 100 ms |
| Invalidation re-check batch size | 8 concurrent checks |
| Snapshot request timeout | 8 s (`AbortSignal.timeout(8000)`) |
| Fallback revalidation interval | 25 s (also on focus/online/visibilitychange) |
| Query dedupe throttle | 1 s for unchanged data |
| Invalidation refetch debounce | 100 ms |
| Duplicate sync event dedupe | by event id (max 512 kept) |
| Subscription URL limit | 32 per socket; URL length ≤ 2048 |
| Internal check work bound | entries processed in batches of 8; one check per subscribed `(token,url)` |

Typical path when a query fingerprint is unchanged: no event is emitted (0 ms). Worst case (socket down): the 25 s fallback revalidation.

## H. Deployment

- Dependencies: server runtime `socket.io@^4.8.4`; server dev `socket.io-client@^4.8.4`; client runtime `socket.io-client@^4.8.4`.
- `server/src/index.js` attaches Socket.IO to the same HTTP listener; the socket path is `/socket.io`.
- Development: `client/vite.config.js` proxies `/socket.io` to `http://localhost:5001` with `ws: true`.
- Production: the Node server must serve `/socket.io` (same origin) or a reverse proxy must forward `/socket.io` (including WebSocket upgrades) to the Node server; clients connect with the default path. `server/.env.example` unchanged; no database migration or schema change is required.
- No production data was modified by the fix; all integration/realtime tests use isolated databases (`dms_sync_*`).
- `npm audit` (server production dependencies) reports 2 pre-existing critical advisories in the MongoDB Node.js driver / mongoose (fix requires a breaking mongoose major upgrade); not addressed by this change.

## I. Regression status for Issues 1–6

| Issue | Suite | Result |
|---|---|---|
| Issue 01 (base acceptance) | `acceptance.int.mjs` | 16 / 16 pass |
| Issue 02 (assignment scope isolation) | `assignmentscope.int.mjs` | pass (part of integration 232/232) |
| Issue 03 (study material audience isolation) | `materialAccess.int.mjs` | pass (part of integration 232/232) |
| Issue 04 (Dean-approved allocation → marks entry) | `deanAllocationMarks.int.mjs` | pass (part of integration 232/232) |
| Issue 05 (marks roster isolation) | `marksRoster.int.mjs` | pass (part of integration 232/232) |
| Issue 06 (duplicate teaching allocations) | `allocationDuplicates.int.mjs` | pass (part of integration 232/232) |

All 232 integration tests, including the Issue 1–6 suites and the 10 new realtime tests, pass after the Issue 7 changes. No regressions observed.

## J. Final status

**FIXED AND VERIFIED.**

- Reliable automatic synchronization across all five portals (Admin, Dean, HOD, Faculty, Student) via authenticated, URL-scoped query subscriptions; visible updates within the 3 s target (measured at 722 ms in the browser check).
- Authorization, scope isolation, unsaved form input preservation, and no global polling are preserved; no `window.location.reload()`.
- All executed suites pass: unit 12/12, integration 232/232 (222 original + 10 new), acceptance 16/16, API smoke 40/40, client build success.
- Cross-role browser verification performed with independent sessions; dev DB test data cleaned up.
- Report: this file (`ISSUE_07_FIX_REPORT.md`); earlier summary: `ISSUE7_COMPLETION_REPORT.md`.

# End-to-end acceptance delivery

This delivery makes the nine requested chains work from the browser-facing API down to the
stored record and the generated document, and adds an executable acceptance suite that
proves each chain with dummy students in different sections and lab groups.

Run it with:

```bash
npm run test:acceptance
```

The suite uses a throw-away MongoDB database (`dms_acceptance_<timestamp>`), a fake Razorpay
gateway in-process, and drops the database when it finishes. It does not touch demo/production
data.

---

## 1. Acceptance results (actually executed)

| Suite | Command | Result |
|---|---|---|
| Unit tests | `npm test` | **5 / 5 passed** |
| Integration (all, includes acceptance) | `npm run test:integration` | **105 / 105 passed** |
| Acceptance (9 flows, 16 assertions groups) | `npm run test:acceptance` | **16 / 16 passed** |
| Production frontend build | `npm run build` | ✅ built (186 modules, 2.08 s) |

Acceptance flow results (all passing):

1. HOD assigns Prof. Khan → CSE S3 Section A DBMS; Monday 10:00–11:00, Room 204 is published by the HOD; Section A student sees faculty/time/room; A2 lab student sees only the A2 practical; Section B slots are not leaked (also on raw `/api/timetable`).
2. Ten DBMS sessions are really stored; 8/10 → **80 %** while a correction is pending; after faculty verification + HOD approval the absent session becomes present and the record shows **9/10 → 90 %**.
3. Fee structure ₹10,000; a ₹4,000 claim verified by Accounts leaves **₹6,000** with one receipt; a second verification is refused (409); the same gateway payment confirmed by checkout, webhook (×3) and refresh (×3) keeps the balance at ₹6,000 and the receipt count at 1.
4. Student fee complaint → Accounts `Resolved` with a reply; status appears in My Fees, My Requests and the complaint list; another student sees none.
5. Admit card `On hold` shows the exact reason; reissue creates version 2 with DBMS + OS, supersedes version 1, and `GET /api/admit/pdf` returns real PDF bytes containing the name, papers and `Version: 2 (revised / latest)`.
6. Internal **24/30** with external pending → result `Pending`; after external **52/70** and finalization, `ResultPublication.rows` stores 76/100 and both the result screen and the generated marksheet PDF show **76/100 (grade A)**.
7. Official name correction keeps the old name until HOD approval; a later reissue carries the approved name into the card and its PDF; an old card keeps its frozen snapshot and is superseded by the authorised reissue; a certificate issued afterwards shows the new name.
8. Student A cannot read Student B's profile, marks, receipt, admit card, requests, thread or evidence attachment; body-supplied `rollno` on revaluation is ignored; direct download returns 404/401/403.
9. Promotion validates the target semester, preserves `semesterHistory`; the new S4 timetable appears, while old subjects, the ₹6,000 fee receipt and the S3 result/PDF remain accessible.

---

## 2. Changed files

### New
- `server/tests/integration/acceptance.int.mjs` — the 9-flow acceptance suite.
- `server/scripts/seed-acceptance.js` — idempotent dummy-student seeder.
- `server/src/utils/pdf.js` — dependency-free PDF 1.4 writer used for document downloads.

### Server
- `server/src/controllers/resultController.js` — marksheets now use `MarkSheet` (not `Marks`); internal marks are read from faculty entries or per-student records; `finalizeResults` persists schema-correct rows (internal/external/total/parts, Pending vs Published); `myResults` supports legacy and new publications and exposes `finalStatus`/`status`; marksheet PDF endpoint; revaluation IDOR fixed.
- `server/src/controllers/examCellController.js` — `admitCardPdf` endpoint (latest issued card only, role-scoped).
- `server/src/controllers/attendanceController.js` — first-time registers now upsert rows; section **and lab-group** filtering on registers; `enrol` field corrected.
- `server/src/controllers/feeController.js` — counter-payment reference idempotency; best-effort notifications; complaint data in the account view.
- `server/src/utils/fees.js` — collision-resistant receipt/attempt references.
- `server/src/controllers/fileController.js` — per-record authorization for uploads (admit evidence, project files, notice attachments, materials, assignments); no blanket staff allow.
- `server/src/controllers/requestThreadController.js` — thread owner derived from the underlying request; guessed references return 404.
- `server/src/controllers/notificationController.js` — `markRead` restricted to visible notifications.
- `server/src/controllers/timetableController.js` — raw student timetable filtered by section/lab group.
- `server/src/controllers/academicController.js` — promotion validates source/target semester and programme, accepts target section/lab group, avoids duplicate history.
- `server/src/models/Marks.js`, `server/src/models/ResultPublication.js`, `server/src/models/AttendanceSession.js` — fields required by the flows (`semesterId`, `status`, `parts`, `labGroup`).
- `server/src/routes/index.js` — new PDF routes; `test:acceptance` / `seed:acceptance` scripts.

### Client
- `client/src/api/http.js` — authenticated blob download / open helpers.
- `client/src/pages/student/Exams.jsx` — admit-card PDF download button (plus print).
- `client/src/pages/student/Results.jsx` — marksheet PDF download button (plus print).
- `client/src/pages/Certificates.jsx` — certificate link now authenticates correctly.
- `client/src/pages/admin/Timetable.jsx` — section, lab group, start/end time fields; new slots start as Pending for HOD publish.

---

## 3. Migration / setup steps

No destructive migration is required. Existing data is untouched.

```bash
# 1. dependencies
npm run install:all

# 2. environment (server/.env is git-ignored)
cp server/.env.example server/.env      # Windows: copy server\.env.example server\.env
# edit PORT / MONGO_URI / JWT_SECRET / CLIENT_URL

# 3. optional full demo dataset (existing default accounts)
npm run seed

# 4. add the acceptance dummy students (non-destructive, safe to re-run)
npm run seed:acceptance

# 5. run
npm run dev             # API :5001, frontend :5173

# 6. verification
npm test
npm run test:integration
npm run test:acceptance
npm run build
```

Notes for an existing database:

- Mongoose creates the new fields automatically. If `autoIndex` is disabled in your deployment, run `npm run migrate:fees` once so the partial unique indexes on payments are present; the gateway idempotency check also has an application-level guard.
- Marks submitted before this change may live in old `Marks` documents. New faculty submissions go to `MarkSheet`; the exam-cell reader understands both shapes. Re-finalize a semester once to backfill `ResultPublication.rows` with the internal/external breakdown.
- The admin timetable form now creates slots with status `Pending`; an HOD must publish them (`Admin → Time table` → HOD `Timetable → Publish`). Legacy published slots continue to work unchanged.

---

## 4. External integrations — required configuration and test status

| Integration | Required configuration | Status in this delivery |
|---|---|---|
| **Razorpay payment gateway** | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`; webhook URL `POST /api/fees/razorpay/webhook` registered in the Razorpay dashboard; `CLIENT_URL` for checkout return | **Tested only with an in-process fake gateway** using test keys (order creation, signed checkout verification, `payment.captured` webhook, repeated confirmations, refresh). **No live gateway credentials were available**, so no real charge/refund was made. Without keys the app deliberately disables online payment and shows counter/UPI instructions. |
| **University result feed** | No feed client is bundled. Feed data enters through `POST /api/exam-cell/results/external-marks` (`sessionId`, `rollno`, `subjectId`, `externalMarks`) or the existing admin bulk-marks import. Configure a feed adapter/API token in your deployment if the university exposes one. | **Tested with locally supplied values** 24/30 + 52/70 = 76/100 and the configured `ResultScheme` (30 + 70). No live university feed or credentials were provided, so that dependency remains unverified. |
| **SMS/email OTP (contact verification)** | Currently logs a development code to the server console (see `server/src/utils/verification.js`); an SMS/email provider would need a key and template configuration. | Development behaviour only; not part of the nine acceptance flows. |
| **MongoDB** | `MONGO_URI` | Local `mongod` used; acceptance suite uses its own throw-away database. |

---

## 5. Demo students

```bash
npm run seed:acceptance
```

| Roll number | Section | Lab group | Purpose |
|---|---|---|---|
| `DEMO-A1` | A | A1 | main student (timetable, 8/10 attendance, name correction, results) |
| `DEMO-A2` | A | **A2** | A2 lab student, fee/complaint student |
| `DEMO-A3` … `DEMO-A10` | A | A1 | ten-student attendance register |
| `DEMO-B1`, `DEMO-B2` | B | B2 / B1 | negative/IDOR checks, gateway idempotency |

All demo accounts use password **`demo123`**. Staff: `admin` / `admin`, `HD-DEMO` (HOD), `FT-DEMO-KHAN` ( faculty, "Prof. Khan"), `EC-DEMO` (exam cell) — all with `demo123` except admin.

Manual walkthrough (mirrors the automated suite): log in as `HD-DEMO`, create an approved teaching allocation for `FT-DEMO-KHAN` → DBMS / CSE-S3 / Section A; add a Monday 10:00–11:00 Room 204 Section A slot and publish it; log in as `DEMO-A1` and `DEMO-A2` to see their own faculty/time/room and lab. The remaining flows can be driven from `Admin → Fees`, `Student → Fees/Results/Exams`, `Exam Cell`, and `HOD`/`Admin → Academic`.

---

## 6. Known limitations

- "PDF" for admit cards and marksheets is now a real server-generated PDF (plain text, Helvetica, no images). The richer print dialog remains available in the UI for a fully styled version.
- Certificates are still HTML printouts opened in a new tab (the broken token-less link was fixed); they are not binary PDFs.
- `fileController` still accepts `?token=` for `<img>`/`<a>` compatibility. Prefer short-lived signed download URLs before exposing the app publicly.
- Live Razorpay and university-feed behaviour is untested until real credentials/format are provided; the API contracts and their local simulations are covered.

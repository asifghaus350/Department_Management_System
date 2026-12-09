# Student Enrolment & Record Management (Feature 4)

Admin ab admission import ko commit karne se pehle preview karta hai, roll numbers verify
karta hai, placement karta hai, aur authority-backed transfer/promotion effective date se
apply karta hai — purane records accessible rehte hain.

## Backend (admin-only `/api/admin/enrolments/...`)

| Endpoint | Kya karta hai |
|---|---|
| `POST /preview` | **No DB writes.** valid / duplicate / invalid counts + har rejected row ka `row` number aur reason. Programme, semester, batch aur approved-programme version bhi validate hote hain. |
| `POST /import` | Sirf valid rows import; rollno par duplicate check (retry-safe); rejected rows `ImportBatch` mein row numbers + reasons ke saath; authority audit. |
| `GET /verify/:rollno` | Roll-number format aur existence verification. |
| `GET /` | Enrolment list with section/labGroup/batch/semester/search filters. |
| `PUT /:rollno/placement` | Section, lab group, semester, batch, programme mapping update + audit. |
| `POST /:rollno/transfer` | Approved transfer with **effectiveDate** + authority reference; purana placement `semesterHistory` mein; account Active rehta hai. |
| `POST /promotion-decision` | Designated authority ka decision (from/to semester, effectiveDate, `authorityRef`, `decidedBy`); Approved needs a reference. |
| `POST /promotion-apply` | Admin approved decision ko enrolment par apply karta hai; idempotent per decision reference. |
| `GET /history/:rollno` | Purane semester ki attendance, results, receipts, admit cards, certificates ki counts + history. |
| `GET /profile-corrections` | Official correction: `currentValue`, `proposedValue`, `reason`, `documents`, verified flag. |
| `POST /profile-corrections/:id/verify` | Verification step with verifier + note + audit; uske baad existing `PUT /api/profile-requests/:id/review` se authorised decision aur student status. |

New model: `PromotionDecision` (reference, semesters, effective date, decision,
authorityRef, decidedBy, status, appliedCount, appliedBy/at).
`Student.semesterHistory` mein `effectiveDate`, `decisionRef`, `decidedBy` add hue.
`ProfileChangeRequest` mein `verifiedBy`, `verifiedAt`, `verificationNote` add hue.

## Frontend
- Naya page `client/src/pages/admin/StudentEnrolment.jsx`: Admission import (file → preview
  counts + row reasons → import → corrected-file retry), Verify & placement,
  Transfer & promotion (decision/apply), Profile corrections (verify/approve/reject),
  Record history.
- Menu: `Students & Enrolments → Enrolment & Records`.

## Verification actually run
- `node --test tests/integration/enrolmentRecords.int.mjs` — **7/7 passed**
  (preview counts/reasons, duplicate-safe retry, roll verification, placement audit,
  promotion decision/apply with effective date, transfer, old records accessible,
  profile correction verify → decision → student status).
- `npm test` — **5/5**; `npm run test:integration` — **132/132**; `npm run build` — ✅.

No destructive migration: naye fields optional hain; purane promotion endpoints unchanged hain.

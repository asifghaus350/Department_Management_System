# Fees, Exams & Documents mein Admin ki authority (Feature 6)

College Admin access aur settings delegate karta hai; actual service decisions **Accounts** aur
**Exam Cell** roles se hi hote hain — UI aur direct API dono par.

## Backend

### Designated role middleware
`server/src/middleware/designated.js` → `requireDesignated('accounts'|'examCell'|'faculty')`.
 ye `user.roles` (JWT) check karta hai, `req.actingRole` set karta hai, aur sirf College Admin
 wale login ko **403** deta hai.

### Fees
- `GET/POST /api/admin/authority/fees` — Admin authorised Accounts user ko access deta hai
  (`RoleAssignment` role `accounts`), appointment reference required, permitted settings
  whitelist (`lateFinePerDay`, `maxLateFine`, `feePaymentInfo`) aur allowed actions.
- `GET/PUT /api/accounts/settings` — sirf designated Accounts; whitelist se bahar key → 403.
- `GET /api/accounts/complaints`, `PUT /api/accounts/complaints/:id/route` — queue
  (Accounts/Examination/Technical) + `verificationStatus` + reference number.
- `POST /api/accounts/payments` (manual post), `PUT /api/accounts/payments/:id/verify`,
  `POST /api/accounts/adjustments` (concession/refund), `PUT /api/accounts/adjustments/:id/cancel`
  — existing controllers, naye guarded routes.
- `FeeComplaint` mein `queue`, `verificationStatus`, `routedBy` fields.

### Exams
- `POST /api/admin/authority/exam-sessions` — Admin approved session setup; `approvedBy`
  (authority) aur `enteredBy` (login) record.
- `POST /api/admin/authority/exam-cell-access` — Admin Exam Cell role assignment with appointment ref.
- `POST /api/exam-authority/results/external-marks`, `/results/finalize/:semesterId`,
  `/results/publish/:semesterId`, `/admit/issue`, `/admit/reissue` — sirf designated Exam Cell.
- `PUT /api/faculty-authority/marks/:subjectId` — internal marks sirf assigned Faculty role se.
- `POST /api/student/document-complaints` — student ko turant reference number;
  `GET /api/document-complaints`, `PUT /api/document-complaints/:id/decide` — Exam Cell resolved
  karta hai, verification status record hota hai.
- `DocumentComplaint` model (reference, kind admitCard/result, status, verification).

Purane `/api/fees/...` aur `/api/exam-cell/...` endpoints existing workflows ke liye unchanged hain;
naye designated endpoints strict hain.

## Frontend
- Naya page `client/src/pages/admin/FeesExamsAuthority.jsx` — user ke authorised roles ke hisaab se
  sections dikhata hai (Admin grants, Accounts queue/settings, Exam Cell complaints, Student help).
- Links: Admin `Fees / Exams Authority`, Exam Cell `Docs & Result Authority`, Student `Download Help`.

## Verification actually run
- `node --test tests/integration/serviceAuthority.int.mjs` — **5/5 passed**
  (Admin 403 on Accounts/Exam actions, permitted-settings whitelist, manual payment/verify/
  concession/refund/complaint routing, approved session + Exam Cell finalize + Faculty internal
  marks, document complaint reference/verification).
- `npm test` — **5/5**; `npm run test:integration` — **141/141**; `npm run build` — ✅.

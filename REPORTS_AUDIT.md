# Reports, Exports & Audit History (Feature 8)

## Admin report
`GET /api/admin/reports/college` — college scope se:

- active users (live RoleAssignments)
- pending activations (invitations + password resets)
- enrolment totals (semester wise)
- missing mappings (section / labGroup / batchId / programmeApprovalId)
- import errors (rejected row count + reference + row number + reason)
- expiring role assignments (30 din ke andar, daysLeft ke saath)

Filters (`departmentId`, `semesterId`) screen aur export dono par same scope lagate hain.

## Exports
`GET /api/admin/reports/export?kind=...` CSV. Kinds: `users`, `activations`, `enrolments`,
`missing`, `imports`, `academic`, `financial`.

- `users` → **personal**, `academic` → **academic**, `financial` → **financial** sensitivity.
- In teen ke liye alag `ExportPermission` chahiye (`POST /api/admin/reports/export-permission`,
  `allowedKinds`, `reference`, `grantedBy`). Self-grant block.
- Permission nahi to export 403 aur `sensitive-export-denied` audit entry.
- Har successful export `sensitive-export` ya `report-export` audit entry with reason.

## Audit history
- `GET /api/audit?action=&actor=&from=&to=` — **read-only**, authorized roles
  (admin, hod, dean, examCell, accounts) ke liye. Koi POST/PUT/DELETE route nahi.
- Har entry mein actor, actingRole, decisionBy (authority), entityType/entityId
  (affected record), `at` (time), action aur `comment` (reason) hote hain.
- Log hone wale actions: role change, deactivation, official profile correction, bulk import,
  transfer, sensitive export (aur pehle se invite/verification/promotion/etc.).

## Live session enforcement
`protect` middleware ab har protected request par DB check karta hai:
- account deactivated (`accountStatus: Inactive` / `active: false`) → 403
- saari role assignments expired/revoked → 403
- active role revoked to naye active role par switch; baaki sessions unaffected

Isliye role expire/revoke ke baad purana token bhi agli request par updated access follow karta hai.

## Frontend
- Naya page `client/src/pages/admin/ReportsAudit.jsx` (report cards, filters, exports, audit table).
- Menu: `Reports & Audit → Reports & Audit History`.

## Verification actually run
- `node --test tests/integration/reportsAudit.int.mjs` — **4/4 passed**
  (report counts, permission-gated exports, read-only audit attribution, revoked role enforcement).
- `npm test` — **5/5**; `npm run test:integration` — **157/157**; `npm run build` — ✅.

# College Admin role — actionable dashboard, authorised assignments and audit

This feature sits on top of the existing admin login and the existing Dean / HOD / Faculty /
Student / Accounts / Exam Cell workflows. Nothing was removed or renamed; the previous
Admin menu items are all still reachable, just regrouped.

## What changed

### Backend
- `POST/GET /api/admin/actionable` — one API drives both dashboard counts and the filtered
  action list. Groups: `sectionPending`, `staffInvitations`, `importRejections`,
  `profileCorrections`, `actingExpiring`. Every row carries `decisionAuthority`,
  `decisionBy` and `enteredBy`.
- `PUT /api/admin/enrolments/:rollno/section` — assign section/lab group.
- `POST /api/admin/invitations`, `PUT /api/admin/invitations/:id/decision`,
  `POST /api/invitations/:id/accept` — admin authorises a staff role; the invited account
  must accept it themselves (identifier + role must match the login).
- `PUT /api/admin/imports/:id/resolve` — resolve rejected rows from an existing bulk import;
  the existing students/marks import endpoints now create `ImportBatch` records with the
  rejected rows automatically.
- `POST /api/admin/acting-assignments`, `PUT /api/admin/acting-assignments/:id/decision` —
  acting HOD / Dean / Exam Cell assignment with an explicit expiry and revoke path.
- `GET /api/admin/audit` — every action shows `decisionAuthority` and `enteredBy`.
- Existing `PUT /api/profile-requests/:id/review` now writes an audit entry too, so the
  existing profile-correction workflow also answers "who decided / who entered it".

New models: `StaffInvitation`, `ImportBatch`, `ActingAssignment`. `AuditLog` gained
`decisionBy`, `enteredBy`, `collegeId`; `Admin`, `Student` and the JWT gained `collegeId`,
and `Student` gained `createdBy`. All new fields are optional with legacy defaults, so
existing data keeps working.

### Frontend
- `admin/Dashboard.jsx` — actionable count cards; clicking a count opens
  `/admin/actionable?kind=<group>`.
- `admin/ActionableTasks.jsx` — filtered list plus the authorised action for each group
  (assign section, authorise/revoke invitation, resolve import rows, approve/reject profile
  correction, revoke acting assignment) and forms to create invitations / acting assignments.
- `admin/AdminAudit.jsx` — audit trail with decision authority and system entry columns.
- `Layout.jsx` — Admin menu regrouped into exactly **Dashboard, College Setup, Users & Roles,
  Students & Enrolments, Academic Operations, Notices & Requests, Reports & Audit**.
- `App.jsx` — routes for the new pages.

## Authority vs. entry

| Action | Decision authority | System entry |
|---|---|---|
| Assign section | `authority` body field (default College Admin) | logged-in admin identifier |
| Invite / authorise role | College Admin | logged-in admin identifier |
| Accept invitation | the College Admin who authorised it | invited account identifier |
| Resolve rejected import rows | `authority` body field | logged-in admin identifier |
| Approve/reject profile correction | `authority` body field (or reviewer) | logged-in reviewer identifier |
| Assign / revoke acting role | College Admin | logged-in admin / acting person |

These values are stored in `AuditLog.decisionBy` and `AuditLog.enteredBy` and shown in
`Admin → Reports & Audit → Audit Trail`.

## Verification actually run

- `node --test tests/integration/adminOperations.int.mjs` — **7/7 passed**
  (counts, admin-only access, section assignment + audit, invitation authorise/accept with
  wrong-account denial, import-row resolution + non-admin denial, profile correction audit,
  acting assignment expiry/revoke, audit trail exposure).
- `npm test` — **5/5 passed**
- `npm run test:integration` — **112/112 passed** (previous 105 + 7 new)
- `npm run build` — ✅ built

Setup: no new credentials. After updating, log in with the existing admin account; the
college scope is read from `Admin.collegeId` (default `MAIN`). No migration is required for
existing records.

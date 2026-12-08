# User accounts & role assignments (Feature 3)

Admin ab accounts aur roles ko data level par manage karta hai. Purane login aur role flows
same rehte hain — multi-role support unke upar add hua hai.

## Backend

New models:
- `RoleAssignment` — user, role, scopeType (`college` / `school` / `department` / `self`),
  scopeId, `startDate`, `endDate`, status, `appointmentRef`, `grantedBy`, `delegatedBy`,
  `createdBy`. Dean → school, HOD → department, College Admin → college scope.
- `AdminDelegation` — kis admin ko kaunse roles grant karne ki delegation mili hai
  (`allowedRoles`, `reference`, `grantedBy`, `validUntil`). Default: sirf `student`/`faculty`.

User models (`Admin`, `Student`, `Faculty`, `Hod`, `Dean`, `ExamCell`) mein
`accountStatus` (Active/Suspended/Inactive), `activatedAt`, `createdBy` optional fields.

Admin-only APIs (`/api/admin/users/...`):
- `GET /api/admin/users` — accounts + activation status + saare authorised roles/scopes.
- `POST /api/admin/users`, `POST /api/admin/users/import` — account create/import with a
  role assignment.
- `POST /api/admin/users/invite` — staff invitation (invited user khud accept karta hai).
- `POST /api/admin/users/recovery` — password recovery initiate (admin verification baaki).
- `PUT /api/admin/users/:identifier/status` — activation status.
- `POST /api/admin/users/:identifier/transfer` — **department change, account Active rehta hai**;
  purana assignment band, naya scope/start/end ke saath banaya jata hai.
- `POST /api/admin/users/:identifier/exit` — **institution exit, alag action**; account Inactive,
  saare assignments expire, login block.
- `GET/POST /api/admin/users/roles`, `PUT /api/admin/users/roles/:id/end`.
- `GET/POST /api/admin/users/delegation`.

### Guardrails
- Sensitive roles (`admin`, `dean`, `hod`, `examCell`) ke liye `appointmentRef` (approval
  reference) **zaroori** hai.
- Admin sirf delegated roles grant kar sakta hai; delegation ke bina sirf student/faculty.
- Apne account par role/status/transfer/exit block — backend par 403.
- Har action `AuditLog` mein `decisionBy` (authority) aur `enteredBy`/`actor` (system entry)
  ke saath likha jata hai.

## Multiple roles / active role

- Login ab `user.roles` (authorised assignments) aur `activeRole` return karta hai; JWT mein
  bhi `roles` + `activeRole` hote hain.
- `GET /api/auth/roles` assignment list, `POST /api/auth/active-role` active role switch.
- `requireRole` kisi bhi authorised role se pass karta hai aur `req.actingRole` set karta hai.
- Portal header mein **"Acting as"** dropdown dikhta hai jab user ke paas 1 se zyada role ho.

### Exam Cell acting role
`POST /api/exam-cell/results/finalize/:semesterId` aur `POST /api/results/publish/:semesterId`
par `preferRole('examCell')` hai. Agar employee ke paas College Admin + Exam Cell dono hain,
to result publish ki permission Exam Cell role se check hoti hai aur `AuditLog.actingRole`
mein `examCell` record hota hai (actor usi login ka identifier).

## Frontend
- Naya page `client/src/pages/admin/UserAccounts.jsx` (Accounts, Roles, Invitations,
  Delegation, Recovery tabs) aur menu link **User Accounts & Roles**.
- `Layout.jsx` topbar mein active-role switcher; `AuthContext.switchRole` token + user update karta hai.

## Verification actually run
- `node --test tests/integration/userRoles.int.mjs` — **6/6 passed** (delegation guard,
  self-escalation block, appointment reference, multiple roles + active role switch,
  Exam Cell audit attribution, create/import/recovery/invitation, transfer vs exit).
- `npm test` — **5/5**; `npm run test:integration` — **125/125**; `npm run build` — ✅.

No destructive migration: purane accounts ke liye login par ek synthesized primary role
assignment use hota hai.

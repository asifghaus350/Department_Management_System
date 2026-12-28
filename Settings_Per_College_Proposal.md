# Proposal: Per-College Settings

Status: **Phase A, analysis only. No code has been changed.** Implementation (Phase B) waits for approval of the design and of the decisions in §8.

## 1. Problem

Every setting lives in one document, `Setting { key: 'global' }` ([server/src/models/Setting.js](server/src/models/Setting.js)). It is read through `getSettings()` and written through `updateSettings()` in [server/src/utils/settings.js](server/src/utils/settings.js). Neither function takes a college:

```js
export async function getSettings()          // Setting.findOne({ key: 'global' })
export async function updateSettings(body)   // Setting.findOneAndUpdate({ key: 'global' }, { $set: patch })
```

The consequences:

- When any college's admin saves exam, fee or service settings, the change applies to **every** college. This includes the attendance threshold, register lock days, admit-card rules, enabled student services and the institution name printed on documents.
- When an Accounts officer saves a fee setting, it also changes every college, even though their authority record is per college (`FeeAuthority.collegeId`).
- Every college shares one timetable calendar (holidays, non-working days, breaks), one academic timezone and one term.
- None of these writes leaves an audit entry except the Accounts one, and that one records no previous or updated values.

## 2. Where Settings Are Read

### 2.1 Through `getSettings()`: 45 call sites in 16 files

| File | Calls | Functions | College known at the call? |
|---|---|---|---|
| `controllers/studentServicesController.js` | 8 | enabledServices, myLibrary, returnMyBook, certificateOptions, myPlacements, applyToDrive, myProjects, submitProject | yes (`req.collegeId`) |
| `controllers/examCellController.js` | 7 | admitQueue, issueAdmit, reissueAdmit, admitCardPdf (×2), **reissueCard(card, actor)**, **reissueInternal(card, actor)** | req: yes. The two helpers have no `req`; the card has `rollno` but no `collegeId`, so the student's college must be resolved |
| `controllers/attendanceController.js` | 5 | registerStudents(…, collegeId), studentsForSubject, submitAttendance, attendanceOccurrences, openSession | yes |
| `controllers/attendanceCorrectionController.js` | 4 | studentRequestCorrection (×2), facultyRequestCorrection, facultyVerifyCorrection | yes |
| `controllers/studentExamController.js` | 3 | examOptions, examOverview, submitRegistration | yes |
| `controllers/admitController.js` | 3 | getAdmitSettings, eligibilityList, myAdmitCard | yes |
| `controllers/studentPortalController.js` | 2 | mySubjects, myAttendance | yes |
| `controllers/reportingController.js` | 2 | listReports, exportReportFile | yes |
| `controllers/hodController.js` | 2 | facultyWorkload, facultyWorkloadData(ctx) | yes (`ctx.collegeId`) |
| `controllers/feeController.js` | 2 | buildAccount(rollno, collegeId, …), receipt | yes |
| `controllers/resultController.js` | 1 | resultsPayload(rollno, collegeId) | yes |
| `controllers/reportController.js` | 1 | shortageReport | yes |
| `controllers/deanController.js` | 1 | exportReport | yes |
| `controllers/studentDashboardController.js` | 1 | studentDashboard | yes |
| `services/reportingService.js` | 1 | buildReport(req, …) | yes (`scope.collegeId`) |
| `routes/index.js:278` | 1 | inline `GET /accounts/settings` | yes |

Services that receive `settings` as an argument (for example `attendanceFor`, `evaluateRecords`, `resolveOccurrences`, `computeWorkload`, `isRegisterLocked`, the report builders) need **no change**. They will receive the college's settings from their callers.

### 2.2 Direct model reads (bypassing `getSettings`)

- `services/timetableConflictService.js:146`, `InstitutionalPolicy(collegeId)`, reads `Setting.findOne({ key: 'global' })`. It already receives `collegeId` but ignores it.
- `controllers/serviceAuthorityController.js` imports `Setting`, but writes only through `updateSettings`.

### 2.3 Related dead field

`CollegeProfile.settings.attendanceThreshold` (default 75) is written when a college profile is created (`academicSetupController.js:156`) but **never read**. The real threshold is `Setting.minAttendance`. Today this is misleading.

## 3. Where Settings Are Written

| Endpoint | Guard | Writer | Callers in the client |
|---|---|---|---|
| `GET /api/admit/settings` | `admin` | `getSettings()`, returns the whole document | admin/Exams.jsx, admin/Fees.jsx, admin/Services.jsx |
| `PUT /api/admit/settings` | `admin` | `updateSettings(req.body)`, any key in `EDITABLE`, **no audit** | admin/Exams.jsx (threshold, lock days, admit rules), admin/Fees.jsx (`feePaymentInfo`), admin/Services.jsx (`services`) |
| `GET /api/accounts/settings` | `requireDesignated('accounts')` | `getSettings()` | admin/FeesExamsAuthority.jsx |
| `PUT /api/accounts/settings` | `requireDesignated('accounts')` plus a per-key `FeeAuthority.permittedSettings` check | `updateSettings(patch)`, audited as `accounts-fee-settings`, `entityId: 'global'` | admin/FeesExamsAuthority.jsx |

`PUT /api/hod/permissions` is a different collection (HodPermission), not part of this change.

**No super, platform or "primary" admin role exists.** `isPrimary` in `authController.js` marks a user's primary *role*, not an institution-level administrator. Every `Admin` belongs to exactly one `collegeId`, and the code treats `MAIN` as "a normal isolated college" (`middleware/collegeScope.js`).

## 4. Classification of Each Setting

**Recommendation: every current key can be overridden per college.** No key is truly global today: each one either describes a college's own academic rules, or is a display or limit value a college may reasonably change. The global document becomes the set of **institution defaults** that a college inherits until it overrides a key.

| Group | Keys | Classification | Notes |
|---|---|---|---|
| Attendance rules | minAttendance, attendanceLockDays, odCountsAsPresent, leaveExcludedFromAttendance, attendanceEligibilityStatuses, attendanceRequireFinalization, attendanceAllowDraft, attendanceShortageNotifications | per college | Core of the reported problem |
| Attendance status/time policy (Step 04.7) | attendanceLateEnabled, attendanceExcusedEnabled, attendanceLateWeight, attendanceExcusedPolicy, attendanceOpenBeforeMinutes, attendanceCloseAfterMinutes, attendanceMaxBackdateDays, attendanceCorrectionWindowDays, attendanceStudentCorrections, attendanceRequireCompleteRoster | per college | |
| Admit / exams | admitRequireFees, admitRequireAttendance, admitReleaseDate, examRegistrationEnabled, examTitle | per college | Each college runs its own exam cycle |
| Fees | feePaymentInfo | per college | Bank/UPI/counter details differ per college |
| Identity | institutionName | per college | Printed on admit cards and receipts. `CollegeProfile.name` already exists (see decision D4) |
| Student services | services.{library, placements, projects, certificates, hostel, transport} | per college, **merged per sub-key** | Overriding one service must not reset the others |
| Calendar | timetablePolicy.{holidays, nonWorkingDays, breaks, roomCapacityEnforcement}, academicTermStart, academicTermEnd, academicTimezone | per college, **merged per sub-key** | Holiday lists are replaced as a whole, not merged item by item |
| Workload | workloadWeeklyFullTimeHours, workloadDefaultClassMinutes, workloadDeliveryRequiresConfirmation | per college | |
| Reporting | reportPageSize | default global, overridable | The server still enforces a hard cap of 200 in code |

## 5. Proposed Design

### 5.1 Data model, with no migration

Keep the existing `Setting { key: 'global' }` document unchanged as the **institution defaults**.

Add a small new model, `CollegeSetting`, that stores only what a college has changed:

```js
// server/src/models/CollegeSetting.js
{
  collegeId: { type: String, required: true, unique: true, trim: true },
  overrides: { type: Object, default: {} },   // only keys the college changed
  version:   { type: Number, default: 0 },    // optimistic concurrency for writes
  updatedBy: { type: String, default: '' }
}, { timestamps: true, minimize: false }
```

Why a separate model instead of more `Setting` documents with `key: 'college:<id>'`:

- `Setting` has schema defaults for every field. Upserting a college document would write every default into it, so the college would silently stop inheriting later changes to the defaults. Storing only `overrides` keeps "inherit unless changed" explicit.
- There is no index change on `Setting`, so no migration is needed. The existing documents and all 8 test files that seed `Setting` directly keep working.

**Validation:** before saving, merge `defaults + overrides + patch` and validate it with the existing `Setting` schema (`new Setting(merged).validateSync()`). The current min/max/enum rules therefore apply unchanged, with a single source of truth.

### 5.2 Reading

```js
getSettings(collegeId)            // collegeId required in new code; resolveCollegeId('') -> 'MAIN'
  defaults  = existing global document (same init and upsert logic as today)
  overrides = CollegeSetting.findOne({ collegeId: resolveCollegeId(collegeId) })
  return {
    ...merge(defaults, overrides),  // shallow, except services and timetablePolicy merged per sub-key
    collegeId,
    inheritedKeys: [...],           // keys still coming from the defaults (for the admin UI)
  }
```

- **No overrides means the same result as today.** Rollout is behaviour-neutral until a college saves something. `MAIN` behaves exactly as now.
- There is no caching, as today. This is two indexed `findOne` calls per request. A short in-process cache can be added later if needed.
- During the transition `getSettings()` keeps working without an argument and resolves to `MAIN`, as legacy behaviour. Phase B passes the college at every call site in §2.1 and §2.2. A test (§7) fails if any call site is left without one.

### 5.3 Writing

`updateSettings(collegeId, patch, { actor, expectedVersion })`:

- filters `patch` to `EDITABLE`, validates the merged result, and updates **only that college's** `CollegeSetting` document;
- version-guarded (409 on a stale write);
- returns the merged settings;
- **audited** (`settings-updated`) with `previousValues` and `updatedValues` for the changed keys only, using the same `recordAuthority` path as the rest of the codebase.

The endpoints change as follows:

| Endpoint | New behaviour |
|---|---|
| `GET /api/admit/settings` | merged settings for `req.collegeId`, plus `inheritedKeys` |
| `PUT /api/admit/settings` | writes `req.collegeId`'s overrides only; audited |
| `DELETE /api/admit/settings/:key` (new) | "reset to default": removes one override; audited |
| `GET/PUT /api/accounts/settings` | scoped to the Accounts officer's `FeeAuthority.collegeId`; still limited to `permittedSettings` |
| Global defaults | **not editable through the API** (see decision D1) |

### 5.4 Client changes (small)

- On admin/Exams.jsx, admin/Fees.jsx and admin/Services.jsx, show an "Inherited from institution default" hint next to inherited fields, and a "Reset to default" action for overridden fields. The pages already PUT only the fields they edit, so no other change is needed.
- `useFetch` keys stay as they are. The response shape gains `collegeId` and `inheritedKeys` and keeps every existing field.

## 6. Effort and Risk

**Effort: about 1–1.5 days**, including tests.

| Work | Size |
|---|---|
| `CollegeSetting` model, `getSettings(collegeId)` merge, `updateSettings(collegeId, …)` with validation, version and audit | ~0.25 day |
| Pass the college at 45 call sites, plus `InstitutionalPolicy` and the two exam-cell helpers that need the student's college | ~0.25–0.5 day, mostly mechanical: `getSettings()` → `getSettings(req.collegeId)` |
| Scope the admit/accounts endpoints; add reset-to-default | ~0.1 day |
| Admin UI hints and reset action (3 pages) | ~0.25 day |
| Integration tests | ~0.25 day |

**Risks and how they are handled:**

| Risk | Handling |
|---|---|
| A call site is left reading the defaults, so one college silently ignores its own setting | A test routes a distinctive override (for example `minAttendance: 33`) through each affected feature. In addition, a temporary dev-time warning when `getSettings()` is called without a college, removed once the count is zero |
| Merging nested objects wrongly (an override of one service turns others off) | Explicit per-sub-key merge for `services` and `timetablePolicy`, covered by a test |
| An override fixed today stops following later default changes | Intended. The UI shows "overridden" or "inherited" and offers reset |
| Existing tests seed `Setting` directly and then a test PUTs an override, which hides later direct seeding | Checked: no current test does both for the same key in the same file (§7) |
| Behaviour change for live colleges | None until a college saves. Existing values stay as the defaults for everyone |

## 7. Tests

### 7.1 Existing tests: expected to keep passing unchanged

- **Seed or update the global document directly** (8 files): `academicStep047`, `acceptance`, `attendanceStep047`, `crossRoleConnectivity`, `exams`, `resultResponse`, `services`, `timetableConflicts`. With no college overrides, the defaults are exactly what they seed.
- **Write through the API and read back within the same college** (4 files): `fees` and `feesAdmit` (`PUT /api/admit/settings`), `reportsAudit` and `serviceAuthority` (`/api/accounts/settings`). The override applies to the writer's college, which is the college those tests read from.
- `services.int.mjs:187` and `timetableConflicts.int.mjs:300` update the global document directly and nothing PUTs those keys first, so they are unaffected.
- **To verify in Phase B:** `serviceAuthority` and `reportsAudit` assert values read back after an Accounts PUT. They should pass because the officer and the reader share a college. Any failure would point to a college mismatch in the fixture, not a reason to weaken the test.

### 7.2 New tests (`server/tests/integration/collegeSettings.int.mjs`, isolated database)

1. COL-B admin sets `minAttendance: 50`. MAIN's student attendance, shortage report and admit eligibility still use the default (75), and COL-B's use 50.
2. COL-B disables `services.library`. COL-B students lose library access, MAIN students keep it, and COL-B's other services are unchanged (sub-key merge).
3. COL-B sets `timetablePolicy.holidays`. Only COL-B's occurrences and conflict checks see the holiday.
4. COL-B sets `attendanceLateEnabled: true`. Only COL-B's roster offers Late.
5. An Accounts officer of COL-B changes `feePaymentInfo`. MAIN's is unchanged.
6. Reset to default removes the override, and the value follows the defaults again.
7. A stale `expectedVersion` returns 409. An invalid value (for example `minAttendance: 120`) returns 400 and nothing is saved.
8. Each write creates an audit entry with previous and updated values and no secrets.
9. No college context resolves to MAIN, never to another college.

Phase B then runs `npm --prefix server run test:integration` twice and `npm --prefix client run build`.

## 8. Decisions Needed Before Phase B

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D1** | Who may edit the **institution defaults**? | (a) Nobody through the API: defaults change only through a deployment or operations script. (b) MAIN's admin edits the defaults. (c) Add a new platform-admin role first | **(a)**. No platform role exists. (b) would let one college change other colleges' inherited values, which is the same class of problem as today. (c) is a bigger, separate change |
| **D2** | Should a college be able to override **every** key? | (a) Yes, all `EDITABLE` keys. (b) Lock some keys (for example `reportPageSize`, `academicTimezone`) to the defaults | **(a)**, with `reportPageSize` still capped in code |
| **D3** | Should "reset to default" exist? | yes / no | **Yes**. Otherwise an overridden key can never follow the defaults again |
| **D4** | `institutionName` vs `CollegeProfile.name` | (a) Keep `institutionName` as an overridable setting. (b) Use `CollegeProfile.name` when present and fall back to the setting | **(b)**. The college already has an authoritative name |
| **D5** | The dead `CollegeProfile.settings.attendanceThreshold` | (a) Remove it from new profiles and ignore it. (b) Treat it as the college's `minAttendance` override (one-time copy) | **(a)**. Copying silent, never-used values (all 75) into live overrides would create overrides nobody chose |

## 9. Out of Scope

- Per-department or per-programme settings.
- A platform-admin role (decision D1, option c).
- Changing what any setting means. Only where it is stored and who may change it is in scope.

# College & Academic Setup (Feature 2)

Admin ab apne college ki poori setup hierarchy manage kar sakta hai — existing School,
Course, Semester aur AcademicSession records reuse kiye gaye hain; kuch bhi rename/delete
nahi hua.

## Hierarchy supported

```
College profile
└── School (e.g. School of Engineering)
    └── Department / Course (e.g. CSE)
        └── Approved programme + syllabus version (B.Tech CSE, effective 2025-26)
            └── Batch 2025-29
                ├── Semester 3 (existing /api/semesters)
                ├── Section A / Section B
                └── Lab group A1 / A2
                    └── Rooms & Labs (Room 204 etc.)
```

Subject catalogue: `subjectId` (approved code), `name`, `credits`, `type`
(Theory/Lab/Elective/Project), `syllabusVersion`, `effectiveTerm`, `approvedBy`,
`approvedAt`. Revised syllabus = **new subject id/version**; purana version automatically
`Archived` ho jata hai (`previousVersionId` par).

## Backend

New admin-only endpoints (sab `requireRole('admin')`):

| Endpoint | Purpose |
|---|---|
| `GET/PUT /api/admin/setup/college` | College profile |
| `GET /api/admin/setup/overview` | Counts + example path |
| `GET/POST /api/admin/setup/:type` | List / create for `schools`, `departments`, `programmes`, `batches`, `sections`, `labGroups`, `rooms`, `subjects` |
| `PUT /api/admin/setup/:type/:id/archive` | Archive (never delete history) |
| `DELETE /api/admin/setup/:type/:id` | Hard delete — **sirf tab jab usageCount = 0** |
| `GET /api/admin/setup/snapshot?batchId=2025-29` | Purane batch ka approved programme, syllabus version, subjects aur linked marksheet/attendance/result counts |

Har write action `AuditLog` mein `decisionBy` (authority) aur `enteredBy` (login) ke saath
likha jata hai.

### Historical linkage
`Subject` par `batchId`, `programmeApprovalId`, `syllabusVersion` stored hain. Jab bhi naya
marksheet (`saveMarkSheet`), attendance (`submitAttendance`) ya final result
(`finalizeResults`) banta hai, yahi snapshot us record par copy ho jata hai. Isliye purane
batch ki marksheet/attendance usi syllabus aur enrolment se linked rehti hain — chahe subject
later archive ya revise ho jaye.

### Archive behaviour
- Har list row ke saath `usageCount` aur `archived` flag aata hai.
- Section / subject / programme / batch / room ke reference count kiye jate hain
  (Student, Timetable, Attendance, MarkSheet, Marks, ResultPublication, Exam, AdmitCard, etc.).
- `usageCount > 0` par DELETE **409** deta hai; Archive allowed hai aur records preserve hote hain.
- `usageCount = 0` par DELETE allowed.

## Frontend

- Naya page: `client/src/pages/admin/CollegeSetup.jsx` — tabs:
  College profile, Overview, Schools, Departments, Programmes/Syllabus, Batches,
  Sections, Lab groups, Rooms & labs, Subject catalogue, Historical snapshot.
- Admin menu `College Setup` group mein **College & Academic Setup** link add kiya.
- Har setup table mein create form, status, usage count, Archive aur (unused par) Delete button.

## New / extended models

New: `CollegeProfile`, `ProgrammeApproval`, `Batch`, `AcademicSection`, `LabGroup`, `AcademicRoom`.
Extended (optional fields, legacy-safe defaults): `School`, `Course`, `Subject`, `Student`,
`MarkSheet`, `Attendance`, `Marks`, `ResultPublication`.

No destructive migration required.

## Verification actually run

- `node --test tests/integration/collegeSetup.int.mjs` — **7/7 passed**
  (profile, effective-term programme, batch→section→lab hierarchy, subject catalogue,
  snapshot copy into marksheet/attendance/result, archive-on-use + delete guard, revised syllabus).
- `npm test` — **5/5**
- `npm run test:integration` — **119/119** (105 pehle + 7 College Admin + 7 setup)
- `npm run build` — ✅ built (189 modules)

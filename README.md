# Department Management System (MERN)

A modern full-stack rewrite of the legacy Java JSP/Servlet + MySQL project.

| Layer | Technology |
|---|---|
| Database | **MongoDB** with Mongoose ODM |
| Backend | **Express.js** REST API, JWT auth, bcrypt passwords, role guards |
| Realtime | **Socket.IO v4** (same-origin `/socket.io` path; authenticated, URL-scoped query subscriptions) |
| Frontend | **React 18** + Vite + React Router + Axios |
| Runtime | **Node.js** 18+ (tested on Node 24) |

---

## Features

### Role-based portal

| Role | Capabilities |
|---|---|
| **Admin** | Full control: dashboard, students & faculty (department-wise grouped), courses/subjects with course types, timetable, fees, exams, results, announcements, appoint HODs & Deans, academic setup, attendance corrections, reports |
| **Dean** | University-wide dashboard, department overview with per-department stats, leave/OD approvals, reports, events, announcements |
| **HOD** | Department-scoped dashboard and people directory, leave/OD approvals, attendance reports (CSV export), events, announcements |
| **Faculty** | Profile, allotted subjects, timetable, two-step attendance marking, assignment creation with per-student fan-out, leave/OD requests, events |
| **Student** | Profile, subject-wise attendance, weekly timetable, announcements, today's faculty, assignments (answer + completion), exam schedule, leave/OD requests, events |

### Professional workflows

- **Role hierarchy** — Dean → HOD → Faculty/Student. The JWT carries a `departmentId` so HODs only see their own department.
- **Admin-provisioned accounts** - students and faculty accounts are created by the admin from official records; there is no public self sign-up.
- **Leave / OD workflow** — students and faculty submit requests; HODs and Deans approve or reject them.
- **Notifications** — top-bar bell with unread badge, role/department targeting, mark-as-read, popover closes on outside click or route change.
- **Academic calendar** — role-targeted events with date, time and venue; managed by leadership.
- **Reports** — filterable attendance records with summary counts and CSV export.
- **Admin attendance control** — admin/HOD can correct or delete attendance recorded by faculty.
- **Academic sessions & promotion** — sessions like `2025-26` / `2026-27`; at year end students can be promoted from one semester/class to the next with a new session.
- **School support** — courses can be typed as `B.Tech`, `M.Tech`, `PhD`, `Diploma`, `School` or `Other`. School courses use sessions/classes (e.g. Class 5–A) instead of semesters, with section and class-wise roll numbers and percentage/grade based marks.
- **Bulk import** — students and marks can be uploaded in bulk from Excel (`.xlsx`) or CSV (`.csv`) from the Academic Setup page; marks flow into the existing mark sheets and results.
- **Profile photo upload** — every role can upload a real image (max 5 MB) from the Profile page, or paste an image URL.
- **Assignment file submission** — students can attach a PDF/DOC/image/ZIP to an assignment; the file is stored, marked submitted and linked from the assignment card.
- **Notes / study material** — faculty upload notes, PDFs or reference files; students browse and download them by subject, HOD sees department-wide material.
- **Student feedback** — students rate faculty (teaching, clarity, punctuality, communication) and add comments; faculty/HOD see aggregated rating summaries.
- **HOD department result dashboard** — pass %, average marks, subject-wise performance, top students and at-risk students for the department.
- **Certificate requests** — students request Bonafide / TC / Migration / Character certificates; HOD/admin review, approve and issue them, with a printable certificate.
- **Library module** — book catalogue with copies/availability, admin issues and returns books, students see the catalogue and their borrowed books; overdue fines calculated automatically.
- **Hostel module** — rooms with capacity/occupants, allocation and de-allocation, student complaints with resolution workflow.
- **Transport module** — buses and routes, students/faculty apply for passes, admin activates/expires passes.
- **Forgot password (admin reset)** — no email or OTP: a user submits a verified request with ID and reason, the admin resets the password manually from the Password Resets page.
- **Automated testing** — `npm test` runs unit tests (Node test runner) and `npm run test:api` runs an integration smoke test against a running API; GitHub Actions runs the unit tests on every push.
- **HOD governance module** — department-scoped control answering three questions: who teaches whom, which class work is pending, and what needs approval. Includes teaching allocation with approval and start dates, timetable/lab review with clash detection, attendance register reminders and correction approvals, marksheet verification/return and internal-result publishing, and notices targeted at a department, batch or section.
- **Dean of School module** — school-scoped layer above HODs: departments mapped to a school, configurable view/review/approve/forward/publish/export permissions, dashboard with a "Mere decision ka intezar" queue and weighted department summary, department detail view, cross-department faculty sharing, shared lab bookings with clash checks, result approvals separate from publication, targeted notices, reports and a complete audit trail. HOD requests flow into the Dean's queue and decisions/history are visible to both HODs.
- **Faculty My Subjects** — approved allocations with batch/section and today's classes linked directly to the attendance register; faculty can raise attendance corrections with reasons.
- **Profile settings** — editable contact details for every role.

### Student dashboard UI

- Greeting with current date and a profile hero card
- Quick stats: average attendance, pending assignments, upcoming exams, classes today
- Color-coded attendance rings (green ≥ 75%, amber ≥ 40%, red < 40%) with progress bars
- Subjects without sessions are shown as a small note instead of empty 0% cards
- Weekly timetable with day pills, "Today" badge and full subject names
- Announcements, today's faculty (with subject chips), upcoming events and next exams

---

## Getting started

### 1. Install dependencies
```bash
npm run install:all
```

### 2. Configure environment
Copy `server/.env.example` to `server/.env` and adjust if needed:

```env
PORT=5001
MONGO_URI=mongodb://127.0.0.1:27017/dms
JWT_SECRET=some-long-random-secret
JWT_EXPIRES=7d
CLIENT_URL=http://localhost:5173
```

> `server/.env` is git-ignored — secrets never reach GitHub. If ports `5000`/`5173` are busy on your machine, change `PORT` here and the proxy target in `client/vite.config.js`.

### 3. Seed demo data (optional but recommended)
```bash
npm run seed
```

| Role | Username | Password |
|---|---|---|
| Admin | `admin` | `admin123` |
| Dean | `DN1` | `dean123` |
| HOD | `HD1` | `hod123` |
| Student | `2023CS001` | `student123` |
| Faculty | `FT1` | `faculty123` |

Accounts are created by the admin from the **Admin > Students** and **Admin > Faculty** pages. Self-registration is disabled.

### 4. Run
```bash
npm run dev
```

- Frontend: http://localhost:5173
- API health: http://localhost:5001/api/health

For production: `npm run build`, then `npm start` (serve `client/dist` with your static host / nginx).

### Real-time updates (Socket.IO)

The server attaches Socket.IO to the same HTTP listener at path `/socket.io` (`server/src/realtime/index.js`). In development, the Vite proxy forwards `/socket.io` (including WebSocket upgrades) to `http://localhost:5001` (`client/vite.config.js`). For production, serve `/socket.io` from the Node server (or reverse-proxy it) so the client can connect on the same origin. Clients connect with the default path.


---

## School mapping & Dean setup

Existing departments are linked to a school with a non-destructive migration (no data is deleted):

```bash
npm --prefix server run seed                 # fresh demo (recreates everything)
# OR, on an existing database:
node server/scripts/migrate-school-mapping.js
```

The migration creates `School of Engineering` (`ENG`), maps `CS`, `EC` and `MECH` to it, assigns `schoolId` to their HODs/faculty/students, and creates the default `DeanPermission` record. Edit the `engineeringDepartments` array in that script to map more departments. To assign a Dean, create a user with role `dean` and set `schoolId` to the target school (seed example: `DN1` / `dean123` → `ENG`). Permissions are stored per school in `DeanPermission`; `finalResult` stays denied to Deans by design.

## Project structure

```
server/
  src/
    config/       database connection
    controllers/  request handlers per domain (18 Mongoose models)
    middleware/   JWT auth, role guards, department scoping
    models/       Mongoose schemas
    routes/       API routes
  scripts/seed.js demo data
client/
  src/
    api/          axios client + useFetch hook
    components/   layout, UI kit, timetable grid, notification bell
    context/      auth state
    pages/        admin (incl. Academic setup + Attendance control) / dean / hod / faculty / student + shared pages
    styles/       global CSS (light + dark theme)
```

---

## API overview

All endpoints are under `/api`.

**Public:** `POST /api/auth/login`

Everything else requires `Authorization: Bearer <token>`.

- `/auth` — login, current user, change password
- `/profile` — view/update own profile
- `/dashboard/admin|student|faculty|hod|dean` — aggregated role dashboards
- `/courses`, `/semesters`, `/subjects`, `/exams` — catalog (admin writes)
- `/students`, `/faculty` — people (admin writes; HOD/Dean read)
- `/allotments` — faculty–subject mapping
- `/timetable` — class schedule (`/timetable/faculty` for faculty)
- `/announcements` — notices
- `/attendance` — student list for a subject, save attendance, own records
- `/assignments` — student submissions; `/assignments/master` for faculty
- `/notifications`, `/events` — targeted notices and academic calendar
- `/leave-requests`, `/reports/attendance` — approval workflow and reports
- `/departments`, `/hods`, `/deans` — university leadership and structure
- `/academic-sessions`, `/students/promotion-preview`, `/students/promote` — sessions and promotion (admin)
- `/students/bulk`, `/marks/bulk` — Excel/CSV bulk import (admin)
- `/attendance/all`, `PUT|DELETE /attendance/:id` — admin/HOD attendance corrections
- `POST /api/profile/photo` — multipart image upload (field `photo`)
- `POST /api/assignments/:id/submit` — multipart assignment file (field `file`, student only)
- `/materials` — faculty upload/download notes and study material (multipart field `file`)
- `/feedback`, `/feedback/summary`, `/feedback/faculty-list` — feedback submission and ratings
- `/results/department` — HOD result dashboard
- `/certificates`, `PUT /certificates/:id/review`, `GET /certificates/:id/print` — certificate workflow
- `/dean/dashboard`, `/dean/departments`, `/dean/academics`, `/dean/shared-requests`, `/dean/requests`, `/dean/bookings`, `/dean/results`, `/dean/notices`, `/dean/reports/export`, `/dean/audit`, `/dean/permissions` — Dean of School (school-scoped)
- `/hod/overview`, `/hod/allocations`, `/hod/timetable`, `/hod/attendance`, `/hod/corrections`, `/hod/marks`, `/hod/notices`, `/hod/requests` — HOD governance (HOD only)
- `/faculty/allocations`, `/faculty/corrections` — faculty subjects and correction requests
- `/library/books`, `/library/issue`, `/library/return/:id`, `/library/issues` — library
- `/hostel/rooms`, `/hostel/allocate`, `/hostel/deallocate/:id`, `/hostel/complaints` — hostel
- `/transport/buses`, `/transport/passes` — transport
- `POST /auth/reset-request` (public), `GET/PUT /auth/reset-requests` (admin) — password reset workflow

---

## Verification

- Production build: ✅ `npm run build`
- Core API smoke tests: **27/27 passed**
- Roles / workflows API tests: **35/35 passed**
- Registration API tests: **9/9 passed**
- Academic setup / bulk import / attendance control tests: **14/14 passed**
- Profile photo & assignment file upload tests: **8/8 passed**
- Materials / feedback / certificates / HOD results tests: **15/15 passed**
- Unit tests (`npm test`): **5/5 passed**
- API integration smoke (`npm run test:api`): **40/40 passed**
- HOD governance workflow tests: **19/19 passed**
- Dean end-to-end scenario (cross-department request → ECE HOD recommendation → Dean approval → faculty class; access denial, lab clash, resubmission, Finance-forward): **20/20 passed**
- Browser checks: all role dashboards and pages render with zero console errors; signup → login → dashboard verified for both student and faculty.
- End-to-end acceptance suites: **16/16** (`npm run test:acceptance`) + **6/6** (feature 9) + **12/12** (Issue 03 material) + **5/5** (Issue 04 Dean allocation → marks); all integration tests **204/204 passed**; unit tests **12/12 passed**. See [ISSUE_03_FIX_REPORT.md](ISSUE_03_FIX_REPORT.md) and [ISSUE_04_FIX_REPORT.md](ISSUE_04_FIX_REPORT.md). See [FINAL_ACCEPTANCE_REPORT.md](FINAL_ACCEPTANCE_REPORT.md), [ACCEPTANCE.md](ACCEPTANCE.md), [CROSS_ROLE_CHECK.md](CROSS_ROLE_CHECK.md), [COLLEGE_ADMIN.md](COLLEGE_ADMIN.md), [ACADEMIC_SETUP.md](ACADEMIC_SETUP.md), [USER_ACCOUNTS.md](USER_ACCOUNTS.md), [ENROLMENT_RECORDS.md](ENROLMENT_RECORDS.md), [ACADEMIC_OPERATIONS.md](ACADEMIC_OPERATIONS.md), [SERVICE_AUTHORITY.md](SERVICE_AUTHORITY.md), [NOTICES_SUPPORT.md](NOTICES_SUPPORT.md) and [REPORTS_AUDIT.md](REPORTS_AUDIT.md).

---

## Notes

- Passwords are stored as bcrypt hashes; no credentials are hardcoded in the source (the legacy `root` / MySQL password is gone).
- Uploaded files are stored in `server/uploads/` and served at `/uploads/...`; the folder is git-ignored. Max sizes: 5 MB for photos, 15 MB for assignment files.
- Original JSP/Servlet code was intentionally removed in favour of the MERN implementation.
- The database is seeded with realistic demo data (courses, semesters, subjects, faculty, students, attendance, assignments, exams, events, notices and leave requests).

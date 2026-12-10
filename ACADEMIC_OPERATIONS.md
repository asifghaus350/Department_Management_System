# HOD / Dean / Faculty ke saath Academic Operations (Feature 5)

Admin class lists aur rooms maintain karta hai, approved subjects enter karta hai aur timetable
ki **draft** entry karta hai. Faculty assignment ka academic decision HOD workflow se aata hai;
agar Admin approved allocation enter kare to record par **Approved by** aur **Entered by** dono
dikhte hain.

## Backend

New admin-only endpoints (`/api/admin/academic/...`):

| Endpoint | Purpose |
|---|---|
| `GET /class-list?semesterId=&section=&labGroup=` | Enrolled students + section/lab-group counts |
| `GET/POST /rooms` | Rooms/labs maintain (same `AcademicRoom` catalogue timetable clash check mein use hota hai) |
| `GET /subjects` | Approved subject catalogue: code, naam, credits, theory/lab type, syllabus version, effective term, approved by |
| `GET/POST /allocations` | HOD-approved allocations overview; Admin approved allocation entry with `approvedBy` (authority) aur `enteredBy` (login) |
| `POST/PUT /timetable/draft` | Clash-checked draft save; status `Pending`, publish nahi hota |
| `GET /shared-requests` | Existing HOD → Dean `SharedFacultyRequest` aur `LabBooking` ka read-only view |

### Clash rules (save aur publish dono par)
`server/src/utils/clash.js` ek hi source hai:
- same **teacher** (approved TeachingAllocation se resolve),
- same **room**,
- same **section** (ya lab group)

...agar time overlap kare to `409` aur clash details. HOD publish endpoint ab isi utility ko
use karta hai — isliye draft aur publish ke rules same hain.

### Same record, dono portals
Published `Timetable` record hi student (`/api/student/timetable`, `buildSchedule`) aur faculty
(`/api/timetable/faculty`) dono dikhaate hain. Faculty query ab `FacultySubject` **aur**
approved `TeachingAllocation` dono se subjects leti hai.

### Shared faculty / lab
Koi naya decision endpoint nahi — requests existing HOD/Dean workflow (`SharedFacultyRequest`,
`LabBooking`) mein rehte hain; Admin sirf dekh sakta hai.

## Frontend
- Naya page `client/src/pages/admin/AdminAcademicOps.jsx` (Class lists, Rooms & labs,
  Approved subjects, Allocations, Timetable drafts, Shared requests).
- Menu: `Academic Operations → Academic Operations`.

## Verification actually run
- `node --test tests/integration/adminAcademicOps.int.mjs` — **4/4 passed**
  (class list + room + catalogue, Approved by vs Entered by, clash refusal aur HOD publish
  se student/faculty portal par ek hi record, shared workflow unchanged).
- `npm test` — **5/5**; `npm run test:integration` — **136/136**; `npm run build` — ✅.

Purane timetable/allocation test cases sab pass — koi behaviour change nahi.

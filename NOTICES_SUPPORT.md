# Notices & Support Requests (Feature 7)

## Notices
Admin `POST /api/admin/notices` se college-wide ya scoped notice publish karta hai:
`audienceScope` = `all`, `staff`, `school`, `department`, `programme`, `batch`, `section`, `subject`
+ `schoolId/departmentId/programmeId/batch/section/subjectId`, `publishDate`, `expiresAt`,
`sender`, aur multipart `file` attachment (ya `attachmentUrl`).
`audienceFilter` ab `staff` scope bhi handle karta hai — student ko staff notice nahi dikhti,
expired notices kisi ko nahi dikhti.

## Support queue
New model `SupportRequest` existing requests ke upar workflow metadata rakhta hai (source record
hi source of truth hai). `POST /api/support/sync` pending requests ko track karta hai.

Default routing:
| Request kind | Owner |
|---|---|
| Profile correction | Department Office |
| Fee complaint | Accounts |
| Admit-card issue | Exam Cell |
| Marks review | Faculty/HOD |

- `GET /api/support/queue` — reference number, request type, current owner, **pending duration**,
  status, `open` flag. Admin only.
- `POST /api/support/:id/assign` aur `/forward` — Admin assign/forward karta hai.
- **Forward karne ke baad request `Forwarded` status mein open rehti hai** — sirf responsible
  office ke decision par close hoti hai.
- `POST /api/support/:id/decide` — sirf `currentOwner` ka authorized role decide kar sakta hai
  (Accounts / Exam Cell / HOD / Faculty). Decision support request aur source dono par likha jata hai.
- `GET /api/support/mine` — student ko apne requests ka status aur final response dikhta hai.

## Frontend
- Naya page `client/src/pages/admin/NoticesSupport.jsx` (Notices, Support queue, My support).
- Admin menu `Notices & Requests → Notices & Support Queue`; Student menu `Support Requests`.

## Verification actually run
- `node --test tests/integration/noticesSupport.int.mjs` — **5/5 passed**
  (notice audience/publish/expiry/sender, 4 routing rules, forward-stays-open,
  responsible-office decision, student final response).
- `npm test` — **5/5**; `npm run test:integration` — **153/153**; `npm run build` — ✅.

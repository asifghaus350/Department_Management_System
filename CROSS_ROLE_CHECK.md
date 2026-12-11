# Cross-role connectivity check

Haan — saare roles ek hi database aur shared records ke through connected hain. Yeh verify
karne ke liye `server/tests/integration/crossRoleConnectivity.int.mjs` banaya aur chalaya gaya.

## Kitne checks kiye gaye (7/7 pass ✅)

| # | Chain | Result |
|---|---|---|
| 1 | Login redirect | Admin → `/admin`, Dean → `/dean`, HOD → `/hod`, Faculty → `/faculty`, Exam Cell → `/exam-cell`, Student → `/student` — sab sahi |
| 2 | HOD → Faculty → Student | HOD ki approved allocation faculty ke `marks/subjects` mein; faculty ki attendance student ke portal mein; student correction faculty verify ke baad student percentage 50% → 100% |
| 3 | Faculty → Student | Faculty ka published study material aur assignment student ke portal mein dikha |
| 4 | Admin → HOD → Faculty + Student | Admin ka draft slot HOD publish ke baad **ek hi Timetable record** student aur faculty dono portals par (same `slotId`) |
| 5 | Student → Exam Cell → Faculty → Student | Student exam form → Exam Cell approve + admit issue → student admit; faculty internal 24 + Exam Cell external 52 → finalize → student result **76/100** |
| 6 | Accounts → Student → Admin | Accounts payment verify → student balance ₹6,000; Admin fee status mein collection reflect |
| 7 | HOD → receiving HOD → Dean → Faculty | Shared faculty request HOD → doosre HOD recommend → Dean approve → TeachingAllocation ban gaya jo faculty ko dikha |

## Important note
Yeh "redirect" se zyada **data connectivity** hai: har role apna action ek shared Mongo record par
karta hai aur doosra role usi record ko apne portal mein dikhat hai. Login ke baad redirect
sirf role ka home page decide karta hai; role switch multi-role login mein header se hota hai.

## Verification actually run
- `node --test tests/integration/crossRoleConnectivity.int.mjs` — **7/7 passed**
- `npm test` — **5/5**
- `npm run test:integration` — **148/148**
- `npm run build` — ✅

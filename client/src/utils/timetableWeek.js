// Date helpers for the timetable PDF download. Kept free of React and the
// browser so they can be tested with the Node test runner.

const pad = (n) => String(n).padStart(2, '0');

export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// A real calendar date in YYYY-MM-DD form. 2027-02-30 is rejected rather
// than rolled over to 2 March.
export function isValidYmd(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

// Monday to Sunday of the week that contains `now`, in local time.
export function currentWeekRange(now = new Date()) {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { from: ymd(monday), to: ymd(sunday) };
}

// The range to export. With no dates the caller gets the current week, which
// is what pages without week navigation want. Dates that are given must both
// be present and valid, and in order; otherwise an error is returned instead
// of silently downloading some other week.
export function resolveTimetableRange({ from, to } = {}, now = new Date()) {
  if (!from && !to) return { ...currentWeekRange(now) };
  if (!from || !to) return { error: 'Both the start and end date of the week are needed.' };
  if (!isValidYmd(from) || !isValidYmd(to)) return { error: 'The selected week has an invalid date.' };
  if (from > to) return { error: 'The selected week ends before it starts.' };
  return { from, to };
}

export const timetablePdfFileName = ({ from, to }) => `timetable-${from}-to-${to}.pdf`;

// Query string for the export endpoint. The resolved range always wins over
// any from/to in the extra filters, so one value of each is sent.
export function timetableExportQuery({ from, to }, filters = {}) {
  const params = new URLSearchParams({ format: 'pdf', from, to });
  Object.entries(filters).forEach(([k, v]) => {
    if (k === 'from' || k === 'to' || k === 'format') return;
    if (v) params.set(k, v);
  });
  return params.toString();
}

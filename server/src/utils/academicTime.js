// The end of a deadline day in the college's time zone (B18).
//
// Deadlines are mostly saved from a date input ("2027-01-10" → UTC midnight)
// and mean "until the end of that day" where the college is. Using the server's
// own clock (setHours) closed them at 05:29 IST the next day on a UTC server.
// The configured Settings.academicTimezone is remembered here every time the
// settings are read (utils/settings.js), so synchronous helpers (fee
// instalments, assignment windows) can use it without another query. With no
// time zone configured the server's local day is used, as before.
let rememberedTimezone = '';

export function rememberAcademicTimezone(timezone) {
  rememberedTimezone = typeof timezone === 'string' ? timezone : '';
}

export function academicTimezone() {
  return rememberedTimezone;
}

// Offset (ms) of `timezone` from UTC at `instant`; null for an invalid zone.
function offsetAt(instant, timezone) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
    const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    return wall - Math.floor(instant / 1000) * 1000;
  } catch {
    return null;
  }
}

/** Epoch ms of 23:59:59.999 on the deadline's day in the college time zone. */
export function endOfAcademicDay(value, timezone = rememberedTimezone) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return NaN;
  if (!timezone) return new Date(date).setHours(23, 59, 59, 999);
  // A date-only value is the calendar day it names; a value with a time of
  // day belongs to the day it falls on in the college time zone.
  const dateOnly = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
  let y; let m; let d;
  if (dateOnly) {
    y = date.getUTCFullYear(); m = date.getUTCMonth(); d = date.getUTCDate();
  } else {
    const offset = offsetAt(date.getTime(), timezone);
    if (offset === null) return new Date(date).setHours(23, 59, 59, 999);
    const local = new Date(date.getTime() + offset);
    y = local.getUTCFullYear(); m = local.getUTCMonth(); d = local.getUTCDate();
  }
  const guess = Date.UTC(y, m, d, 23, 59, 59, 999);
  const offset = offsetAt(guess, timezone);
  return offset === null ? new Date(date).setHours(23, 59, 59, 999) : guess - offset;
}

/** Today's calendar date (YYYY-MM-DD) in the college time zone. */
export function academicToday(timezone = rememberedTimezone, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const local = () => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (!timezone) return local();
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now).map((p) => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch {
    return local();
  }
}

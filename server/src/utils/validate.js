// Small input checks shared by controllers.

// Text typed by a user, made safe to use inside a MongoDB $regex.
export const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// True when y-m-d is a real calendar day (2027-02-30 is not).
export function isRealYmd(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
  if (!match) return false;
  const [y, m, d] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

// Parses a date sent by a client. A value that starts with YYYY-MM-DD must be
// a real calendar day; JavaScript would otherwise roll 2027-02-30 over to
// 2 March. Returns null for anything that is not a valid date.
export function parseStrictDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text) && !isRealYmd(text)) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

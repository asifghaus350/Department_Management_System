// Safe CSV writer (RFC 4180 quoting, UTF-8 BOM, formula-injection defence).
// String cells that a spreadsheet would evaluate as a formula are prefixed
// with an apostrophe; leading-zero identifiers remain text because every CSV
// cell is quoted and never coerced to a number.
const FORMULA_PREFIX = /^[\t\r\n ]*[=+\-@]/;
const CONTROL_PREFIX = /^[\t\r\n]/;

export function safeCsvText(value) {
  const text = String(value ?? '');
  if (!text) return '';
  if (FORMULA_PREFIX.test(text) || CONTROL_PREFIX.test(text)) return `'${text}`;
  return text;
}

export function csvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const rawText = String(value);
  // Leading-zero identifiers such as "00123" stay exactly as supplied.
  const text = rawText === '' ? '' : safeCsvText(rawText);
  return `"${text.replace(/"/g, '""')}"`;
}

export function normalizeColumns(columns = [], rows = []) {
  if (columns.length) return columns.map((c) => ({ key: c.key, label: c.label ?? c.key }));
  const keys = rows.length ? Object.keys(rows[0]) : [];
  return keys.map((key) => ({ key, label: key }));
}

export function buildCsv({ columns = [], rows = [], bom = true } = {}) {
  const cols = normalizeColumns(columns, rows);
  const header = cols.map((c) => csvCell(c.label)).join(',');
  const body = rows.map((row) => cols.map((c) => csvCell(row?.[c.key])).join(','));
  const content = [header, ...body].join('\r\n') + '\r\n';
  return Buffer.from(`${bom ? '\uFEFF' : ''}${content}`, 'utf8');
}

export const csvFilename = (type, date = new Date()) =>
  `${String(type || 'report').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase()}_${new Date(date).toISOString().slice(0, 10)}.csv`;

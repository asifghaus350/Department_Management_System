// Tiny dependency-free PDF writer (PDF 1.4, Helvetica). It is intentionally
// limited to plain text lines: official documents are generated as data, then
// the browser can also print the richer HTML view. Text is written as Latin-1
// bytes, so it stays byte-for-byte inspectable in tests.
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 48;

const clean = (value) => String(value ?? '')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?') // no glyphs outside WinAnsi
  .replace(/\\/g, '\\\\')
  .replace(/\(/g, '\\(')
  .replace(/\)/g, '\\)');

const normalise = (line) => {
  if (typeof line === 'string' || line === null || line === undefined) {
    return { text: String(line ?? ''), bold: false, size: 10, gap: 15, rule: false };
  }
  return {
    text: String(line.text ?? ''),
    bold: Boolean(line.bold),
    size: Number(line.size) || 10,
    gap: Number(line.gap) || (Number(line.size) || 10) + 5,
    rule: Boolean(line.rule)
  };
};

/** Build a valid single-font PDF from an array of text lines. Returns a Buffer. */
export function buildPdf(lines, meta = {}) {
  const pages = [];
  let page = [];
  let y = PAGE_HEIGHT - MARGIN;

  for (const raw of lines) {
    const line = normalise(raw);
    const leading = line.gap;
    if (page.length && y - leading < MARGIN) {
      pages.push(page);
      page = [];
      y = PAGE_HEIGHT - MARGIN;
    }
    page.push({ ...line, y });
    y -= leading;
  }
  if (page.length || !pages.length) pages.push(page);

  const objects = [];
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  pages.forEach((items, index) => {
    const content = items.map((item) => {
      if (item.rule) {
        return `0.6 0.6 0.6 RG 0.8 w ${MARGIN} ${item.y.toFixed(2)} m ${(PAGE_WIDTH - MARGIN).toFixed(2)} ${item.y.toFixed(2)} l S`;
      }
      const font = item.bold ? '/F2' : '/F1';
      return `BT ${font} ${item.size} Tf 1 0 0 1 ${MARGIN} ${item.y.toFixed(2)} Tm (${clean(item.text)}) Tj ET`;
    }).join('\n');
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  });

  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R`;
  if (meta.title) pdf += ` /Title (${clean(meta.title)})`;
  if (meta.author) pdf += ` /Author (${clean(meta.author)})`;
  pdf += ` >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

export const pdfFilename = (value) => String(value || 'document').replace(/[^a-z0-9._-]+/gi, '_').toLowerCase() + '.pdf';

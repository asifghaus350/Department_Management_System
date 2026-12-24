// Dependency-free PDF writer (PDF 1.4, Helvetica, WinAnsiEncoding).
// Step 04.7 extends the Step 03 writer with A4 portrait/landscape pages,
// headers, footers, page numbers, wrapped multi-column table rows and safe
// Unicode-to-WinAnsi transliteration, while preserving the original
// `buildPdf(lines, meta)` single-text-line API.
const PORTRAIT = { width: 595.28, height: 841.89 };
const LANDSCAPE = { width: 841.89, height: 595.28 };
const MARGIN = 48;

// Replace glyphs outside WinAnsi with sensible ASCII/Latin-1 equivalents so
// real names and headings remain readable instead of turning into '?'.
const TRANSLITERATE = [
  [/[\u2018\u2019\u201A\u201B\u2032]/g, "'"],
  [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],
  [/[\u2013\u2014\u2015]/g, '-'],
  [/[\u2022\u2023\u25CF\u25AA]/g, '*'],
  [/[\u2026]/g, '...'],
  [/[\u20B9]/g, 'Rs.'],
  [/[\u2192]/g, '->'],
  [/[\u2190]/g, '<-'],
  [/[\u00A0\u2007\u202F]/g, ' '],
  [/[\u200B-\u200D\uFEFF]/g, ''],
  [/[\u2212]/g, '-'],
  [/[\u00D7]/g, 'x'],
  [/[\u00F7]/g, '/']
];

export function pdfSafeText(value) {
  let text = String(value ?? '');
  for (const [pattern, replacement] of TRANSLITERATE) text = text.replace(pattern, replacement);
  // Keep WinAnsi printable Latin-1; anything else is visibly marked rather
  // than silently dropped so data loss is detectable.
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

const escapePdf = (value) => pdfSafeText(value)
  .replace(/\\/g, '\\\\')
  .replace(/\(/g, '\\(')
  .replace(/\)/g, '\\)');

const normaliseCell = (cell, fallback = {}) => {
  if (typeof cell === 'string' || cell === null || cell === undefined) {
    return {
      text: String(cell ?? ''),
      bold: Boolean(fallback.bold),
      size: Number(fallback.size) || 10,
      x: Number.isFinite(Number(fallback.x)) ? Number(fallback.x) : null,
      width: Number.isFinite(Number(fallback.width)) ? Number(fallback.width) : null,
      align: fallback.align || 'left'
    };
  }
  return {
    text: String(cell.text ?? ''),
    bold: Boolean(cell.bold ?? fallback.bold),
    size: Number(cell.size) || Number(fallback.size) || 10,
    x: Number.isFinite(Number(cell.x)) ? Number(cell.x)
      : (Number.isFinite(Number(fallback.x)) ? Number(fallback.x) : null),
    width: Number.isFinite(Number(cell.width)) ? Number(cell.width) : null,
    align: cell.align || fallback.align || 'left'
  };
};

const normalise = (line) => {
  if (typeof line === 'string' || line === null || line === undefined) {
    return { text: String(line ?? ''), cells: null, bold: false, size: 10, gap: 15, rule: false, x: null, align: 'left' };
  }
  const size = Number(line.size) || 10;
  const base = {
    bold: Boolean(line.bold),
    size,
    gap: Number(line.gap) || size + 5,
    rule: Boolean(line.rule),
    x: Number.isFinite(Number(line.x)) ? Number(line.x) : null,
    width: Number.isFinite(Number(line.width)) ? Number(line.width) : null,
    align: line.align || 'left'
  };
  if (Array.isArray(line.cells)) {
    return { ...base, text: '', cells: line.cells.map((cell) => normaliseCell(cell, base)) };
  }
  return { ...base, text: String(line.text ?? ''), cells: null };
};

function pageDimensions(meta) {
  const orientation = String(meta?.orientation || 'portrait').toLowerCase();
  return orientation === 'landscape' ? LANDSCAPE : PORTRAIT;
}

export function pageMetrics(meta = {}) {
  const dims = pageDimensions(meta);
  const headerLines = meta?.header ? (Array.isArray(meta.header) ? meta.header : [meta.header]).map(normalise) : [];
  const footerLines = meta?.footer ? (Array.isArray(meta.footer) ? meta.footer : [meta.footer]).map(normalise) : [];
  const topInset = MARGIN + (headerLines.length ? headerLines.reduce((n, l) => n + l.gap, 0) + 4 : 0);
  const bottomInset = MARGIN + (footerLines.length
    ? footerLines.reduce((n, l) => n + l.gap, 0) + 12
    : (meta.pageNumbers ? 18 : 0));
  return { dims, headerLines, footerLines, topInset, bottomInset, margin: MARGIN };
}

/** Build a valid PDF from an array of text/rule/cell lines. Returns a Buffer. */
export function buildPdf(lines, meta = {}) {
  const { dims: { width: PAGE_WIDTH, height: PAGE_HEIGHT }, headerLines, footerLines, topInset, bottomInset, margin } = pageMetrics(meta);

  const pages = [];
  let page = [];
  let y = PAGE_HEIGHT - topInset;

  for (const raw of lines) {
    const line = normalise(raw);
    const leading = line.gap;
    if (page.length && y - leading < bottomInset) {
      pages.push(page);
      page = [];
      y = PAGE_HEIGHT - topInset;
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
    const ops = [];
    const drawCells = (line, defaultY = line.y) => {
      if (line.rule) {
        ops.push(`0.6 0.6 0.6 RG 0.8 w ${margin} ${defaultY.toFixed(2)} m ${(PAGE_WIDTH - margin).toFixed(2)} ${defaultY.toFixed(2)} l S`);
        return;
      }
      const cells = line.cells || [normaliseCell({ text: line.text, bold: line.bold, size: line.size, x: line.x, width: line.width, align: line.align })];
      for (const cell of cells) {
        if (!cell.text) continue;
        const font = cell.bold ? '/F2' : '/F1';
        let px = margin;
        if (cell.x !== null && cell.x !== undefined) px = cell.x;
        // Approximate right-aligned placement using Helvetica average width.
        if (cell.align === 'right') {
          const estimated = cell.text.length * cell.size * 0.5;
          if (cell.x !== null && cell.x !== undefined && cell.width !== null && cell.width !== undefined) {
            px = cell.x + cell.width - estimated;
          } else if (cell.x !== null && cell.x !== undefined) {
            px = cell.x - estimated;
          } else {
            px = PAGE_WIDTH - margin - estimated;
          }
        }
        ops.push(`BT ${font} ${cell.size} Tf 1 0 0 1 ${px.toFixed(2)} ${defaultY.toFixed(2)} Tm (${escapePdf(cell.text)}) Tj ET`);
      }
    };

    // Header block on every page.
    let hy = PAGE_HEIGHT - margin;
    headerLines.forEach((h) => {
      drawCells(h, hy);
      hy -= h.gap;
    });
    if (headerLines.length) {
      ops.push(`0.75 0.75 0.75 RG 0.5 w ${margin} ${(hy + 5).toFixed(2)} m ${(PAGE_WIDTH - margin).toFixed(2)} ${(hy + 5).toFixed(2)} l S`);
    }

    items.forEach((item) => drawCells(item));

    // Footer block + page number.
    let fy = margin;
    footerLines.slice().reverse().forEach((f) => {
      drawCells(f, fy);
      fy += f.gap;
    });
    if (meta.pageNumbers) {
      const label = `Page ${index + 1} of ${pages.length}`;
      ops.push(`0.4 0.4 0.4 RG 0.5 w ${margin} ${(margin + 12).toFixed(2)} m ${(PAGE_WIDTH - margin).toFixed(2)} ${(margin + 12).toFixed(2)} l S`);
      ops.push(`BT /F1 8 Tf 0.3 0.3 0.3 rg 1 0 0 1 ${(PAGE_WIDTH / 2 - label.length * 2.2).toFixed(2)} ${(margin - 6).toFixed(2)} Tm (${escapePdf(label)}) Tj ET 0 0 0 rg`);
    }
    const content = ops.join('\n');
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  });

  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  objects.forEach((body) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${offsets.length - 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R`;
  if (meta.title) pdf += ` /Title (${escapePdf(meta.title)})`;
  if (meta.author) pdf += ` /Author (${escapePdf(meta.author)})`;
  if (meta.subject) pdf += ` /Subject (${escapePdf(meta.subject)})`;
  pdf += ` /Creator (DMS) >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

export const pdfFilename = (value) => String(value || 'document').replace(/[^a-z0-9._-]+/gi, '_').toLowerCase() + '.pdf';

export const PDF_PAGE = { portrait: PORTRAIT, landscape: LANDSCAPE, margin: MARGIN };

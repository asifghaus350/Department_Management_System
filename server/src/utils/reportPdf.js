import { buildPdf, pdfSafeText, pageMetrics, PDF_PAGE } from './pdf.js';

export function wrapReportText(value, maxChars) {
  const text = String(value ?? '');
  if (!text) return [''];
  const limit = Math.max(4, Number(maxChars) || 20);
  const lines = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let current = '';
    for (const word of paragraph.split(/\s+/)) {
      if (!word) continue;
      if (!current) current = word;
      else if ((current + ' ' + word).length <= limit) current += ' ' + word;
      else {
        lines.push(current);
        current = word;
      }
      while (current.length > limit) {
        lines.push(current.slice(0, limit));
        current = current.slice(limit);
      }
    }
    if (current || !paragraph) lines.push(current);
  }
  return lines.length ? lines.slice(0, 12) : [''];
}

function columnsFrom(columns = [], rows = []) {
  if (columns.length) {
    return columns.map((c) => ({
      key: c.key,
      label: c.label || c.key,
      width: Number(c.width) || 0,
      align: c.align || (c.type === 'number' || c.type === 'percentage' ? 'right' : 'left')
    }));
  }
  const keys = rows.length ? Object.keys(rows[0]) : ['empty'];
  return keys.map((key) => ({ key, label: key, width: 0, align: 'left' }));
}

/**
 * Professional multi-page A4 PDF document for academic reports.
 * Uses the dependency-free PDF writer with repeated headers/footers, page
 * numbers, wrapped multi-column cells, Unicode-safe text, landscape support,
 * summary block, applied filters and complete row data.
 */
export function buildReportPdf({
  title = 'Academic report',
  subtitle = '',
  institution = '',
  filters = [],
  summary = [],
  columns = [],
  rows = [],
  orientation = 'landscape',
  generatedAt = new Date(),
  generatedBy = '',
  meta = {}
} = {}) {
  const cols = columnsFrom(columns, rows);
  const dims = orientation === 'landscape' ? PDF_PAGE.landscape : PDF_PAGE.portrait;
  const margin = PDF_PAGE.margin;
  const usable = dims.width - margin * 2;
  const fontSize = cols.length > 9 ? 6.5 : cols.length > 6 ? 7 : 8;
  const totalWeight = cols.reduce((n, c) => n + (c.width > 0 ? c.width : 10), 0);
  const widths = cols.map((c) => ((c.width > 0 ? c.width : 10) / totalWeight) * usable);
  const maxChars = widths.map((w) => Math.max(4, Math.floor(w / (fontSize * 0.5))));
  const lefts = [];
  let running = 0;
  cols.forEach((c, index) => { lefts.push(margin + running); running += widths[index] || 0; });

  const metaHeader = [
    { text: institution || 'Academic Institution', bold: true, size: 10, gap: 13 },
    { text: title, bold: true, size: 14, gap: 18 }
  ];
  if (subtitle) metaHeader.push({ text: subtitle, size: 8.5, gap: 12 });
  const appliedFilters = (filters || []).filter((f) => f && f.value !== '' && f.value !== undefined && f.value !== null);
  const filterText = appliedFilters.map((f) => `${f.label || f.key}: ${f.value}`).join('   |   ');
  const generatedLabel = `Generated ${new Date(generatedAt).toISOString().replace('T', ' ').slice(0, 19)} UTC${generatedBy ? ` by ${generatedBy}` : ''}`;
  const footer = [
    { text: pdfSafeText(generatedLabel).slice(0, 130), size: 7, gap: 10 },
    { text: pdfSafeText(`Row(s): ${rows.length}${filterText ? `   |   ${filterText}` : ''}`).slice(0, 190), size: 7, gap: 10 }
  ];

  const pageMeta = { header: metaHeader, footer, pageNumbers: true, orientation, ...meta };
  const metrics = pageMetrics(pageMeta);
  const printable = dims.height - metrics.topInset - metrics.bottomInset - 4;

  const headerCells = () => [
    {
      cells: cols.map((c, i) => ({
        text: pdfSafeText(c.label).slice(0, Math.max(maxChars[i], 3)),
        bold: true,
        size: fontSize,
        x: lefts[i],
        width: widths[i],
        align: c.align
      })),
      gap: fontSize + 4
    },
    { rule: true, gap: 6 }
  ];

  const rowBlock = (row) => {
    const wrapped = cols.map((c, i) => wrapReportText(row?.[c.key] ?? '', maxChars[i]));
    const height = Math.max(...wrapped.map((lines) => lines.length), 1);
    const block = [];
    for (let line = 0; line < height; line++) {
      block.push({
        cells: cols.map((c, i) => ({
          text: pdfSafeText(wrapped[i][line] || ''),
          size: fontSize,
          x: lefts[i],
          width: widths[i],
          align: c.align
        })),
        gap: fontSize + 3
      });
    }
    return block;
  };

  const blockHeight = (block) => block.reduce((n, line) => n + line.gap, 0);
  const pageChunks = [];
  let current = [];
  let currentHeight = 0;

  const addBlock = (block) => {
    const h = blockHeight(block);
    if ((current.length || pageChunks.length) && currentHeight + h > printable) {
      pageChunks.push(current);
      current = [];
      currentHeight = 0;
      // Repeat the table header at the top of each continuation page.
      const repeat = headerCells();
      current.push(...repeat);
      currentHeight += blockHeight(repeat);
    }
    current.push(...block);
    currentHeight += h;
  };

  // Summary block belongs to the first page only.
  const summaryLines = [];
  if (summary?.length) {
    summaryLines.push({ text: 'Summary', bold: true, size: 9, gap: 13 });
    for (const row of summary) {
      const text = typeof row === 'string' ? row : `${row.label || row.key || ''}: ${row.value ?? ''}`;
      for (const line of wrapReportText(text, Math.floor(usable / 4.5))) {
        summaryLines.push({ text: line, size: 8, gap: 11 });
      }
    }
    summaryLines.push({ text: '', size: 4, gap: 8 });
  }
  if (summaryLines.length) {
    current.push(...summaryLines);
    currentHeight += blockHeight(summaryLines);
  }

  const tableHeader = headerCells();
  current.push(...tableHeader);
  currentHeight += blockHeight(tableHeader);

  if (!rows.length) {
    addBlock([{ text: 'No records match the selected filters.', size: 9, gap: 14 }]);
  } else {
    for (const row of rows) addBlock(rowBlock(row));
  }
  if (current.length) pageChunks.push(current);

  // Continuation pages start with extra header repeated; first page already
  // has the header after summary. Flatten in page order.
  const lines = [];
  pageChunks.forEach((chunk, index) => {
    if (index > 0) {
      // buildPdf handles actual page break; insert a marker-free spacer only if safe.
      lines.push({ text: '', size: 2, gap: 0 });
    }
    lines.push(...chunk);
  });

  return buildPdf(lines, {
    title,
    subject: subtitle || title,
    author: institution || meta.author || 'DMS',
    ...pageMeta
  });
}

export const reportPdfFilename = (type, date = new Date()) =>
  `${String(type || 'report').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase()}_${new Date(date).toISOString().slice(0, 10)}.pdf`;

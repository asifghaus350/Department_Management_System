import { getSettings } from '../utils/settings.js';
import { buildCsv, csvFilename } from '../utils/csv.js';
import { buildXlsx, xlsxFilename } from '../utils/xlsx.js';
import { buildReportPdf, reportPdfFilename } from '../utils/reportPdf.js';
import { sendError } from '../utils/crud.js';
import { recordAuthority } from '../utils/authority.js';
import { emitSync } from '../realtime/index.js';
import {
  REPORT_CATALOG, catalogForRole, buildReport, resolveReportScope, parseReportFilters, ReportError
} from '../services/reportingService.js';

const exportColumns = (columns = []) => columns.map(({ key, label, width, align, type }) => ({
  key, label: label || key, width, align, type
}));

const cleanRows = (rows = []) => rows.map((row) => {
  const copy = { ...row };
  delete copy._drilldown;
  delete copy.available;
  return copy;
});

const summaryLines = (summary = {}) => Object.entries(summary || {})
  .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value) && value !== '')
  .map(([key, value]) => ({ label: key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()), value }));

function paginate(result) {
  const { page, limit } = result.filters;
  const total = result.rows.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, pages);
  const rows = result.rows.slice((safePage - 1) * limit, safePage * limit);
  return {
    ...result,
    rows,
    pagination: {
      page: safePage, limit, total, pages,
      hasNext: safePage < pages, hasPrev: safePage > 1
    }
  };
}

/** GET /api/step047/reports - report catalogue for the authenticated role. */
export async function listReports(req, res) {
  try {
    const scope = await resolveReportScope(req);
    const settings = await getSettings();
    res.json({
      role: scope.role,
      collegeId: scope.collegeId,
      reports: catalogForRole(scope.role),
      settings: {
        minAttendance: settings.minAttendance ?? null,
        reportPageSize: settings.reportPageSize || 25,
        academicTimezone: settings.academicTimezone || '',
        workloadWeeklyFullTimeHours: settings.workloadWeeklyFullTimeHours || 0
      }
    });
  } catch (error) {
    if (error instanceof ReportError) return res.status(error.status).json({ message: error.message, code: error.code });
    sendError(res, error, 'Could not load report catalogue');
  }
}

/** GET /api/step047/reports/:type - paginated JSON report with drill-down metadata. */
export async function getReport(req, res) {
  try {
    const result = await buildReport(req, req.params.type, req.query);
    res.set('Cache-Control', 'no-store');
    res.json(paginate(result));
  } catch (error) {
    if (error instanceof ReportError) return res.status(error.status).json({ message: error.message, code: error.code });
    sendError(res, error, 'Could not generate report');
  }
}

/** GET /api/step047/reports/:type/export?format=csv|xlsx|pdf */
export async function exportReportFile(req, res) {
  try {
    const type = req.params.type;
    const meta = REPORT_CATALOG[type];
    if (!meta) return res.status(404).json({ message: 'Unknown report type', code: 'REPORT_NOT_FOUND' });
    const settings = await getSettings();
    const filters = parseReportFilters(req.query, settings);
    const format = filters.format || 'csv';
    const result = await buildReport(req, type, req.query);
    const rows = cleanRows(result.rows);
    const columns = exportColumns(result.columns);
    const generatedAt = new Date();
    let buffer;
    let contentType;
    let filename;
    if (format === 'xlsx') {
      buffer = buildXlsx({ sheetName: meta.title, columns, rows, creator: result.generatedBy || 'DMS' }).buffer;
      contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      filename = xlsxFilename(type, generatedAt);
    } else if (format === 'pdf') {
      buffer = buildReportPdf({
        title: meta.title,
        subtitle: meta.description,
        institution: settings.institutionName || 'Academic Institution',
        filters: result.appliedFilters,
        summary: summaryLines(result.summary),
        columns,
        rows,
        orientation: meta.orientation || 'landscape',
        generatedAt,
        generatedBy: result.generatedBy || '',
        meta: { author: settings.institutionName || 'DMS' }
      });
      contentType = 'application/pdf';
      filename = reportPdfFilename(type, generatedAt);
    } else {
      buffer = buildCsv({ columns, rows, bom: true });
      contentType = 'text/csv; charset=utf-8';
      filename = csvFilename(type, generatedAt);
    }
    await recordAuthority(req, {
      action: 'report-export',
      entityType: 'Report',
      entityId: type,
      toStatus: 'Exported',
      comment: `format=${format}; rows=${rows.length}; role=${result.scope.role}; filters=${JSON.stringify(result.appliedFilters)}`,
      departmentId: result.filters.departmentId || result.scope.departmentId || ''
    });
    emitSync('report.exported', {
      users: [result.generatedBy], roles: [result.scope.role]
    }, { resourceId: type, version: generatedAt.getTime() });
    res.set({
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store, max-age=0',
      'Content-Length': String(buffer.length)
    });
    res.end(buffer);
  } catch (error) {
    if (error instanceof ReportError) return res.status(error.status).json({ message: error.message, code: error.code });
    sendError(res, error, 'Could not export report');
  }
}

/** GET /api/step047/audit - role-scoped attendance/reporting audit view. */
export async function auditView(req, res) {
  try {
    const result = await buildReport(req, 'attendance_audit', req.query);
    const paged = paginate(result);
    res.set('Cache-Control', 'no-store');
    res.json({
      ...paged,
      entries: paged.rows.map((row) => ({
        ...row,
        decisionAuthority: row.decisionBy || row.actor,
        affectedRecord: `${row.entityType || ''}:${row.entityId || ''}`
      }))
    });
  } catch (error) {
    if (error instanceof ReportError) return res.status(error.status).json({ message: error.message, code: error.code });
    sendError(res, error, 'Could not load audit view');
  }
}

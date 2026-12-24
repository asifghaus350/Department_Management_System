import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { downloadFile, apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import { Card, ErrorBox, Field, Loading, PageHeader, StatCard } from '../components/UI';
import '../styles/portal.css';

const FILTER_FIELDS = [
  { key: 'from', label: 'From date', type: 'date' },
  { key: 'to', label: 'To date', type: 'date' },
  { key: 'departmentId', label: 'Department' },
  { key: 'semesterId', label: 'Semester' },
  { key: 'subjectId', label: 'Subject' },
  { key: 'section', label: 'Section' },
  { key: 'labGroup', label: 'Lab group' },
  { key: 'room', label: 'Room' },
  { key: 'rollno', label: 'Roll no' },
  { key: 'facultyId', label: 'Faculty' },
  { key: 'status', label: 'Status' },
  { key: 'stage', label: 'Correction stage' },
  { key: 'threshold', label: 'Threshold %', type: 'number' }
];

const emptyFilters = () => Object.fromEntries(FILTER_FIELDS.map((f) => [f.key, '']));

const displayValue = (value) => {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isInteger(value) ? value : Math.round(value * 100) / 100;
  return String(value);
};

const queryString = (filters, extra = {}) => {
  const params = new URLSearchParams();
  Object.entries({ ...filters, ...extra }).forEach(([key, value]) => {
    if (value !== '' && value !== undefined && value !== null) params.set(key, String(value));
  });
  return params.toString();
};

function SummaryCards({ summary }) {
  if (!summary) return null;
  const entries = Object.entries(summary)
    .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value) && value !== '')
    .slice(0, 8);
  if (!entries.length) return null;
  return (
    <div className="stat-grid three">
      {entries.map(([key, value]) => (
        <StatCard
          key={key}
          label={key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())}
          value={displayValue(value)}
        />
      ))}
    </div>
  );
}

function ReportTable({ result, onDrilldown }) {
  const columns = result?.columns || [];
  const rows = result?.rows || [];
  if (!rows.length) return <p className="muted-sm">No authoritative rows matched the selected filters.</p>;
  return (
    <div className="table-wrap" style={{ overflowX: 'auto' }}>
      <table className="data-table">
        <thead>
          <tr>
            {columns.map((col) => <th key={col.key}>{col.label || col.key}</th>)}
            <th>Drill down</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.occurrenceKey || row.rollno || index}-${index}`}>
              {columns.map((col) => (
                <td key={col.key} className={col.align === 'right' ? 'num' : ''}>{displayValue(row[col.key])}</td>
              ))}
              <td>
                {row._drilldown?.report ? (
                  <button type="button" className="btn small ghost" onClick={() => onDrilldown(row._drilldown)}>
                    Open detail
                  </button>
                ) : '-'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReportsWorkspace({ catalog, settings }) {
  const [searchParams] = useSearchParams();
  // Dashboards deep-link with ?report=<type>; anything not in the role's catalogue is ignored.
  const linked = searchParams.get('report');
  const [type, setType] = useState(catalog.some((r) => r.type === linked) ? linked : (catalog[0]?.type || ''));
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState('');
  const meta = catalog.find((r) => r.type === type);
  const query = queryString(filters, { page, limit: settings.reportPageSize || 25 });
  const reportUrl = type ? `/api/step047/reports/${type}${query ? `?${query}` : ''}` : '';
  const { data, loading, error: fetchError, reload } = useFetch(reportUrl, Boolean(type));

  const applyFilter = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  };
  const clear = () => { setFilters(emptyFilters()); setPage(1); };

  const exportFile = async (format) => {
    setError('');
    setExporting(format);
    try {
      const exportQuery = queryString(filters, { format });
      await downloadFile(`/api/step047/reports/${type}/export${exportQuery ? `?${exportQuery}` : ''}`, `${type}.${format}`);
    } catch (err) {
      setError(apiMessage(err, 'Export failed'));
    } finally {
      setExporting('');
    }
  };

  const drilldown = (target) => {
    if (!target?.report) return;
    setType(target.report);
    setFilters((prev) => {
      const next = { ...prev, ...Object.fromEntries(Object.entries(target.filters || {}).map(([k, v]) => [k, v ?? ''])) };
      if (target.filters?.rollno === undefined) next.rollno = '';
      if (target.filters?.facultyId === undefined) next.facultyId = '';
      if (target.filters?.subjectId === undefined) next.subjectId = '';
      return next;
    });
    setPage(1);
  };

  const pagination = data?.pagination;

  return (
    <>
      <Card className="form-card">
        <div className="form-grid two">
          <Field label="Report type">
            <select value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
              {catalog.map((item) => <option key={item.type} value={item.type}>{item.title}</option>)}
            </select>
          </Field>
          {FILTER_FIELDS.map((field) => (
            <Field key={field.key} label={field.label}>
              <input
                type={field.type || 'text'}
                value={filters[field.key]}
                onChange={(e) => applyFilter(field.key, e.target.value)}
              />
            </Field>
          ))}
        </div>
        {meta?.description && <p className="muted-sm">{meta.description}</p>}
        <div className="pt-toolbar">
          <button type="button" className="btn ghost" onClick={clear}>Clear filters</button>
          <button type="button" className="btn ghost" onClick={reload} disabled={!type}>Refresh</button>
          <span className="spacer" />
          {['csv', 'xlsx', 'pdf'].map((format) => (
            <button
              key={format}
              type="button"
              className="btn primary"
              disabled={!type || Boolean(exporting)}
              onClick={() => exportFile(format)}
            >
              {exporting === format ? 'Preparing...' : `Export ${format.toUpperCase()}`}
            </button>
          ))}
        </div>
        {error && <p className="error-text">{error}</p>}
      </Card>

      {loading ? <Loading /> : fetchError ? <ErrorBox message={fetchError} onRetry={reload} /> : (
        <>
          <SummaryCards summary={data?.summary} />
          <Card>
            <p className="muted-sm">
              {data?.title || meta?.title || 'Report'}
              {data?.generatedAt ? ` - generated ${new Date(data.generatedAt).toLocaleString()}` : ''}
              {pagination ? ` - ${pagination.total} row(s)` : ''}
            </p>
            <ReportTable result={data} onDrilldown={drilldown} />
            {pagination && pagination.pages > 1 && (
              <div className="pt-toolbar">
                <button type="button" className="btn ghost" disabled={!pagination.hasPrev} onClick={() => setPage(pagination.page - 1)}>Previous</button>
                <span className="muted-sm">Page {pagination.page} of {pagination.pages}</span>
                <button type="button" className="btn ghost" disabled={!pagination.hasNext} onClick={() => setPage(pagination.page + 1)}>Next</button>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function AuditWorkspace() {
  const [filters, setFilters] = useState({ entityType: '', action: '', from: '', to: '', page: 1 });
  const query = queryString({
    entityType: filters.entityType, action: filters.action, from: filters.from, to: filters.to, page: filters.page
  });
  const { data, loading, error, reload } = useFetch(`/api/step047/audit${query ? `?${query}` : ''}`);
  const pagination = data?.pagination;
  return (
    <>
      <Card className="form-card">
        <div className="form-grid two">
          <Field label="Entity type">
            <input value={filters.entityType} onChange={(e) => setFilters({ ...filters, entityType: e.target.value, page: 1 })} placeholder="AttendanceCorrection, AttendanceSession..." />
          </Field>
          <Field label="Action contains">
            <input value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value, page: 1 })} placeholder="attendance, report-export..." />
          </Field>
          <Field label="From date"><input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value, page: 1 })} /></Field>
          <Field label="To date"><input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value, page: 1 })} /></Field>
        </div>
        <button type="button" className="btn ghost" onClick={reload}>Refresh audit view</button>
      </Card>
      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <Card>
          <ReportTable result={data} onDrilldown={() => {}} />
          {pagination && pagination.pages > 1 && (
            <div className="pt-toolbar">
              <button type="button" className="btn ghost" disabled={!pagination.hasPrev} onClick={() => setFilters({ ...filters, page: pagination.page - 1 })}>Previous</button>
              <span className="muted-sm">Page {pagination.page} of {pagination.pages}</span>
              <button type="button" className="btn ghost" disabled={!pagination.hasNext} onClick={() => setFilters({ ...filters, page: pagination.page + 1 })}>Next</button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}

export default function AcademicReports() {
  const { user } = useAuth();
  const [tab, setTab] = useState('reports');
  const { data, loading, error, reload } = useFetch('/api/step047/reports');
  const canAudit = user?.role !== 'student';
  const catalog = useMemo(() => data?.reports || [], [data]);
  return (
    <>
      <PageHeader
        title="Academic reports, workload & audit"
        subtitle="Role-scoped authoritative attendance, timetable, workload, export and audit views"
      />
      {canAudit && (
        <div className="tabs">
          <button className={tab === 'reports' ? 'active' : ''} onClick={() => setTab('reports')}>Reports</button>
          <button className={tab === 'audit' ? 'active' : ''} onClick={() => setTab('audit')}>Audit trail</button>
        </div>
      )}
      {tab === 'audit' && canAudit ? <AuditWorkspace /> : loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        catalog.length
          ? <ReportsWorkspace catalog={catalog} settings={data?.settings || {}} />
          : <p className="muted-sm">No reports are available for this role.</p>
      )}
    </>
  );
}

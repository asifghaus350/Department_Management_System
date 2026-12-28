import { useState } from 'react';
import useFetch from '../../api/useFetch.js';
import { PageHeader, Card, Loading, ErrorBox, StatCard, DataTable, Badge, Field } from '../../components/UI.jsx';
import { useAuthority } from '../../context/AuthorityContext.jsx';

const fmtDate = (v) => v ? new Date(v).toLocaleDateString('en-GB') : '—';

/** Step 04.5 — Permanent Dean & Acting Dean timetable oversight (read-only). */
export default function DeanTimetableOversight() {
  const { actingBanner, permissions } = useAuthority();
  const [filters, setFilters] = useState({ departmentId: '', semesterId: '', facultyId: '', subjectId: '', status: '', dateFrom: '', dateTo: '' });
  const [selected, setSelected] = useState('');
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== '')).toString();
  const data = useFetch(`/api/dean/timetable-oversight${query ? `?${query}` : ''}`);
  // The drill-down keeps the semester, faculty and subject filters of the summary.
  const detailQuery = new URLSearchParams(Object.entries(filters)
    .filter(([k, v]) => v !== '' && ['semesterId', 'facultyId', 'subjectId'].includes(k))).toString();
  const detail = useFetch(selected
    ? `/api/dean/timetable-oversight/departments/${encodeURIComponent(selected)}${detailQuery ? `?${detailQuery}` : ''}`
    : '');

  if (data.loading) return <><PageHeader title="Timetable Oversight" /><Loading /></>;
  if (data.error && !data.data) return <><PageHeader title="Timetable Oversight" /><ErrorBox message={data.error} onRetry={data.reload} /></>;
  const info = data.data || {};
  const cards = info.cards || {};
  const set = (key, value) => setFilters((f) => ({ ...f, [key]: value }));

  const cardDefs = [
    ['Assigned departments', cards.assignedDepartments],
    ['Published timetables', cards.publishedTimetables],
    ['Pending approvals', cards.pendingApprovals],
    ['Pending allocations', cards.pendingAllocations],
    ['Unresolved conflicts', cards.unresolvedConflicts],
    ['Cancelled classes', cards.cancelledClasses],
    ['Rescheduled classes', cards.rescheduledClasses],
    ['Substitute arrangements', cards.substituteArrangements],
    ['Makeup classes', cards.makeupClasses],
    ['Pending escalations', cards.pendingEscalations]
  ];

  return (
    <>
      <PageHeader
        title="Timetable Oversight"
        subtitle={info.acting
          ? `Acting Dean ${info.acting.reference} · delegated permissions: ${info.acting.delegatedPermissions?.join(' · ') || 'monitoring only'}`
          : `School ${info.schoolId || '—'} · read-only academic monitoring`}
      />
      {actingBanner && (
        <div className="acting-banner">
          <strong>Acting Dean appointment</strong>
          <div className="acting-banner-grid">
            <span><b>School:</b> {actingBanner.schoolId || '—'}</span>
            <span><b>College:</b> {actingBanner.collegeId || 'MAIN'}</span>
            <span><b>Until:</b> {fmtDate(actingBanner.effectiveEnd)}</span>
            <span><b>Status:</b> {actingBanner.status || 'Active'}</span>
          </div>
          <div className="acting-banner-perms"><b>Delegated permissions:</b> {permissions.join(' · ') || 'Monitoring only'}</div>
        </div>
      )}
      {data.error && <ErrorBox message={data.error} onRetry={data.reload} />}

      <div className="oversight-cards">
        {cardDefs.map(([label, value]) => <StatCard key={label} label={label} value={value ?? 0} />)}
      </div>

      <Card>
        <h3>Filters</h3>
        <div className="oversight-filters">
          <Field label="Department">
            <select value={filters.departmentId} onChange={(e) => set('departmentId', e.target.value)}>
              <option value="">All authorized</option>
              {(info.filters?.departments || []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label="Semester">
            <select value={filters.semesterId} onChange={(e) => set('semesterId', e.target.value)}>
              <option value="">All</option>
              {(info.filters?.semesters || []).map((s) => <option key={s.id} value={s.id}>{s.id} ({s.courseId})</option>)}
            </select>
          </Field>
          <Field label="Faculty">
            <select value={filters.facultyId} onChange={(e) => set('facultyId', e.target.value)}>
              <option value="">All</option>
              {(info.filters?.faculty || []).map((f) => <option key={f.id} value={f.id}>{f.name || f.id}</option>)}
            </select>
          </Field>
          <Field label="Subject">
            <select value={filters.subjectId} onChange={(e) => set('subjectId', e.target.value)}>
              <option value="">All</option>
              {(info.filters?.subjects || []).map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
            </select>
          </Field>
          <Field label="Timetable status">
            <select value={filters.status} onChange={(e) => set('status', e.target.value)}>
              <option value="">All</option>
              <option value="Approved">Approved</option>
              <option value="Pending">Pending</option>
              <option value="Rejected">Rejected</option>
            </select>
          </Field>
          <Field label="From date"><input type="date" value={filters.dateFrom} onChange={(e) => set('dateFrom', e.target.value)} /></Field>
          <Field label="To date"><input type="date" value={filters.dateTo} onChange={(e) => set('dateTo', e.target.value)} /></Field>
        </div>
      </Card>

      <Card>
        <h3>Departmental summary</h3>
        <DataTable
          rows={info.departments || []}
          empty="No authorized departments available"
          columns={[
            { key: 'departmentId', label: 'Department' },
            { key: 'hod', label: 'HOD / Acting HOD' },
            { key: 'publishedClasses', label: 'Published classes' },
            { key: 'pendingDecisions', label: 'Pending decisions' },
            { key: 'cancellationCount', label: 'Cancellations' },
            { key: 'substituteCount', label: 'Substitutes' },
            { key: 'conflictCount', label: 'Conflicts' },
            { key: 'workload', label: 'Workload' },
            { key: 'unallocatedSubjects', label: 'Unallocated subjects' },
            { key: 'publicationStatus', label: 'Publication', render: (r) => <Badge tone={r.publicationStatus === 'Published' ? 'success' : 'neutral'}>{r.publicationStatus}</Badge> },
            { key: 'details', label: 'Details', render: (r) => <button type="button" onClick={() => setSelected(r.departmentId)}>View details</button> }
          ]}
        />
      </Card>

      <Card>
        <h3>Acting HOD assignment status</h3>
        <DataTable
          rows={info.actingHodStatus || []}
          empty="No active Acting HOD assignments"
          columns={[
            { key: 'reference', label: 'Reference' },
            { key: 'identifier', label: 'Acting HOD' },
            { key: 'departmentId', label: 'Department' },
            { key: 'from', label: 'Start', render: (r) => fmtDate(r.from) },
            { key: 'until', label: 'End', render: (r) => fmtDate(r.until) },
            { key: 'status', label: 'Status' },
            { key: 'perms', label: 'Delegated permissions', render: (r) => r.delegatedPermissions?.join(' · ') || 'Department baseline' }
          ]}
        />
      </Card>

      <Card>
        <h3>Pending escalations</h3>
        <DataTable
          rows={info.pendingEscalations || []}
          empty="No pending escalations"
          columns={[
            { key: 'reference', label: 'Reference' },
            { key: 'departmentId', label: 'Department' },
            { key: 'escalatedBy', label: 'Escalated by' },
            { key: 'category', label: 'Category' },
            { key: 'status', label: 'Status' },
            { key: 'reason', label: 'Reason' }
          ]}
        />
      </Card>

      {selected && (
        <Card>
          <div className="row-between">
            <h3>Department drill-down: {selected}</h3>
            <button type="button" onClick={() => setSelected('')}>Close</button>
          </div>
          {detail.loading ? <Loading /> : detail.error ? <ErrorBox message={detail.error} /> : (
            <>
              <p className="muted-sm">
                Slots: {detail.data?.slots?.length || 0} · Allocations: {detail.data?.allocations?.length || 0} ·
                Changes: {detail.data?.changes?.length || 0} · Conflicts: {detail.data?.conflicts?.length || 0} ·
                Escalations: {detail.data?.escalations?.length || 0} · Monitoring only (no editing or approval)
              </p>
              <DataTable
                rows={detail.data?.conflicts || []}
                empty="No conflicts for this department"
                columns={[
                  { key: 'day', label: 'Day' },
                  { key: 'time', label: 'Time' },
                  { key: 'subjectId', label: 'Subject' },
                  { key: 'conflictCount', label: 'Conflict count' }
                ]}
              />
            </>
          )}
        </Card>
      )}
    </>
  );
}

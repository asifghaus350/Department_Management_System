import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Badge, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';
import MarkSheetEditor from '../../components/MarkSheetEditor';
import '../../styles/portal.css';

const TONE = { 'Not started': 'neutral', Draft: 'warning', Submitted: 'success' };
const keyOf = (s) => [s.subjectId, s.allocationId, s.section, s.labGroup, s.batch].filter(Boolean).join('|');

export default function Marks() {
  const { data, loading, error, reload } = useFetch('/api/marks/subjects', {
    events: ['allocation.created', 'allocation.approved', 'allocation.revoked',
      'sharedRequest.approved', 'marks.updated', 'result.published'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const [selected, setSelected] = useState('');
  const [params] = useSearchParams();

  useEffect(() => {
    if (!data?.length || selected || !params.get('subject')) return;
    const wanted = [params.get('subject'), params.get('allocation'), params.get('section'),
      params.get('labGroup'), params.get('batch')].filter(Boolean).join('|');
    const match = data.find((s) => keyOf(s) === wanted)
      || data.find((s) => s.subjectId === params.get('subject')
        && (!params.get('section') || s.section === params.get('section')));
    if (match) setSelected(keyOf(match));
  }, [data, selected, params]);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const subjects = data || [];
  const activeKey = selected || (subjects[0] ? keyOf(subjects[0]) : '');
  const active = subjects.find((s) => keyOf(s) === activeKey);

  return (
    <>
      <PageHeader title="Marks entry" subtitle="Every approved teaching allocation with marks authority appears here" />
      {!subjects.length ? (
        <Card><Empty message="No active teaching allocation was found for marks entry." /></Card>
      ) : (
        <>
          <div className="pt-chips">
            {subjects.map((s) => (
              <button key={keyOf(s)} className={`pt-chip ${activeKey === keyOf(s) ? 'active' : ''}`} onClick={() => setSelected(keyOf(s))}>
                {s.name} · {s.semesterName}
                {s.section ? ` · Sec ${s.section}` : ''}
                {' '}
                <span className={`badge ${TONE[s.status] || 'neutral'}`} style={{ marginLeft: 4 }}>{s.published ? 'Published' : s.status}</span>
              </button>
            ))}
          </div>
          <Card>
            {active && (
              <>
                <div className="pt-card-head">
                  <div>
                    <h3>{active.name} <span className="pt-code">{active.subjectCode}</span></h3>
                    <div className="pt-meta">
                      <span className="badge neutral">{active.type}</span>
                      <span className="muted-sm">Department {active.courseId || '—'}</span>
                      <span className="muted-sm">{active.semesterName}</span>
                      {active.section && <span className="muted-sm">Section {active.section}</span>}
                      {active.labGroup && <span className="muted-sm">Lab {active.labGroup}</span>}
                      {active.batch && <span className="muted-sm">Batch {active.batch}</span>}
                      <span className={`badge ${active.allocationStatus === 'Approved' ? 'success' : 'warning'}`}>
                        {active.allocationStatus}
                      </span>
                      {active.allocationType === 'Shared Faculty' && <span className="badge primary">Shared Faculty</span>}
                    </div>
                  </div>
                  <div className="pt-meta">
                    <span className="muted-sm">Allocation {active.allocationId || '—'}</span>
                    <span className="muted-sm">Approved by {active.approvedBy || '—'}</span>
                    <span className="muted-sm">Internal max {active.internalMax || '—'}</span>
                  </div>
                </div>
                {!active.schemeConfigured && <p className="muted-sm">{active.schemeMessage}</p>}
                {active.windowClosed && <p className="muted-sm">Marks entry window is closed — read only.</p>}
                <MarkSheetEditor
                  key={activeKey}
                  subjectId={active.subjectId}
                  context={{
                    allocationId: active.allocationId,
                    section: active.section,
                    labGroup: active.labGroup,
                    batch: active.batch
                  }}
                  onChanged={reload}
                />
              </>
            )}
          </Card>
        </>
      )}
    </>
  );
}

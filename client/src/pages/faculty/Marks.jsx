import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';
import MarkSheetEditor from '../../components/MarkSheetEditor';
import '../../styles/portal.css';

const TONE = { 'Not started': 'neutral', Draft: 'warning', Submitted: 'success' };

export default function Marks() {
  const { data, loading, error, reload } = useFetch('/api/marks/subjects');
  const [selected, setSelected] = useState('');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const subjects = data || [];
  const active = selected || subjects[0]?.subjectId;

  return (
    <>
      <PageHeader title="Marks entry" subtitle="Enter marks for your subjects, save a draft, then submit to the admin" />
      {!subjects.length ? (
        <Card><Empty message="No subjects are allotted to you yet." /></Card>
      ) : (
        <>
          <div className="pt-chips">
            {subjects.map((s) => (
              <button key={s.subjectId} className={`pt-chip ${active === s.subjectId ? 'active' : ''}`} onClick={() => setSelected(s.subjectId)}>
                {s.name} · {s.semesterName}
                {' '}
                <span className={`badge ${TONE[s.status]}`} style={{ marginLeft: 4 }}>{s.published ? 'Published' : s.status}</span>
              </button>
            ))}
          </div>
          <Card>
            <MarkSheetEditor key={active} subjectId={active} onChanged={reload} />
          </Card>
        </>
      )}
    </>
  );
}

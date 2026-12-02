import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { Badge, Card, DataTable, ErrorBox, Loading, PageHeader } from '../../components/UI';

export default function DeanDepartments() {
  const { data, loading, error, reload } = useFetch('/api/dean/departments');
  const [selected, setSelected] = useState('');
  const detail = useFetch(selected ? `/api/dean/departments/${selected}` : '');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  return (
    <>
      <PageHeader title="Departments" subtitle="Academic overview of departments in your school" />
      <Card>
        <div className="card-title"><h2>Department list</h2><span>Click a department for its report</span></div>
        <DataTable
          columns={[
            { key: 'name', label: 'Department' },
            { key: 'courseId', label: 'Code' },
            { key: 'hod', label: 'HOD' },
            { key: 'students', label: 'Students' },
            { key: 'faculty', label: 'Faculty' },
            { key: 'subjects', label: 'Subjects' },
            { key: 'unassigned', label: 'Unassigned', render: (r) => <Badge tone={r.unassigned ? 'warning' : 'success'}>{r.unassigned}</Badge> },
            { key: 'actions', label: '', render: (r) => <button className="btn small ghost" onClick={() => setSelected(r.courseId)}>Open</button> }
          ]}
          rows={data}
          empty="No departments mapped"
        />
      </Card>

      {selected && (
        <Card style={{ marginTop: 16 }}>
          <div className="card-title"><h2>{detail.data?.department?.name || selected}</h2><span>HOD: {detail.data?.hod?.name || 'Not assigned'}</span></div>
          {detail.loading ? <Loading /> : detail.error ? <ErrorBox message={detail.error} /> : (
            <div className="hod-split">
              <div>
                <h3>Programmes & batches</h3>
                <p>{(detail.data?.batches || []).join(', ') || '—'}</p>
                <p>Sections: {(detail.data?.sections || []).join(', ') || '—'}</p>
                <p>Students: {detail.data?.students?.length || 0}</p>
              </div>
              <div>
                <h3>Faculty workload</h3>
                {(detail.data?.faculty || []).map((f) => <p key={f.facultyId}><strong>{f.name}</strong> — {f.classes} class(es)</p>)}
              </div>
              <div>
                <h3>Subjects</h3>
                {(detail.data?.subjects || []).map((s) => (
                  <p key={s.subjectId}>{s.name} <Badge tone={s.assigned ? 'success' : 'warning'}>{s.assigned ? 'Assigned' : 'Vacant'}</Badge></p>
                ))}
              </div>
            </div>
          )}
        </Card>
      )}
    </>
  );
}

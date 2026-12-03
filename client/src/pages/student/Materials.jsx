import { fileUrl } from '../../utils/format';
import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';

export default function StudentMaterials() {
  const materials = useFetch('/api/materials');
  const [subjectId, setSubjectId] = useState('');

  if (materials.loading) return <Loading />;
  if (materials.error) return <ErrorBox message={materials.error} onRetry={materials.reload} />;

  const rows = (materials.data || []).filter((m) => !subjectId || m.subjectId === subjectId);
  const subjectOptions = [...new Map((materials.data || []).filter((m) => m.subjectId).map((m) => [m.subjectId, m.subjectName || m.subjectId])).entries()];

  return (
    <>
      <PageHeader title="Study material" subtitle="Notes and resources shared by your faculty" />
      <div className="tab-panel" style={{ marginBottom: 16 }}>
        <div className="panel-toolbar">
          <span>{rows.length} file(s)</span>
          <select style={{ width: 240 }} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            <option value="">All subjects</option>
            {subjectOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </div>
      </div>
      {rows.length ? (
        <div className="assignment-list">
          {rows.map((item) => (
            <Card key={item._id} className="assignment-card">
              <div className="assignment-top">
                <div>
                  <h3>{item.title}</h3>
                  <small>{item.subjectName || item.subjectId || 'General'} · {item.facultyName}</small>
                </div>
                <span className="badge primary">{Math.round((item.fileSize || 0) / 1024)} KB</span>
              </div>
              {item.description && <p>{item.description}</p>}
              <div className="assignment-actions">
                <a className="btn small primary" href={fileUrl(item.fileUrl)} target="_blank" rel="noreferrer">Open / Download</a>
              </div>
            </Card>
          ))}
        </div>
      ) : <Card><Empty message="No study material shared yet" /></Card>}
    </>
  );
}

import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Badge, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';
import { fileUrl, fmtDate } from '../../utils/format';
import '../../styles/portal.css';

const KIND_TONE = { Notes: 'primary', Syllabus: 'success', Link: 'warning', Reference: 'neutral', File: 'neutral' };
const KINDS = ['All', 'Notes', 'Syllabus', 'Link', 'Reference', 'File'];
const sizeText = (bytes) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export default function StudentMaterials() {
  const materials = useFetch('/api/materials', {
    events: ['material.created', 'material.published', 'material.unpublished',
      'material.updated', 'material.deleted', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  // A "new material" notification links here with ?subjectId=.
  const [params] = useSearchParams();
  const [subjectId, setSubjectId] = useState(() => params.get('subjectId') || '');
  const [kind, setKind] = useState('All');
  // A second notification opened while this page is already showing changes
  // only the query string, so the filter follows it.
  const linkedSubject = params.get('subjectId') || '';
  useEffect(() => { if (linkedSubject) setSubjectId(linkedSubject); }, [linkedSubject]);

  if (materials.loading && !materials.data) return <Loading />;
  if (materials.error) return <ErrorBox message={materials.error} onRetry={materials.reload} />;

  const all = materials.data || [];
  const rows = all
    .filter((m) => !subjectId || (subjectId === '__general' ? !m.subjectId : m.subjectId === subjectId))
    .filter((m) => kind === 'All' || m.kind === kind);
  const subjectOptions = [...new Map(all.filter((m) => m.subjectId).map((m) => [m.subjectId, m.subjectName || m.subjectId])).entries()];

  const groups = {};
  rows.forEach((m) => {
    const key = m.subjectId || '__general';
    (groups[key] ||= { name: m.subjectId ? `${m.subjectName || m.subjectId} (${m.subjectId})` : 'General', items: [] }).items.push(m);
  });

  return (
    <>
      <PageHeader title="Study material" subtitle="Notes, syllabus, links and files for the subjects you are enrolled in" />
      <div className="pt-toolbar">
        <label className="field">
          <span>Subject</span>
          <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            <option value="">All subjects</option>
            {subjectOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            {all.some((m) => !m.subjectId) && <option value="__general">General</option>}
          </select>
        </label>
        <label className="field">
          <span>Type</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </label>
      </div>

      {!rows.length ? (
        <Card><Empty message={all.length ? 'Nothing matches these filters' : 'No study material shared yet'} /></Card>
      ) : Object.entries(groups).map(([key, group]) => (
        <Card key={key}>
          <div className="card-title"><h2>{group.name}</h2><span>{group.items.length} item(s)</span></div>
          <div className="assignment-list">
            {group.items.map((item) => (
              <div key={item._id} className="assignment-card" style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
                <div className="assignment-top">
                  <div>
                    <h3>{item.title}</h3>
                    <small>
                      {[item.facultyName, item.createdAt && fmtDate(item.createdAt), item.fileSize ? sizeText(item.fileSize) : '']
                        .filter(Boolean).join(' · ')}
                    </small>
                  </div>
                  <Badge tone={KIND_TONE[item.kind] || 'neutral'}>{item.kind || 'Notes'}</Badge>
                </div>
                {item.description && <p>{item.description}</p>}
                <div className="assignment-actions">
                  {item.fileUrl && (
                    <a className="btn small primary" href={fileUrl(item.fileUrl)} target="_blank" rel="noreferrer">
                      Open {item.fileName ? `“${item.fileName}”` : 'file'}
                    </a>
                  )}
                  {item.linkUrl && (
                    <a className="btn small ghost" href={item.linkUrl} target="_blank" rel="noreferrer noopener">Open link ↗</a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ))}
    </>
  );
}

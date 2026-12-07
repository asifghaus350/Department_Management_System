import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { downloadFile } from '../../api/http';
import { Card, Empty, ErrorBox, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import '../../styles/portal.css';

export default function Results() {
  const { data, loading, error, reload } = useFetch('/api/results/me');
  const [params] = useSearchParams();
  const [selected, setSelected] = useState(params.get('semester') || '');
  const [printing, setPrinting] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { results, cgpa, student } = data;
  if (!results.length) {
    return (
      <>
        <PageHeader title="Results" subtitle="Marks, grades and SGPA / CGPA" />
        <Card><Empty message="No results have been published for you yet." /></Card>
      </>
    );
  }

  const active = results.find((r) => r.semesterId === selected) || results[results.length - 1];
  const totalCredits = results.reduce((n, r) => n + (r.credits || 0), 0);
  const earned = results.reduce((n, r) => n + (r.earnedCredits || 0), 0);
  const backlogs = results.flatMap((r) => r.subjects).filter((s) => !s.pass).length;

  return (
    <>
      <PageHeader
        title="Results"
        subtitle="Marks, grades and SGPA / CGPA"
        action={(
          <div className="row-actions">
            <button className="btn primary" onClick={() => downloadFile(`/api/results/me/${encodeURIComponent(active.semesterId)}/pdf`, `marksheet-${active.semesterId}.pdf`)}>Download marksheet PDF</button>
            <button className="btn ghost" onClick={() => setPrinting(true)}>Print / save as PDF</button>
          </div>
        )}
      />

      <div className="stat-grid four">
        <StatCard label="CGPA" value={cgpa ?? '—'} hint={`${results.length} semester(s)`} tone="primary" />
        <StatCard label={`SGPA · ${active.semesterName}`} value={active.sgpa ?? '—'} tone="teal" />
        <StatCard label="Credits earned" value={`${earned}/${totalCredits}`} tone="violet" />
        <StatCard label="Backlogs" value={backlogs} hint={backlogs ? 'Subjects to clear' : 'None'} tone={backlogs ? 'rose' : 'teal'} />
      </div>

      <div className="pt-chips">
        {results.map((r) => (
          <button key={r.semesterId} className={`pt-chip ${active.semesterId === r.semesterId ? 'active' : ''}`} onClick={() => setSelected(r.semesterId)}>
            {r.semesterName} · SGPA {r.sgpa ?? '—'}
          </button>
        ))}
      </div>

      <Card>
        <div className="card-title">
          <h2>{active.semesterName}</h2>
          <span>
            {active.published ? `Published ${fmtDate(active.publishedAt)}` : 'Submitted · awaiting final publication'}
            {' · '}{active.passed ? 'Passed' : 'Has backlog'}
          </span>
        </div>
        <ResultTable result={active} />
      </Card>

      {printing && (
        <Modal title="Marksheet" onClose={() => setPrinting(false)} width={900}>
          <div className="print-area">
            <div className="doc">
              <div className="doc-head">
                <div>
                  <h2>{data.institutionName}</h2>
                  <p>{student.courseName}</p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <strong>{active.semesterName}</strong>
                  <p>{active.published ? `Published ${fmtDate(active.publishedAt)}` : 'Provisional — awaiting final publication'}</p>
                </div>
              </div>
              <div className="doc-title">Statement of marks</div>
              <div className="doc-grid">
                <div><span>Name</span><strong>{student.name}</strong></div>
                <div><span>Roll number</span><strong>{student.rollno}</strong></div>
                {student.enroll && <div><span>Enrollment no.</span>{student.enroll}</div>}
                <div><span>Course</span>{student.courseName}</div>
              </div>
              <ResultTable result={active} />
              <div className="doc-total">
                <span>SGPA <strong>{active.sgpa ?? '—'}</strong></span>
                <span>CGPA <strong>{cgpa ?? '—'}</strong></span>
                <span>Result <strong>{active.passed ? 'PASS' : 'BACKLOG'}</strong></span>
              </div>
              <p className="doc-note">Computer generated statement for reference. The official marksheet is issued by the examination office.</p>
              <div className="doc-sign"><span>Checked by</span><span>Controller of examinations</span></div>
            </div>
          </div>
          <div className="doc-actions no-print">
            <button className="btn ghost" onClick={() => setPrinting(false)}>Close</button>
            <button className="btn primary" onClick={() => window.print()}>Print / Save PDF</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function ResultTable({ result }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Subject</th>
            <th>Credits</th>
            {(result.components || []).map((c) => <th key={c.key} style={{ textAlign: 'center' }}>{c.name} ({c.max})</th>)}
            <th style={{ textAlign: 'center' }}>Total</th>
            <th style={{ textAlign: 'center' }}>Grade</th>
            <th style={{ textAlign: 'center' }}>Points</th>
          </tr>
        </thead>
        <tbody>
          {result.subjects.map((s) => (
            <tr key={s.subjectId}>
              <td className="mono">{s.subjectId}</td>
              <td>{s.name}</td>
              <td>{s.credits || '—'}</td>
              {(s.parts || []).map((p) => <td key={p.key} style={{ textAlign: 'center' }}>{s.absent ? 'AB' : p.score ?? '—'}</td>)}
              <td style={{ textAlign: 'center' }}><strong>{s.absent ? 'AB' : `${s.total}/${s.max}`}</strong></td>
              <td style={{ textAlign: 'center' }}>
                <span className={`badge ${s.pass ? 'success' : 'danger'}`}>{s.grade}</span>
              </td>
              <td style={{ textAlign: 'center' }}>{s.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

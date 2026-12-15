import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { downloadFile } from '../../api/http';
import { Alert, Card, Empty, ErrorBox, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';
import { asArray, asNumber, display, normalizeResults } from '../../utils/resultView';
import '../../styles/portal.css';

export default function Results() {
  const { data, loading, error, reload } = useFetch('/api/results/me', {
    events: ['result.published', 'result.updated', 'marks.published', 'notification.created'],
    refetchOnFocus: true,
    refetchOnReconnect: true
  });
  const [params] = useSearchParams();
  const requested = params.get('semester') || params.get('semesterId') || '';
  const [selected, setSelected] = useState(requested);
  const [printing, setPrinting] = useState(false);
  const [downloadError, setDownloadError] = useState('');

  // Normalise once. A malformed backend shape can never reach .map() below.
  const view = useMemo(() => normalizeResults(data), [data]);
  const results = view.results;

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (!data || typeof data !== 'object') {
    return <ErrorBox message="Result data could not be loaded." onRetry={reload} />;
  }

  let active = results.find((r) => r.semesterId === selected) || results[results.length - 1];

  const totalCredits = results.reduce((n, r) => n + r.credits, 0);
  const earned = results.reduce((n, r) => n + r.earnedCredits, 0);
  const backlogs = results.flatMap((r) => r.backlogs.length ? r.backlogs : r.subjects.filter((s) => !s.pass && !s.pending));
  const allSubjects = results.flatMap((r) => r.subjects);

  const downloadPdf = async () => {
    if (!active) return;
    setDownloadError('');
    try {
      await downloadFile(
        `/api/results/me/${encodeURIComponent(active.semesterId)}/pdf`,
        `marksheet-${active.semesterId}.pdf`
      );
    } catch (err) {
      setDownloadError(err?.response?.data?.message || 'Could not download the result PDF.');
    }
  };

  try {
    return (
      <>
        <PageHeader
          title="Results"
          subtitle="Marks, grades, SGPA / CGPA and published result records"
          action={active && (
            <div className="row-actions">
              <button className="btn primary" onClick={downloadPdf}>Download marksheet PDF</button>
              <button className="btn ghost" onClick={() => setPrinting(true)}>Print / save as PDF</button>
            </div>
          )}
        />

        <Alert type="error" message={downloadError} onClose={() => setDownloadError('')} />

        {!results.length ? (
          <Card><Empty message="Results have not been published yet." /></Card>
        ) : (
          <>
            <div className="stat-grid four">
              <StatCard label="CGPA" value={display(view.cgpa)} hint={`${results.length} semester(s)`} tone="primary" />
              <StatCard label={active ? `SGPA · ${active.semesterName}` : 'SGPA'} value={display(active?.sgpa)} tone="teal" />
              <StatCard label="Credits earned" value={`${earned}/${totalCredits}`} tone="violet" />
              <StatCard label="Backlogs" value={backlogs.length} hint={backlogs.length ? 'Subjects to clear' : 'None'} tone={backlogs.length ? 'rose' : 'teal'} />
            </div>

            <div className="pt-chips">
              {results.map((r) => (
                <button
                  key={r.semesterId}
                  className={`pt-chip ${active?.semesterId === r.semesterId ? 'active' : ''}`}
                  onClick={() => setSelected(r.semesterId)}
                >
                  {r.semesterName} · SGPA {display(r.sgpa)}
                </button>
              ))}
            </div>

            {active && (
              <>
                <Card style={{ marginBottom: 16 }}>
                  <div className="identity-grid">
                    <span><small>Student</small><strong>{display(view.student.name)}</strong></span>
                    <span><small>Roll number</small><strong>{display(view.student.rollno)}</strong></span>
                    <span><small>Enrolment no.</small><strong>{display(view.student.enroll)}</strong></span>
                    <span><small>Department</small><strong>{display(view.student.department)}</strong></span>
                    <span><small>Programme</small><strong>{display(view.student.courseName)}</strong></span>
                    <span><small>Batch</small><strong>{display(active.batch || view.student.session)}</strong></span>
                    <span><small>Academic year</small><strong>{display(active.academicYear)}</strong></span>
                    <span><small>Semester</small><strong>{display(active.semesterName)}</strong></span>
                    <span><small>Examination</small><strong>{display(active.examinationName || view.examTitle)}</strong></span>
                    <span><small>Examination type</small><strong>{display(active.examinationType)}</strong></span>
                  </div>
                </Card>

                <Card>
                  <div className="card-title">
                    <h2>{active.semesterName}</h2>
                    <span>
                      {active.publishedAt ? `Published ${fmtDate(active.publishedAt)}` : 'Awaiting publication'}
                      {' · '}{display(active.overallStatus || active.finalStatus)}
                      {active.revised && ` · Revised v${display(active.version)} (was v${display(active.previousVersion)})`}
                      {active.revisionReason ? ` · ${active.revisionReason}` : ''}
                    </span>
                  </div>
                  <ResultTable result={active} />

                  <div className="result-summary">
                    <span>Overall % <strong>{display(active.overallPercentage)}</strong></span>
                    <span>SGPA <strong>{display(active.sgpa)}</strong></span>
                    <span>CGPA <strong>{display(view.cgpa)}</strong></span>
                    <span>Result <strong>{display(active.resultStatus || (active.passed ? 'Pass' : 'Backlog'))}</strong></span>
                    <span>Backlogs <strong>{backlogs.length}</strong></span>
                  </div>
                  {!!backlogs.length && (
                    <div className="pt-hint warn" style={{ marginTop: 12 }}>
                      Backlog / supplementary subjects: {backlogs.map((b) => `${b.subjectId}${b.name ? ` (${b.name})` : ''}`).join(', ')}
                    </div>
                  )}
                  {active.pending && (
                    <div className="pt-hint warn" style={{ marginTop: 12 }}>
                      Final result is pending — external marks are awaited for one or more papers. Pending marks are not treated as zero.
                    </div>
                  )}
                  {active.withheld && (
                    <div className="pt-hint bad" style={{ marginTop: 12 }}>
                      This result is withheld by the examination authority. Marks are not disclosed.
                    </div>
                  )}
                </Card>
              </>
            )}

            {results.length > 1 && (
              <Card style={{ marginTop: 16 }}>
                <div className="card-title"><h2>Previous semester results</h2><span>{results.length - 1} earlier record(s)</span></div>
                {results.filter((r) => r.semesterId !== active?.semesterId).map((r) => (
                  <div key={r.semesterId} className="past-result">
                    <span><strong>{r.semesterName}</strong> · {display(r.academicYear)}</span>
                    <span>SGPA {display(r.sgpa)} · {display(r.overallStatus || r.finalStatus)}</span>
                    <span>Published {r.publishedAt ? fmtDate(r.publishedAt) : '—'}</span>
                    <span>{r.subjects.length} subject(s)</span>
                  </div>
                ))}
              </Card>
            )}
          </>
        )}

        {printing && active && (
          <Modal title="Marksheet" onClose={() => setPrinting(false)} width={900}>
            <div className="print-area">
              <div className="doc">
                <div className="doc-head">
                  <div>
                    <h2>{view.institutionName || 'Institution'}</h2>
                    <p>{view.student.department}</p>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <strong>{active.semesterName}</strong>
                    <p>{active.publishedAt ? `Published ${fmtDate(active.publishedAt)}` : 'Provisional'}</p>
                  </div>
                </div>
                <div className="doc-title">Statement of marks</div>
                <div className="doc-grid">
                  <div><span>Name</span><strong>{view.student.name}</strong></div>
                  <div><span>Roll number</span><strong>{view.student.rollno}</strong></div>
                  {view.student.enroll && <div><span>Enrolment no.</span>{view.student.enroll}</div>}
                  <div><span>Course</span>{view.student.courseName}</div>
                  <div><span>Batch</span>{display(active.batch)}</div>
                  <div><span>Academic year</span>{display(active.academicYear)}</div>
                  <div><span>Examination</span>{display(active.examinationName)}</div>
                </div>
                <ResultTable result={active} />
                <div className="doc-total">
                  <span>Overall % <strong>{display(active.overallPercentage)}</strong></span>
                  <span>SGPA <strong>{display(active.sgpa)}</strong></span>
                  <span>CGPA <strong>{display(view.cgpa)}</strong></span>
                  <span>Result <strong>{display(active.resultStatus || (active.passed ? 'PASS' : 'BACKLOG'))}</strong></span>
                </div>
                <p className="doc-note">Computer generated statement from the published result record. The official marksheet is issued by the examination office.</p>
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
  } catch (renderError) {
    // A rendering failure must never blank the whole portal.
    return (
      <>
        <PageHeader title="Results" subtitle="Marks, grades and SGPA / CGPA" />
        <ErrorBox
          message="The result record could not be displayed. Please retry or contact the examination office."
          onRetry={reload}
        />
      </>
    );
  }
}

function ResultTable({ result }) {
  const components = asArray(result?.components);
  const subjects = asArray(result?.subjects);
  const internalParts = asArray(result?.internalParts);

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Subject</th>
            <th>Credits</th>
            {components.map((c, i) => (
              <th key={c.key || i} style={{ textAlign: 'center' }}>{c.name} ({c.max})</th>
            ))}
            <th style={{ textAlign: 'center' }}>Total</th>
            <th style={{ textAlign: 'center' }}>%</th>
            <th style={{ textAlign: 'center' }}>Grade</th>
            <th style={{ textAlign: 'center' }}>Points</th>
            <th style={{ textAlign: 'center' }}>Status</th>
          </tr>
        </thead>
        <tbody>
          {subjects.length === 0 && (
            <tr><td colSpan={7 + components.length} className="muted">No subjects in this published result.</td></tr>
          )}
          {subjects.map((s, i) => {
            const parts = asArray(s.parts);
            const byKey = Object.fromEntries(parts.map((p) => [p.key, p]));
            return (
              <tr key={s.subjectId || i}>
                <td className="mono">{display(s.subjectCode || s.subjectId)}</td>
                <td>{display(s.name || s.subjectName)}</td>
                <td>{display(s.credits)}</td>
                {components.map((c, ci) => (
                  <td key={c.key || ci} style={{ textAlign: 'center' }}>
                    {s.withheld ? 'Withheld' : s.pending && /external|end/i.test(c.key)
                      ? 'Awaited'
                      : display(byKey[c.key]?.score ?? (asNumber(s.internal) !== null && /internal/i.test(c.key) ? s.internal : null))}
                  </td>
                ))}
                <td style={{ textAlign: 'center' }}>
                  <strong>{s.withheld ? 'Withheld' : s.pending ? 'Awaited' : s.absent ? 'AB' : `${display(s.total)}/${display(s.max)}`}</strong>
                </td>
                <td style={{ textAlign: 'center' }}>{display(s.percentage)}</td>
                <td style={{ textAlign: 'center' }}>
                  <span className={`badge ${s.pass ? 'success' : s.pending ? 'warning' : 'danger'}`}>{display(s.grade)}</span>
                </td>
                <td style={{ textAlign: 'center' }}>{display(s.points)}</td>
                <td style={{ textAlign: 'center' }}>
                  <span className={`badge ${s.pass ? 'success' : s.pending ? 'warning' : 'danger'}`}>{display(s.status)}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {internalParts.length > 0 && (
        <div className="result-breakdown">
          <small>Internal assessment breakup (published): </small>
          {internalParts.map((p, i) => (
            <span key={p.key || i}>{p.name} {display(p.score)}/{display(p.max)} </span>
          ))}
        </div>
      )}
    </div>
  );
}

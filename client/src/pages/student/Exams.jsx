import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { apiMessage, downloadFile } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Card, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';
import { fmtDate, fileUrl, rupees } from '../../utils/format';
import '../../styles/portal.css';

const TABS = [
  { key: 'registration', label: 'Exam registration' },
  { key: 'schedule', label: 'Date sheet' },
  { key: 'admit', label: 'Admit card' },
  { key: 'requests', label: 'My requests' }
];

const ADMIT_TONE = {
  'Available': 'ok',
  'Reissued': 'ok',
  'On hold': 'bad',
  'Not issued yet': 'warn'
};

const CORRECTION_FIELDS = ['Name', 'Photo', 'Roll number', 'Enrolment number', 'Programme', 'Semester', 'Papers', 'Centre'];

export default function Exams() {
  const options = useFetch('/api/student/exam-options');
  const [params, setParams] = useSearchParams();
  const [filters, setFilters] = useState({ academicYear: '', semesterId: '', sessionId: '' });
  const [tab, setTab] = useState(params.get('tab') || 'registration');
  const [selected, setSelected] = useState([]);
  const selectionDirty = useRef(false);
  const [selectionConflict, setSelectionConflict] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCard, setShowCard] = useState(false);
  const [showAck, setShowAck] = useState(false);
  const [correction, setCorrection] = useState(null);
  const appliedDefaults = useRef(false);

  useEffect(() => {
    if (appliedDefaults.current || !options.data) return;
    appliedDefaults.current = true;
    const d = options.data;
    const academicYear = params.get('year') || d.academicYears[0] || '';
    const semesterId = params.get('semesterId') || d.student.semesterId || d.semesters[0]?.semesterId || '';
    const matching = d.sessions.filter((s) =>
      (!academicYear || s.academicYear === academicYear) && (!semesterId || s.semesterId === semesterId));
    const sessionId = params.get('sessionId') || matching[0]?.sessionId || '';
    setFilters({ academicYear, semesterId, sessionId });
    if (params.get('tab')) setTab(params.get('tab'));
  }, [options.data]);

  // A notification opened while this page is already showing changes only the
  // query string; follow its session and tab.
  const linkKey = `${params.get('sessionId') || ''}|${params.get('tab') || ''}`;
  const seenLink = useRef(linkKey);
  useEffect(() => {
    if (seenLink.current === linkKey || !options.data) return;
    seenLink.current = linkKey;
    const sessionId = params.get('sessionId');
    if (sessionId) {
      const session = options.data.sessions.find((s) => s.sessionId === sessionId);
      setFilters((current) => ({
        academicYear: session?.academicYear ?? current.academicYear,
        semesterId: session?.semesterId ?? current.semesterId,
        sessionId
      }));
    }
    if (params.get('tab')) setTab(params.get('tab'));
  }, [linkKey, options.data]);

  const overview = useFetch(
    filters.sessionId ? `/api/student/exams?sessionId=${encodeURIComponent(filters.sessionId)}` : '',
    {
      enabled: Boolean(filters.sessionId),
      events: ['admitCard.published', 'admitCard.revoked', 'exam.schedule.updated', 'notification.created'],
      refetchOnFocus: true,
      refetchOnReconnect: true
    }
  );

  useEffect(() => {
    const d = overview.data;
    if (!d) return;
    if (selectionDirty.current) setSelectionConflict(true);
    else setSelected((d.registration?.papers || []).map((p) => p.subjectId));
    if (params.get('admit') === 'open' && ['Available', 'Reissued'].includes(d.admit?.status)) setShowCard(true);
  }, [overview.data]);

  const allSessions = options.data?.sessions || [];
  const yearSessions = allSessions.filter((s) =>
    (!filters.academicYear || s.academicYear === filters.academicYear) &&
    (!filters.semesterId || s.semesterId === filters.semesterId));
  const semesters = options.data?.semesters || [];

  const changeFilter = (key, value) => {
    const next = { ...filters, [key]: value };
    if (key !== 'sessionId') {
      const matching = allSessions.filter((s) =>
        (!next.academicYear || s.academicYear === next.academicYear) &&
        (!next.semesterId || s.semesterId === next.semesterId));
      next.sessionId = matching[0]?.sessionId || '';
    }
    setFilters(next);
    selectionDirty.current = false;
    setSelectionConflict(false);
    setSelected([]);
    setShowCard(false);
    setParams({
      ...(next.academicYear ? { year: next.academicYear } : {}),
      ...(next.semesterId ? { semesterId: next.semesterId } : {}),
      ...(next.sessionId ? { sessionId: next.sessionId } : {}),
      ...(tab !== 'registration' ? { tab } : {})
    }, { replace: true });
  };

  const switchTab = (key) => {
    setTab(key);
    setParams({
      ...(filters.academicYear ? { year: filters.academicYear } : {}),
      ...(filters.semesterId ? { semesterId: filters.semesterId } : {}),
      ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
      ...(key !== 'registration' ? { tab: key } : {})
    }, { replace: true });
  };

  const submitForm = async (event) => {
    event.preventDefault();
    if (selectionConflict) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api.post('/api/student/exams/register', { sessionId: filters.sessionId, subjectIds: selected });
      setMessage('Exam form submitted. Acknowledgement generated.');
      selectionDirty.current = false;
      overview.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not submit exam form'));
    } finally {
      setBusy(false);
    }
  };

  const submitCorrection = async (event) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const body = new FormData();
      body.append('sessionId', filters.sessionId);
      body.append('field', correction.field);
      body.append('currentValue', correction.currentValue || '');
      body.append('requestedValue', correction.requestedValue || '');
      body.append('reason', correction.reason);
      if (correction.documentFile) body.append('document', correction.documentFile);
      await api.post('/api/student/exams/admit-correction', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      setCorrection(null);
      setMessage('Correction request sent to the Exam Cell.');
      overview.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not submit correction request'));
    } finally {
      setBusy(false);
    }
  };

  // A failed download (card revoked, on hold, server error) is shown, never swallowed (C5).
  const downloadAdmit = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      await downloadFile(`/api/admit/pdf?sessionId=${encodeURIComponent(overview.data?.session?.sessionId || '')}`,
        `admit-card-v${overview.data?.admit?.version}.pdf`);
    } catch (err) {
      setError(apiMessage(err, 'Could not download the admit card'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  };

  if (options.loading) return <Loading />;
  if (options.error) return <ErrorBox message={options.error} onRetry={options.reload} />;

  const d = overview.data;
  const admitStatus = d?.admit?.status || 'Not issued yet';
  const registrationStatus = d?.registration?.status || 'Not submitted';

  return (
    <>
      <PageHeader
        title="Exams & Results"
        subtitle="Registration, date sheet, admit card and exam requests"
        action={<Link className="btn ghost" to="/student/results">View results →</Link>}
      />

      <Alert type="success" message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      {selectionConflict && <div role="alert">Exam information changed. Your paper selections are preserved; reload before submitting.
        <button className="btn ghost" onClick={() => {
          selectionDirty.current = false;
          setSelectionConflict(false);
          setSelected((overview.data?.registration?.papers || []).map((p) => p.subjectId));
        }}>Discard selections and load latest</button>
      </div>}

      {/* Year / semester / session selection */}
      <Card style={{ marginBottom: 16 }}>
        <div className="pt-toolbar">
          <Field label="Academic year">
            <select value={filters.academicYear} onChange={(e) => changeFilter('academicYear', e.target.value)}>
              <option value="">Select year</option>
              {(options.data.academicYears || []).map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </Field>
          <Field label="Semester">
            <select value={filters.semesterId} onChange={(e) => changeFilter('semesterId', e.target.value)}>
              <option value="">Select semester</option>
              {semesters.map((s) => <option key={s.semesterId} value={s.semesterId}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Exam session">
            <select value={filters.sessionId} onChange={(e) => changeFilter('sessionId', e.target.value)}>
              <option value="">Select session</option>
              {yearSessions.map((s) => <option key={s.sessionId} value={s.sessionId}>{s.name}</option>)}
            </select>
          </Field>
          <div className="spacer" />
          <span className="muted-sm">
            {allSessions.length ? `${yearSessions.length} session(s) available` : 'No exam sessions announced yet'}
          </span>
        </div>
        {!filters.sessionId && (
          <div className="pt-hint warn">Select an exam session to see your form, schedule and admit card.</div>
        )}
      </Card>

      {filters.sessionId && (overview.loading || !d) && <Loading />}
      {filters.sessionId && overview.error && <ErrorBox message={overview.error} onRetry={overview.reload} />}

      {filters.sessionId && d && (
        <>
          <div className="stat-grid four exam-stats">
            <StatCard label="Exam form" value={registrationStatus} hint={d.window.message} tone={registrationStatus === 'Approved' ? 'teal' : registrationStatus === 'Rejected' ? 'rose' : 'primary'} />
            <StatCard label="Admit card" value={admitStatus} hint={d.admit.reasons[0] || `Version ${d.admit.version || 0}`} tone={admitStatus === 'Available' || admitStatus === 'Reissued' ? 'teal' : admitStatus === 'On hold' ? 'rose' : 'neutral'} />
            <StatCard label="Papers" value={d.schedule.length || d.papers.length} hint={d.registration ? `${d.registration.papers.length} registered` : 'Not registered yet'} tone="primary" />
            <StatCard label="Exam fee" value={rupees(d.session?.examFee || 0)} hint={d.window.deadline ? `Due ${fmtDate(d.window.deadline)}` : 'As notified'} tone="primary" />
          </div>

          {/* Status banner with reasons and next actions */}
          <div className={`pt-banner ${ADMIT_TONE[admitStatus] || 'warn'}`}>
            <div>
              <h2>Admit card · {admitStatus}</h2>
              <p>
                {admitStatus === 'Available' || admitStatus === 'Reissued'
                  ? `Issued${d.admit.issuedAt ? ` on ${fmtDate(d.admit.issuedAt)}` : ''} · version ${d.admit.version}. Only approved details are printed.`
                  : d.admit.reasons[0] || 'Complete the steps below to get your card.'}
              </p>
              {d.admit.reasons.length > 1 && (
                <ul>{d.admit.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
              )}
              {!!d.admit.nextActions.length && (
                <div className="row-actions" style={{ marginTop: 10 }}>
                  {d.admit.nextActions.map((a, i) => (
                    a.to.startsWith('/')
                      ? <Link key={i} className="btn small ghost" to={a.to}>{a.label}</Link>
                      : <button key={i} className="btn small ghost" onClick={() => switchTab(a.to)}>{a.label}</button>
                  ))}
                </div>
              )}
            </div>
            <div className="row-actions">
              {['Available', 'Reissued'].includes(admitStatus) && (
                <>
                  <button
                    className="btn primary"
                    onClick={downloadAdmit}
                  >Download PDF</button>
                  <button className="btn ghost" onClick={() => setShowCard(true)}>Print / save as PDF</button>
                </>
              )}
              <button className="btn ghost" onClick={() => switchTab('admit')}>Card details</button>
            </div>
          </div>

          <div className="tabs exam-tabs">
            {TABS.map((t) => (
              <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => switchTab(t.key)}>
                {t.label}
                {t.key === 'requests' && d.corrections.length > 0 && <span className="tab-count">{d.corrections.length}</span>}
              </button>
            ))}
          </div>

          {/* ---------------- Registration ---------------- */}
          {tab === 'registration' && (
            <div className="exam-grid">
              <Card>
                <div className="card-title">
                  <h2>Exam form</h2>
                  <span className={`badge ${d.window.open ? 'success' : 'neutral'}`}>{d.window.status}</span>
                </div>
                <div className={`pt-hint ${d.window.open ? 'info' : 'warn'}`}>{d.window.message}</div>
                <p className="muted-sm exam-window">
                  {d.window.openAt && <>Opens {fmtDate(d.window.openAt)} · </>}
                  {d.window.deadline && <>Deadline {fmtDate(d.window.deadline)}</>}
                  {!d.window.openAt && !d.window.deadline && 'No dates published for this session.'}
                </p>

                <div className="pt-section-title"><h2>Eligible papers</h2><span>{d.papers.length} available</span></div>
                {d.papers.length === 0 ? (
                  <div className="state-box muted"><p>No papers are available for this session.</p></div>
                ) : (
                  <form onSubmit={submitForm} className="paper-list">
                    {d.papers.map((p) => {
                      const checked = selected.includes(p.subjectId);
                      const locked = !d.window.open || ['Approved'].includes(registrationStatus);
                      return (
                        <label key={p.subjectId} className={`paper-row ${checked ? 'selected' : ''} ${locked ? 'locked' : ''}`}>
                          <input
                            type="checkbox" checked={checked} disabled={locked}
                            onChange={(e) => { selectionDirty.current = true; setSelected((prev) => e.target.checked
                              ? [...prev, p.subjectId]
                               : prev.filter((id) => id !== p.subjectId)); }}
                          />
                          <span className="paper-info">
                            <span className="pt-code">{p.paperCode}</span>
                            <strong>{p.subjectName}</strong>
                            <span className={`badge ${p.type === 'Backlog' ? 'warning' : 'primary'}`}>{p.type}</span>
                            {p.credits > 0 && <small>{p.credits} credits</small>}
                          </span>
                        </label>
                      );
                    })}
                    <div className="form-actions">
                      <button className="btn primary" disabled={busy || !d.window.open || !selected.length || registrationStatus === 'Approved'}>
                        {busy ? 'Submitting…' : registrationStatus === 'Approved' ? 'Form approved' : 'Submit exam form'}
                      </button>
                      <span className="muted-sm">{selected.length} paper(s) selected · fee {rupees(d.session?.examFee || 0)}</span>
                    </div>
                  </form>
                )}
              </Card>

              <Card>
                <div className="card-title"><h2>Submission status</h2></div>
                {d.registration ? (
                  <dl className="pt-kv">
                    <div><dt>Acknowledgement</dt><dd className="mono">{d.registration.acknowledgementNo}</dd></div>
                    <div><dt>Submitted</dt><dd>{fmtDate(d.registration.submittedAt, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</dd></div>
                    <div><dt>Status</dt><dd><span className={`badge ${d.registration.status === 'Approved' ? 'success' : d.registration.status === 'Rejected' ? 'danger' : 'warning'}`}>{d.registration.status}</span></dd></div>
                    <div><dt>Papers</dt><dd>{d.registration.papers.length}</dd></div>
                    {d.registration.remark && <div><dt>Remark</dt><dd>{d.registration.remark}</dd></div>}
                    {d.registration.reviewedBy && <div><dt>Reviewed by</dt><dd>{d.registration.reviewedBy}</dd></div>}
                  </dl>
                ) : (
                  <div className="state-box muted"><p>You have not submitted an exam form for this session.</p></div>
                )}
                {d.registration && (
                  <div className="card-foot">
                    <button className="btn ghost block" onClick={() => setShowAck(true)}>Print acknowledgement</button>
                  </div>
                )}
                <div className="pt-hint info" style={{ marginTop: 14 }}>
                  Your form goes to the Exam Cell for approval. The admit card is only issued after approval and eligibility checks.
                </div>
              </Card>
            </div>
          )}

          {/* ---------------- Date sheet ---------------- */}
          {tab === 'schedule' && (
            <Card>
              <div className="card-title">
                <h2>Published date sheet</h2>
                <span>{d.session?.schedulePublished ? `${d.schedule.length} paper(s)` : 'Not published'}</span>
              </div>
              {!d.session?.schedulePublished ? (
                <div className="state-box muted"><p>The date sheet for this session has not been published yet.</p></div>
              ) : (
                <DataTable
                  rows={d.schedule}
                  empty="No papers in the published date sheet"
                  columns={[
                    { key: 'paperCode', label: 'Paper code', render: (r) => <span className="pt-code">{r.paperCode || r.subjectId}</span> },
                    { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId },
                    { key: 'type', label: 'Type', render: (r) => <span className={`badge ${r.examType === 'Backlog' ? 'warning' : 'primary'}`}>{r.examType || 'Regular'}</span> },
                    { key: 'date', label: 'Date', render: (r) => fmtDate(r.date, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) },
                    { key: 'time', label: 'Timing', render: (r) => r.time || '—' },
                    { key: 'reportingTime', label: 'Reporting', render: (r) => r.reportingTime || '—' },
                    { key: 'venue', label: 'Venue', render: (r) => r.venue || r.room || '—' }
                  ]}
                />
              )}
            </Card>
          )}

          {/* ---------------- Admit card ---------------- */}
          {tab === 'admit' && (
            <div className="exam-grid">
              <Card>
                <div className="card-title"><h2>Admit card status</h2><span>{d.session?.name || '—'}</span></div>
                <div className={`admit-status ${ADMIT_TONE[admitStatus] || 'warn'}`}>
                  <strong>{admitStatus}</strong>
                  <small>
                    {admitStatus === 'On hold'
                      ? (d.admit.reasons.join(' · ') || 'Held by the Exam Cell')
                      : ['Available', 'Reissued'].includes(admitStatus)
                        ? `Version ${d.admit.version} · issued by ${d.admit.issuedBy || 'Exam Cell'}`
                        : (d.admit.reasons[0] || 'Awaiting Exam Cell action')}
                  </small>
                </div>
                <dl className="pt-kv">
                  <div><dt>Session</dt><dd>{d.session?.name || '—'}</dd></div>
                  <div><dt>Release date</dt><dd>{d.session?.admitReleaseDate ? fmtDate(d.session.admitReleaseDate) : 'Not fixed'}</dd></div>
                  <div><dt>Registered papers</dt><dd>{d.registration?.papers?.length || 0}</dd></div>
                  <div><dt>Card version</dt><dd>{d.admit.version || '—'}</dd></div>
                </dl>
                <div className="card-foot">
                  {['Available', 'Reissued'].includes(admitStatus) && (
                    <>
                      <button
                        className="btn primary"
                        onClick={downloadAdmit}
                      >Download PDF</button>
                      <button className="btn ghost" onClick={() => setShowCard(true)}>Print / save as PDF</button>
                    </>
                  )}
                  <button
                    className="btn ghost" disabled={!['Available', 'Reissued'].includes(admitStatus)}
                    onClick={() => setCorrection({ field: 'Name', currentValue: d.admit.snapshot?.name || d.student.name, requestedValue: '', reason: '', documentFile: null })}
                  >
                    Report a correction
                  </button>
                </div>
                <div className="pt-hint info" style={{ marginTop: 14 }}>
                  Only officially assigned details are printed. If something is wrong, raise a correction from this card — the Exam Cell will review it and reissue a revised version.
                </div>
              </Card>

              <Card>
                <div className="card-title"><h2>Card instructions</h2><span>Read before the exam</span></div>
                <p className="exam-instructions">{d.session?.instructions || 'Reach the examination centre 15 minutes before the reporting time. Carry your college ID and this admit card. Mobile phones and electronic devices are not permitted.'}</p>
                <div className="pt-hint warn" style={{ marginTop: 12 }}>
                  {d.settings.admitRequireFees ? 'A fee hold applies when dues are pending. ' : ''}
                  {d.settings.admitRequireAttendance ? 'Attendance shortage can place the card on hold. ' : ''}
                  {(d.settings.admitRequireFees || d.settings.admitRequireAttendance) ? 'Resolve the reason shown above to get your card.' : 'No automatic eligibility holds are configured.'}
                </div>
              </Card>
            </div>
          )}

          {/* ---------------- Requests ---------------- */}
          {tab === 'requests' && (
            <Card>
              <div className="card-title">
                <h2>My admit card requests</h2>
                <button
                  className="btn primary small"
                  disabled={!['Available', 'Reissued'].includes(admitStatus)}
                  onClick={() => setCorrection({ field: 'Name', currentValue: d.admit.snapshot?.name || d.student.name, requestedValue: '', reason: '', documentFile: null })}
                >+ New correction</button>
              </div>
              <DataTable
                rows={d.corrections}
                empty="No correction requests raised for this exam session"
                columns={[
                  { key: 'reference', label: 'Reference', render: (r) => <span className="mono">{r.reference}</span> },
                  { key: 'field', label: 'Field' },
                  { key: 'submitted', label: 'Submitted', render: (r) => fmtDate(r.createdAt) },
                  { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Approved' ? 'success' : r.status === 'Rejected' ? 'danger' : 'warning'}`}>{r.status}</span> },
                  { key: 'reviewer', label: 'Next role', render: (r) => r.nextRole || '—' },
                  { key: 'remark', label: 'Remark', render: (r) => r.remark || '—' }
                ]}
              />
            </Card>
          )}
        </>
      )}

      {/* Admit card document */}
      {showCard && d && (
        <Modal title={`Admit card · version ${d.admit.version}`} onClose={() => setShowCard(false)} width={880}>
          <div className="print-area">
            <div className="doc">
              <div className="doc-head">
                <div>
                  <h2>{d.admit.snapshot?.institutionName || d.settings.institutionName}</h2>
                  <p>{d.admit.snapshot?.session || d.session?.name}</p>
                </div>
                <div className="doc-photo">
                  {d.admit.snapshot?.photo || d.student.photo
                    ? <img src={fileUrl(d.admit.snapshot?.photo || d.student.photo)} alt="Student" />
                    : 'Affix photo'}
                </div>
              </div>
              <div className="doc-title">Admit card · {d.admit.snapshot?.examTitle || d.settings.examTitle}</div>
              <div className="doc-grid">
                <div><span>Name</span><strong>{d.admit.snapshot?.name || d.student.name}</strong></div>
                <div><span>Roll number</span><strong>{d.student.rollno}</strong></div>
                <div><span>Enrolment no.</span><strong>{d.admit.snapshot?.enrollmentNo || d.student.enroll || '—'}</strong></div>
                <div><span>Programme</span><strong>{d.admit.snapshot?.programme || d.student.courseName}</strong></div>
                <div><span>Semester</span><strong>{d.admit.snapshot?.semester || d.student.semesterName}</strong></div>
                <div><span>Exam session</span><strong>{d.admit.snapshot?.session || d.session?.name}</strong></div>
                <div><span>Centre</span><strong>{d.admit.snapshot?.centre || d.session?.centre || '—'}</strong></div>
                <div><span>Version</span><strong>{d.admit.version}{d.admit.status === 'Reissued' ? ' (revised)' : ''}</strong></div>
              </div>
              <table>
                <thead><tr><th>Code</th><th>Subject</th><th>Date</th><th>Timing</th><th>Reporting</th><th>Venue</th></tr></thead>
                <tbody>
                  {(d.admit.papers || []).map((p, i) => (
                    <tr key={i}>
                      <td>{p.paperCode}</td>
                      <td>{p.subjectName}</td>
                      <td>{fmtDate(p.date)}</td>
                      <td>{p.time || '—'}</td>
                      <td>{p.reportingTime || '—'}</td>
                      <td>{p.venue || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="doc-note">{d.admit.snapshot?.instructions || 'Reach the hall before reporting time. Carry a valid ID. Electronic devices are not allowed.'}</p>
              <div className="doc-sign"><span>Student signature</span><span>Controller of examinations</span></div>
            </div>
          </div>
          <div className="doc-actions no-print">
            <button className="btn ghost" onClick={() => setShowCard(false)}>Close</button>
            <button className="btn primary" onClick={() => window.print()}>Print / Save PDF</button>
          </div>
        </Modal>
      )}

      {/* Exam form acknowledgement */}
      {showAck && d?.registration && (
        <Modal title="Exam form acknowledgement" onClose={() => setShowAck(false)} width={760}>
          <div className="print-area">
            <div className="doc">
              <div className="doc-head">
                <div><h2>{d.settings.institutionName}</h2><p>Exam registration acknowledgement</p></div>
                <div className="doc-photo">{d.student.photo ? <img src={fileUrl(d.student.photo)} alt="" /> : ''}</div>
              </div>
              <div className="doc-grid">
                <div><span>Reference</span><strong className="mono">{d.registration.acknowledgementNo}</strong></div>
                <div><span>Student</span><strong>{d.registration.name || d.student.name}</strong></div>
                <div><span>Roll number</span><strong>{d.student.rollno}</strong></div>
                <div><span>Session</span><strong>{d.session?.name}</strong></div>
                <div><span>Submitted</span><strong>{fmtDate(d.registration.submittedAt)}</strong></div>
                <div><span>Status</span><strong>{d.registration.status}</strong></div>
              </div>
              <table>
                <thead><tr><th>Code</th><th>Subject</th><th>Type</th></tr></thead>
                <tbody>{d.registration.papers.map((p, i) => (
                  <tr key={i}><td>{p.paperCode}</td><td>{p.subjectName}</td><td>{p.type}</td></tr>
                ))}</tbody>
              </table>
              <p className="doc-note">Keep this acknowledgement for your records. The Exam Cell will review your form before the admit card is issued.</p>
            </div>
          </div>
          <div className="doc-actions no-print">
            <button className="btn ghost" onClick={() => setShowAck(false)}>Close</button>
            <button className="btn primary" onClick={() => window.print()}>Print / Save PDF</button>
          </div>
        </Modal>
      )}

      {/* Correction request */}
      {correction && d && (
        <Modal title="Correct your admit card" onClose={() => setCorrection(null)}>
          <form onSubmit={submitCorrection}>
            <Alert type="error" message={error} onClose={() => setError('')} />
            <Field label="What is wrong?">
              <select value={correction.field} onChange={(e) => {
                const field = e.target.value;
                const currentValue = {
                  Name: d.admit.snapshot?.name || d.student.name,
                  Photo: 'Approved profile photo',
                  'Roll number': d.student.rollno,
                  'Enrolment number': d.admit.snapshot?.enrollmentNo || d.student.enroll,
                  Programme: d.admit.snapshot?.programme || d.student.courseName,
                  Semester: d.admit.snapshot?.semester || d.student.semesterName,
                  Papers: `${d.registration?.papers?.length || 0} registered papers`,
                  Centre: d.admit.snapshot?.centre || d.session?.centre
                }[field] || '';
                setCorrection({ ...correction, field, currentValue: String(currentValue || ''), documentFile: null });
              }}>
                {CORRECTION_FIELDS.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </Field>
            <Field label="Current value on card"><input readOnly value={correction.currentValue || '—'} /></Field>
            {correction.field !== 'Photo' && (
              <Field label="Correct value">
                <input required value={correction.requestedValue} onChange={(e) => setCorrection({ ...correction, requestedValue: e.target.value })} placeholder="Enter the correct detail" />
              </Field>
            )}
            <Field label="Reason" hint="Explain why this correction is needed">
              <textarea rows="3" required value={correction.reason} onChange={(e) => setCorrection({ ...correction, reason: e.target.value })} />
            </Field>
            {correction.field === 'Photo' ? (
              <Field label="New photo" hint="JPG or PNG. This photo is printed on the reissued card once approved.">
                <input key="photo" type="file" required accept=".jpg,.jpeg,.png" onChange={(e) => setCorrection({ ...correction, documentFile: e.target.files?.[0] || null })} />
              </Field>
            ) : (
              <Field label="Supporting document (optional)">
                <input key="document" type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setCorrection({ ...correction, documentFile: e.target.files?.[0] || null })} />
              </Field>
            )}
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setCorrection(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send to Exam Cell'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

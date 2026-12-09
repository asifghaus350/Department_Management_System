import { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const book = XLSX.read(event.target.result, { type: 'array' });
      const sheet = book.Sheets[book.SheetNames[0]];
      resolve(XLSX.utils.sheet_to_json(sheet, { defval: '' }));
    } catch (error) { reject(error); }
  };
  reader.onerror = () => reject(new Error('Could not read file'));
  reader.readAsArrayBuffer(file);
});

export default function StudentEnrolment() {
  const [tab, setTab] = useState('import');
  const students = useFetch('/api/admin/enrolments');
  const decisions = useFetch('/api/admin/enrolments/promotion-decisions');
  const corrections = useFetch('/api/admin/enrolments/profile-corrections');
  const fileRef = useRef(null);
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState(null);
  const [importResult, setImportResult] = useState(null);
  const [rollno, setRollno] = useState('');
  const [verified, setVerified] = useState(null);
  const [placement, setPlacement] = useState({ section: 'A', labGroup: 'A1', semesterId: '', batchId: '', programmeApprovalId: '' });
  const [promotion, setPromotion] = useState({ fromSemesterId: '', toSemesterId: '', effectiveDate: '', authorityRef: '', decidedBy: '', section: '', batchId: '' });
  const [transfer, setTransfer] = useState({ rollno: '', semesterId: '', section: '', labGroup: '', effectiveDate: '', authorityRef: '', decidedBy: '' });
  const [historyRoll, setHistoryRoll] = useState('');
  const [history, setHistory] = useState(null);
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  if (students.loading || corrections.loading) return <Loading />;
  if (students.error) return <ErrorBox message={students.error} onRetry={students.reload} />;

  const run = async (method, url, body, ok) => {
    setBusy(true); setMessage(''); setIssue('');
    try {
      const { data } = await api.request({ method, url, data: body });
      setMessage(ok || data.message || 'Saved');
      students.reload(); decisions.reload(); corrections.reload();
      return data;
    } catch (err) { setIssue(apiMessage(err, 'Action failed')); return null; }
    finally { setBusy(false); }
  };

  const onFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setMessage(''); setIssue(''); setPreview(null); setImportResult(null);
    try {
      const parsed = await readFile(file);
      setRows(parsed.map((row, i) => ({ ...row, row: Number(row.row) || i + 1 })));
      setFileName(file.name);
      setMessage(`${file.name} — ${parsed.length} rows ready to preview`);
    } catch (err) { setIssue(apiMessage(err, 'Could not read file')); }
  };

  return (
    <>
      <PageHeader title="Student enrolment & records" subtitle="Import preview, roll verification, placement, authority-backed promotion and historical records" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

      <div className="action-tabs">
        {[['import', 'Admission import'], ['verify', 'Verify & placement'], ['promotion', 'Transfer & promotion'], ['corrections', 'Profile corrections'], ['history', 'Record history']].map(([key, label]) => (
          <button key={key} className={`pt-chip ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>

      {tab === 'import' && (
        <>
          <Card>
            <div className="card-title"><h2>Admission list</h2><span>CSV / XLSX — preview before committing</span></div>
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={onFile} hidden />
            <div className="row-actions">
              <button className="btn ghost" onClick={() => fileRef.current?.click()}>Choose file</button>
              <button className="btn primary" disabled={busy || !rows.length} onClick={async () => {
                setBusy(true); setMessage(''); setIssue('');
                try {
                  const { data } = await api.post('/api/admin/enrolments/preview', { rows });
                  setPreview(data); setImportResult(null);
                } catch (err) { setIssue(apiMessage(err, 'Preview failed')); }
                finally { setBusy(false); }
              }}>Preview</button>
              <button className="btn primary" disabled={busy || !rows.length} onClick={async () => {
                const data = await run('post', '/api/admin/enrolments/import', { rows, fileName, defaultPassword: 'student123', authority: 'College Admin' }, 'Import complete');
                setImportResult(data);
                if (data) {
                  const next = await api.post('/api/admin/enrolments/preview', { rows });
                  setPreview(next.data);
                }
              }}>Import valid rows</button>
            </div>
            <p className="muted-sm">{fileName ? `${fileName} — ${rows.length} rows` : 'Columns: rollno, name, courseId, semesterId, section, labGroup, batchId, programmeApprovalId'}</p>
          </Card>

          {preview && (
            <>
              <div className="stat-grid three">
                <div><strong>{preview.counts.valid}</strong><span className="muted-sm"> valid</span></div>
                <div><strong>{preview.counts.duplicate}</strong><span className="muted-sm"> duplicate</span></div>
                <div><strong>{preview.counts.invalid}</strong><span className="muted-sm"> invalid</span></div>
              </div>
              <DataTable
                columns={[
                  { key: 'row', label: 'Row' }, { key: 'rollno', label: 'Roll no' }, { key: 'name', label: 'Name' },
                  { key: 'semesterId', label: 'Semester' }, { key: 'status', label: 'Status' },
                  { key: 'reason', label: 'Reason' }
                ]}
                rows={preview.rows}
                empty="No rows"
              />
            </>
          )}
          {importResult && <p className="muted-sm">{importResult.created} created · {importResult.rejected} rejected — corrected file retry is duplicate-safe.</p>}
        </>
      )}

      {tab === 'verify' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Roll-number verification & placement</h2><span>Check before assigning section / lab group</span></div>
            <div className="row-actions">
              <input value={rollno} onChange={(e) => setRollno(e.target.value)} placeholder="Roll number" />
              <button className="btn primary" disabled={busy} onClick={async () => {
                if (!rollno) return;
                const data = await run('get', `/api/admin/enrolments/verify/${encodeURIComponent(rollno)}`, undefined, 'Verification complete');
                setVerified(data);
              }}>Verify</button>
            </div>
            {verified && <p className="muted-sm">{verified.formatOk ? 'Format OK' : 'Bad format'} · {verified.exists ? 'Record exists' : 'No record'} · {verified.valid ? 'VALID' : verified.reasons.join(', ')}</p>}
            <div className="form-grid" style={{ marginTop: 12 }}>
              <Field label="Section"><input value={placement.section} onChange={(e) => setPlacement({ ...placement, section: e.target.value })} /></Field>
              <Field label="Lab group"><input value={placement.labGroup} onChange={(e) => setPlacement({ ...placement, labGroup: e.target.value })} /></Field>
              <Field label="Semester"><input value={placement.semesterId} onChange={(e) => setPlacement({ ...placement, semesterId: e.target.value })} /></Field>
              <Field label="Batch"><input value={placement.batchId} onChange={(e) => setPlacement({ ...placement, batchId: e.target.value })} /></Field>
              <Field label="Programme approval ID"><input value={placement.programmeApprovalId} onChange={(e) => setPlacement({ ...placement, programmeApprovalId: e.target.value })} /></Field>
              <div className="form-actions">
                <button className="btn primary" disabled={busy || !verified?.valid}
                  onClick={() => run('put', `/api/admin/enrolments/${encodeURIComponent(rollno)}/placement`, { ...placement, authority: 'College Admin' }, 'Placement saved')}>Save placement</button>
              </div>
            </div>
          </Card>
          <DataTable columns={[
            { key: 'rollno', label: 'Roll no' }, { key: 'name', label: 'Name' }, { key: 'courseId', label: 'Programme' },
            { key: 'semesterId', label: 'Semester' }, { key: 'section', label: 'Section' }, { key: 'labGroup', label: 'Lab' },
            { key: 'batchId', label: 'Batch' }, { key: 'enrolmentStatus', label: 'Status' }
          ]} rows={students.data || []} empty="No students yet" />
        </>
      )}

      {tab === 'promotion' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Transfer (effective date)</h2><span>Account remains active; old semester stays in history</span></div>
            <div className="form-grid">
              <Field label="Roll no"><input value={transfer.rollno} onChange={(e) => setTransfer({ ...transfer, rollno: e.target.value })} /></Field>
              <Field label="New semester"><input value={transfer.semesterId} onChange={(e) => setTransfer({ ...transfer, semesterId: e.target.value })} /></Field>
              <Field label="Section"><input value={transfer.section} onChange={(e) => setTransfer({ ...transfer, section: e.target.value })} /></Field>
              <Field label="Lab group"><input value={transfer.labGroup} onChange={(e) => setTransfer({ ...transfer, labGroup: e.target.value })} /></Field>
              <Field label="Effective date"><input type="date" value={transfer.effectiveDate} onChange={(e) => setTransfer({ ...transfer, effectiveDate: e.target.value })} /></Field>
              <Field label="Approved authority reference"><input value={transfer.authorityRef} onChange={(e) => setTransfer({ ...transfer, authorityRef: e.target.value })} /></Field>
              <Field label="Decided by"><input value={transfer.decidedBy} onChange={(e) => setTransfer({ ...transfer, decidedBy: e.target.value })} /></Field>
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', `/api/admin/enrolments/${encodeURIComponent(transfer.rollno)}/transfer`, transfer, 'Transfer applied')}>Apply transfer</button></div>
            </div>
          </Card>
          <Card className="form-card">
            <div className="card-title"><h2>Academic promotion</h2><span>Designated authority decides; College Admin applies</span></div>
            <div className="form-grid">
              <Field label="From semester"><input value={promotion.fromSemesterId} onChange={(e) => setPromotion({ ...promotion, fromSemesterId: e.target.value })} /></Field>
              <Field label="To semester"><input value={promotion.toSemesterId} onChange={(e) => setPromotion({ ...promotion, toSemesterId: e.target.value })} /></Field>
              <Field label="Effective date"><input type="date" value={promotion.effectiveDate} onChange={(e) => setPromotion({ ...promotion, effectiveDate: e.target.value })} /></Field>
              <Field label="Authority reference"><input value={promotion.authorityRef} onChange={(e) => setPromotion({ ...promotion, authorityRef: e.target.value })} /></Field>
              <Field label="Decided by"><input value={promotion.decidedBy} onChange={(e) => setPromotion({ ...promotion, decidedBy: e.target.value })} /></Field>
              <Field label="Section (optional)"><input value={promotion.section} onChange={(e) => setPromotion({ ...promotion, section: e.target.value })} /></Field>
              <Field label="Batch (optional)"><input value={promotion.batchId} onChange={(e) => setPromotion({ ...promotion, batchId: e.target.value })} /></Field>
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', '/api/admin/enrolments/promotion-decision', promotion, 'Promotion decision recorded')}>Record decision</button></div>
            </div>
          </Card>
          <DataTable
            columns={[
              { key: 'reference', label: 'Reference' }, { key: 'fromSemesterId', label: 'From' }, { key: 'toSemesterId', label: 'To' },
              { key: 'effectiveDate', label: 'Effective', render: (r) => new Date(r.effectiveDate).toLocaleDateString() },
              { key: 'decidedBy', label: 'Decided by' }, { key: 'authorityRef', label: 'Authority ref' },
              { key: 'status', label: 'Status' }, { key: 'appliedCount', label: 'Applied' },
              { key: 'actions', label: '', render: (r) => r.status === 'Pending' && r.decision === 'Approved'
                ? <button className="btn small primary" disabled={busy} onClick={() => run('post', '/api/admin/enrolments/promotion-apply', { decisionId: r._id }, 'Promotion applied')}>Apply</button> : '—' }
            ]}
            rows={decisions.data || []}
            empty="No promotion decisions yet"
          />
        </>
      )}

      {tab === 'corrections' && (
        <Card>
          <div className="card-title"><h2>Official profile corrections</h2><span>Existing value, proposed value, reason and supporting document</span></div>
          <DataTable
            columns={[
              { key: 'identifier', label: 'Student' }, { key: 'field', label: 'Field' },
              { key: 'currentValue', label: 'Existing value' }, { key: 'proposedValue', label: 'Proposed value' },
              { key: 'reason', label: 'Reason' },
              { key: 'documents', label: 'Evidence', render: (r) => (r.documents || []).length ? `${r.documents.length} file(s)` : '—' },
              { key: 'verified', label: 'Verified', render: (r) => r.verified ? 'Yes' : 'No' },
              { key: 'status', label: 'Status' },
              {
                key: 'actions', label: 'Actions', render: (r) => r.status === 'pending' ? (
                  <div className="row-actions">
                    <button className="btn small ghost" disabled={busy}
                      onClick={() => run('post', `/api/admin/enrolments/profile-corrections/${r._id}/verify`, { note: 'Checked with supporting document', authority: 'College Admin' }, 'Correction verified')}>Verify</button>
                    <button className="btn small primary" disabled={busy}
                      onClick={() => run('put', `/api/profile-requests/${r._id}/review`, { status: 'approved', authority: 'College Admin', reviewNote: 'Verified with supporting document' }, 'Decision recorded')}>Approve</button>
                    <button className="btn small danger-ghost" disabled={busy}
                      onClick={() => run('put', `/api/profile-requests/${r._id}/review`, { status: 'rejected', authority: 'College Admin', reviewNote: 'Not supported by evidence' }, 'Decision recorded')}>Reject</button>
                  </div>
                ) : '—'
              }
            ]}
            rows={corrections.data || []}
            empty="No profile correction requests"
          />
        </Card>
      )}

      {tab === 'history' && (
        <Card>
          <div className="card-title"><h2>Student record history</h2><span>Old attendance, results and documents stay reachable</span></div>
          <div className="row-actions">
            <input value={historyRoll} onChange={(e) => setHistoryRoll(e.target.value)} placeholder="Roll number" />
            <button className="btn primary" disabled={busy} onClick={async () => {
              if (!historyRoll) return;
              const data = await run('get', `/api/admin/enrolments/history/${encodeURIComponent(historyRoll)}`, undefined, 'History loaded');
              setHistory(data);
            }}>Load history</button>
          </div>
          {history && (
            <>
              <p className="muted-sm">Current semester: {history.student.semesterId} · accessible: {history.accessibleSemesters.join(', ')}</p>
              <div className="stat-grid">
                {Object.entries(history.historicalRecords).map(([key, value]) => <div key={key}><strong>{value}</strong><span className="muted-sm"> {key}</span></div>)}
              </div>
              <DataTable columns={[
                { key: 'semesterId', label: 'Semester' }, { key: 'section', label: 'Section' }, { key: 'labGroup', label: 'Lab' },
                { key: 'effectiveDate', label: 'Effective', render: (r) => r.effectiveDate ? new Date(r.effectiveDate).toLocaleDateString() : '—' },
                { key: 'decisionRef', label: 'Decision ref', render: (r) => r.decisionRef || '—' }
              ]} rows={history.semesterHistory} empty="No earlier placements" />
            </>
          )}
        </Card>
      )}
    </>
  );
}

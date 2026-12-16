import { useEffect, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { useAuth } from '../../context/AuthContext';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

const roleNames = (user) => (user?.roles || []).map((entry) => entry.role);

export default function FeesExamsAuthority() {
  const { user } = useAuth();
  const mine = roleNames(user);
  const isAdmin = mine.includes('admin');
  const isAccounts = mine.includes('accounts');
  const isExamCell = mine.includes('examCell');
  const isStudent = mine.includes('student');

  const fees = useFetch('/api/admin/authority/fees', isAdmin);
  const exam = useFetch('/api/admin/authority/exam-overview', isAdmin);
  const complaints = useFetch('/api/accounts/complaints', isAccounts);
  const accountSettings = useFetch('/api/accounts/settings', isAccounts);
  const documents = useFetch('/api/document-complaints', isExamCell || isStudent);
  const [access, setAccess] = useState({ identifier: '', name: '', appointmentRef: '', permittedSettings: 'feePaymentInfo' });
  const [cell, setCell] = useState({ identifier: '', name: '', appointmentRef: '', departmentId: '' });
  const [session, setSession] = useState({ sessionId: '', name: '', academicYear: '', semesterId: '', courseId: '', centre: '', approvedBy: '' });
  const [route, setRoute] = useState({ queue: 'Accounts', verificationStatus: 'In verification' });
  const [complaint, setComplaint] = useState({ kind: 'admitCard', sessionId: '', semesterId: '', description: '' });
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [paymentInfo, setPaymentInfo] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (accountSettings.data?.feePaymentInfo !== undefined) setPaymentInfo(accountSettings.data.feePaymentInfo);
  }, [accountSettings.data?.feePaymentInfo]);

  if (fees.loading || exam.loading || complaints.loading || documents.loading || accountSettings.loading) return <Loading />;

  const run = async (method, url, body, ok) => {
    setBusy(true); setMessage(''); setIssue('');
    try {
      const { data } = await api.request({ method, url, data: body });
      setMessage(ok || data.message || 'Saved');
      fees.reload(); exam.reload(); complaints.reload(); documents.reload(); accountSettings.reload();
      return data;
    } catch (err) { setIssue(apiMessage(err, 'Action failed')); return null; }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Fees, exams & documents authority" subtitle="Active role for this login: " />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />
      <p className="muted-sm">Your authorised roles: {mine.join(', ') || '—'}</p>

      {isAdmin && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Authorised Accounts access</h2><span>Admin grants; Accounts decides payments</span></div>
            <div className="form-grid">
              {Object.keys(access).map((key) => (
                <Field key={key} label={key.replace(/Id/g, ' ID')}>
                  <input value={access[key]} onChange={(e) => setAccess({ ...access, [key]: e.target.value })} />
                </Field>
              ))}
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', '/api/admin/authority/fees', { ...access, permittedSettings: access.permittedSettings.split(',').map((s) => s.trim()).filter(Boolean) }, 'Accounts access granted')}>Grant access</button></div>
            </div>
          </Card>
          <Card className="form-card">
            <div className="card-title"><h2>Authorised Exam Cell access</h2><span>Appointment reference required</span></div>
            <div className="form-grid">
              {Object.keys(cell).map((key) => (
                <Field key={key} label={key.replace(/Id/g, ' ID')}>
                  <input value={cell[key]} onChange={(e) => setCell({ ...cell, [key]: e.target.value })} />
                </Field>
              ))}
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', '/api/admin/authority/exam-cell-access', cell, 'Exam Cell access granted')}>Grant access</button></div>
            </div>
          </Card>
          <Card className="form-card">
            <div className="card-title"><h2>Approved exam session</h2><span>Approved by / Entered by recorded</span></div>
            <div className="form-grid">
              {Object.keys(session).map((key) => (
                <Field key={key} label={key.replace(/Id/g, ' ID')}>
                  <input value={session[key]} onChange={(e) => setSession({ ...session, [key]: e.target.value })} />
                </Field>
              ))}
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', '/api/admin/authority/exam-sessions', session, 'Exam session approved')}>Approve session</button></div>
            </div>
          </Card>
          <Card>
            <div className="card-title"><h2>Accounts access records</h2><span>Permitted settings</span></div>
            <DataTable columns={[
              { key: 'identifier', label: 'User' },
              { key: 'permittedSettings', label: 'Permitted settings', render: (r) => (r.permittedSettings || []).join(', ') },
              { key: 'appointmentRef', label: 'Appointment ref' }, { key: 'status', label: 'Status' }
            ]} rows={fees.data?.permitted || []} empty="No Accounts access granted" />
          </Card>
          <Card>
            <div className="card-title"><h2>Exam Cell access records</h2><span>Designated authority</span></div>
            <DataTable columns={[
              { key: 'identifier', label: 'User' }, { key: 'scopeId', label: 'Scope' },
              { key: 'appointmentRef', label: 'Appointment ref' }, { key: 'status', label: 'Status' }
            ]} rows={exam.data?.access || []} empty="No Exam Cell access granted" />
          </Card>
        </>
      )}

      {isAccounts && (
        <>
          <Card>
            <div className="card-title"><h2>Fee complaint queue</h2><span>Reference number + verification status</span></div>
            <DataTable columns={[
              { key: 'referenceNo', label: 'Reference' }, { key: 'rollno', label: 'Student' },
              { key: 'type', label: 'Type' }, { key: 'queue', label: 'Queue' },
              { key: 'verification', label: 'Verification' }, { key: 'status', label: 'Status' },
              { key: 'actions', label: 'Route', render: (r) => (
                <div className="row-actions">
                  <select value={route.queue} onChange={(e) => setRoute({ ...route, queue: e.target.value })}>
                    {['Accounts', 'Examination', 'Technical'].map((q) => <option key={q}>{q}</option>)}
                  </select>
                  <button className="btn small primary" disabled={busy}
                    onClick={() => run('put', `/api/accounts/complaints/${r._id}/route`, route, 'Complaint routed')}>Route</button>
                </div>
              ) }
            ]} rows={complaints.data || []} empty="No complaints in queue" />
          </Card>
          <Card className="form-card">
            <div className="card-title"><h2>Payment instructions</h2><span>Shown to students with their fee account · late fine is set on each fee structure</span></div>
            <form className="form-grid" onSubmit={(e) => {
              e.preventDefault();
              run('put', '/api/accounts/settings', { feePaymentInfo: paymentInfo, note: 'Accounts update' }, 'Payment instructions saved');
            }}>
              <Field label="Bank details / UPI ID / counter hours">
                <textarea rows={3} value={paymentInfo} onChange={(e) => setPaymentInfo(e.target.value)} />
              </Field>
              <div className="form-actions"><button className="btn primary" disabled={busy}>Save payment instructions</button></div>
            </form>
          </Card>
        </>
      )}

      {isExamCell && (
        <Card>
          <div className="card-title"><h2>Document download complaints</h2><span>Admit card / result technical issues</span></div>
          <DataTable columns={[
            { key: 'referenceNo', label: 'Reference' }, { key: 'rollno', label: 'Student' },
            { key: 'kind', label: 'Document' }, { key: 'description', label: 'Issue' },
            { key: 'verification', label: 'Verification' }, { key: 'status', label: 'Status' },
            { key: 'actions', label: 'Decide', render: (r) => (
              <button className="btn small primary" disabled={busy}
                onClick={() => run('put', `/api/document-complaints/${r._id}/decide`, { status: 'Resolved', response: 'Download link verified and reissued', verificationStatus: 'Verified' }, 'Complaint resolved')}>Resolve</button>
            ) }
          ]} rows={documents.data || []} empty="No document complaints" />
        </Card>
      )}

      {isStudent && (
        <Card className="form-card">
          <div className="card-title"><h2>Admit card / result download issue</h2><span>You will get a reference number immediately</span></div>
          <div className="form-grid">
            <Field label="Document">
              <select value={complaint.kind} onChange={(e) => setComplaint({ ...complaint, kind: e.target.value })}>
                <option value="admitCard">Admit card</option><option value="result">Result</option>
              </select>
            </Field>
            <Field label="Session"><input value={complaint.sessionId} onChange={(e) => setComplaint({ ...complaint, sessionId: e.target.value })} /></Field>
            <Field label="Semester"><input value={complaint.semesterId} onChange={(e) => setComplaint({ ...complaint, semesterId: e.target.value })} /></Field>
            <Field label="Problem"><input value={complaint.description} onChange={(e) => setComplaint({ ...complaint, description: e.target.value })} /></Field>
            <div className="form-actions"><button className="btn primary" disabled={busy}
              onClick={() => run('post', '/api/student/document-complaints', complaint, 'Complaint registered')}>Submit complaint</button></div>
          </div>
        </Card>
      )}
    </>
  );
}

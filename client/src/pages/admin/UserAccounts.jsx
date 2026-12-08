import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

const ROLES = ['student', 'faculty', 'hod', 'dean', 'examCell', 'admin'];
const SENSITIVE = ['admin', 'dean', 'hod', 'examCell'];

export default function UserAccounts() {
  const [tab, setTab] = useState('accounts');
  const accounts = useFetch('/api/admin/users');
  const roles = useFetch('/api/admin/users/roles');
  const delegation = useFetch('/api/admin/users/delegation');
  const [form, setForm] = useState({
    role: 'faculty', identifier: '', name: '', password: '', departmentId: '', schoolId: '',
    email: '', appointmentRef: '', startDate: '', endDate: '', reason: ''
  });
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [allowed, setAllowed] = useState(['student', 'faculty']);

  if (accounts.loading || roles.loading || delegation.loading) return <Loading />;
  if (accounts.error) return <ErrorBox message={accounts.error} onRetry={accounts.reload} />;

  const run = async (method, url, body, ok) => {
    setBusy(true); setMessage(''); setIssue('');
    try {
      const { data } = await api.request({ method, url, data: body });
      setMessage(ok || data.message || 'Saved');
      accounts.reload(); roles.reload(); delegation.reload();
      return data;
    } catch (err) { setIssue(apiMessage(err, 'Action failed')); return null; }
    finally { setBusy(false); }
  };

  const roleField = (key = 'role') => (
    <Field label="Role">
      <select value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })}>
        {ROLES.map((role) => <option key={role}>{role}</option>)}
      </select>
    </Field>
  );
  const commonFields = (
    <>
      <Field label="Account ID"><input value={form.identifier} onChange={(e) => setForm({ ...form, identifier: e.target.value })} placeholder="FT1 / rollno / username" /></Field>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
      {roleField()}
      <Field label="Department"><input value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })} placeholder="CSE" /></Field>
      <Field label="School"><input value={form.schoolId} onChange={(e) => setForm({ ...form, schoolId: e.target.value })} placeholder="ENG" /></Field>
      <Field label="Email"><input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
      <Field label="Password"><input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="temporary password" /></Field>
      <Field label="Start date"><input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
      <Field label="End date (if known)"><input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
      {SENSITIVE.includes(form.role) && (
        <Field label="Appointment / approval reference"><input value={form.appointmentRef} onChange={(e) => setForm({ ...form, appointmentRef: e.target.value })} placeholder="APPT-2026-17" /></Field>
      )}
      <Field label="Reason / note"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
    </>
  );

  return (
    <>
      <PageHeader title="User accounts & role assignments" subtitle="Delegated grants, activation status, transfer vs. exit and acting role audit" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

      <div className="action-tabs">
        {['accounts', 'roles', 'invitations', 'delegation', 'recovery'].map((key) => (
          <button key={key} className={`pt-chip ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{key}</button>
        ))}
      </div>

      {tab === 'accounts' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Create account</h2><span>Only delegated roles can be granted · self-granting is blocked</span></div>
            <form className="form-grid" onSubmit={(e) => {
              e.preventDefault();
              run('post', '/api/admin/users', {
                ...form,
                startDate: form.startDate ? new Date(form.startDate).toISOString() : undefined,
                endDate: form.endDate ? new Date(form.endDate).toISOString() : undefined
              }, 'Account created with a role assignment');
            }}>
              {commonFields}
              <div className="form-actions"><button className="btn primary" disabled={busy}>Create account</button></div>
            </form>
          </Card>
          <DataTable
            columns={[
              { key: 'identifier', label: 'Account' },
              { key: 'name', label: 'Name' },
              { key: 'primaryRole', label: 'Primary role' },
              { key: 'roles', label: 'Authorised roles', render: (r) => (r.roles || []).map((x) => `${x.role}${x.scopeId ? `:${x.scopeId}` : ''}`).join(', ') },
              { key: 'activationStatus', label: 'Activation', render: (r) => <span className={`badge ${r.activationStatus === 'Active' ? 'success' : 'danger'}`}>{r.activationStatus}</span> },
              {
                key: 'actions', label: 'Actions', render: (r) => (
                  <div className="row-actions">
                    <button className="btn small ghost" disabled={busy}
                      onClick={() => run('put', `/api/admin/users/${r.identifier}/status`, { role: r.primaryRole, status: r.activationStatus === 'Active' ? 'Suspended' : 'Active' }, 'Activation updated')}>
                      {r.activationStatus === 'Active' ? 'Suspend' : 'Activate'}
                    </button>
                    <button className="btn small ghost" disabled={busy}
                      onClick={() => run('post', `/api/admin/users/${r.identifier}/transfer`, {
                        role: r.primaryRole, departmentId: prompt('New department ID (transfer keeps account active)') || r.departmentId,
                        schoolId: r.schoolId, reason: 'Department transfer', appointmentRef: form.appointmentRef
                      }, 'Transfer recorded; account stays active')}>Transfer</button>
                    <button className="btn small danger-ghost" disabled={busy}
                      onClick={() => run('post', `/api/admin/users/${r.identifier}/exit`, {
                        role: r.primaryRole, reason: prompt('Exit reason') || 'Institution exit'
                      }, 'Exit recorded; access revoked')}>Exit</button>
                  </div>
                )
              }
            ]}
            rows={accounts.data || []}
            empty="No accounts yet"
          />
        </>
      )}

      {tab === 'roles' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Assign another role</h2><span>An employee may hold multiple authorised roles</span></div>
            <form className="form-grid" onSubmit={(e) => {
              e.preventDefault();
              run('post', '/api/admin/users/roles', {
                ...form,
                startDate: form.startDate ? new Date(form.startDate).toISOString() : undefined,
                endDate: form.endDate ? new Date(form.endDate).toISOString() : undefined
              }, 'Role assigned');
            }}>
              {commonFields}
              <div className="form-actions"><button className="btn primary" disabled={busy}>Assign role</button></div>
            </form>
          </Card>
          <DataTable
            columns={[
              { key: 'identifier', label: 'User' }, { key: 'role', label: 'Role' },
              { key: 'scopeType', label: 'Scope' }, { key: 'scopeId', label: 'Scope ID' },
              { key: 'startDate', label: 'Start', render: (r) => r.startDate ? new Date(r.startDate).toLocaleDateString() : '—' },
              { key: 'endDate', label: 'End', render: (r) => r.endDate ? new Date(r.endDate).toLocaleDateString() : 'Open' },
              { key: 'appointmentRef', label: 'Appointment ref', render: (r) => r.appointmentRef || '—' },
              { key: 'status', label: 'Status' },
              { key: 'actions', label: '', render: (r) => r.status === 'Active'
                ? <button className="btn small ghost" disabled={busy} onClick={() => run('put', `/api/admin/users/roles/${r._id}/end`, { reason: 'Revoked from admin' }, 'Role ended')}>End</button> : '—' }
            ]}
            rows={roles.data || []}
            empty="No role assignments yet"
          />
        </>
      )}

      {tab === 'invitations' && (
        <Card className="form-card">
          <div className="card-title"><h2>Send invitation</h2><span>Invited user must accept with their own login</span></div>
          <form className="form-grid" onSubmit={(e) => {
            e.preventDefault();
            run('post', '/api/admin/users/invite', {
              ...form, note: form.reason,
              expiresAt: form.endDate ? new Date(form.endDate).toISOString() : null
            }, 'Invitation sent');
          }}>
            {commonFields}
            <div className="form-actions"><button className="btn primary" disabled={busy}>Send invitation</button></div>
          </form>
        </Card>
      )}

      {tab === 'delegation' && (
        <>
          <Card>
            <div className="card-title"><h2>My delegation</h2><span>Roles this admin may grant</span></div>
            <p>{(delegation.data?.allowedRoles || []).join(', ') || 'student, faculty'} · source: {delegation.data?.source || 'default'}</p>
          </Card>
          <Card className="form-card">
            <div className="card-title"><h2>Grant delegation</h2><span>Sensitive roles require both delegation and an appointment reference</span></div>
            <form className="form-grid" onSubmit={(e) => {
              e.preventDefault();
              run('post', '/api/admin/users/delegation', {
                identifier: form.identifier, allowedRoles: allowed,
                reference: form.appointmentRef, grantedBy: form.reason || 'Chairman', validUntil: form.endDate || null
              }, 'Delegation granted');
            }}>
              <Field label="Admin account"><input value={form.identifier} onChange={(e) => setForm({ ...form, identifier: e.target.value })} /></Field>
              <Field label="Roles allowed to grant">
                <div className="row-actions">
                  {ROLES.map((role) => (
                    <label key={role} className="muted-sm">
                      <input type="checkbox" checked={allowed.includes(role)} onChange={(e) => setAllowed((prev) => e.target.checked ? [...prev, role] : prev.filter((r) => r !== role))} /> {role}
                    </label>
                  ))}
                </div>
              </Field>
              <Field label="Appointment / delegation reference"><input value={form.appointmentRef} onChange={(e) => setForm({ ...form, appointmentRef: e.target.value })} /></Field>
              <Field label="Granted by"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Chairman / Governing body" /></Field>
              <Field label="Valid until"><input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
              <div className="form-actions"><button className="btn primary" disabled={busy}>Grant delegation</button></div>
            </form>
          </Card>
        </>
      )}

      {tab === 'recovery' && (
        <Card className="form-card">
          <div className="card-title"><h2>Initiate password recovery</h2><span>An admin still verifies identity before the password is reset</span></div>
          <form className="form-grid" onSubmit={(e) => {
            e.preventDefault();
            run('post', '/api/admin/users/recovery', form, 'Recovery request created');
          }}>
            {commonFields}
            <div className="form-actions"><button className="btn primary" disabled={busy}>Start recovery</button></div>
          </form>
        </Card>
      )}
    </>
  );
}

import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';
import FeeReceipt from '../../components/FeeReceipt';
import { FEE_TONE, fmtDate, naturalSort, rupees, toInputDate } from '../../utils/format';
import '../../styles/portal.css';

const MODES = ['Cash', 'UPI', 'Card', 'DD', 'Bank transfer', 'Cheque'];
const DEFAULT_HEADS = [
  { name: 'Tuition fee', amount: '' },
  { name: 'Examination fee', amount: '' },
  { name: 'Library fee', amount: '' }
];

export default function Fees() {
  const [tab, setTab] = useState('status');
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const [flash, setFlash] = useState('');

  if (courses.loading || semesters.loading) return <Loading />;

  const courseList = courses.data || [];
  const semesterList = [...(semesters.data || [])].sort(naturalSort);

  return (
    <>
      <PageHeader title="Fees" subtitle="Fee structures, collection and pending dues" />
      <Alert message={flash} onClose={() => setFlash('')} />
      <div className="tabs">
        <button className={tab === 'status' ? 'active' : ''} onClick={() => setTab('status')}>Fee status & collection</button>
        <button className={tab === 'structures' ? 'active' : ''} onClick={() => setTab('structures')}>Fee structures</button>
      </div>
      {tab === 'status'
        ? <FeeStatus courseList={courseList} semesterList={semesterList} onFlash={setFlash} />
        : <Structures courseList={courseList} semesterList={semesterList} onFlash={setFlash} />}
    </>
  );
}

/* ---------------- Fee status, collection, reminders ---------------- */

function FeeStatus({ courseList, semesterList, onFlash }) {
  const [filters, setFilters] = useState({ courseId: '', semesterId: '', status: '' });
  const [search, setSearch] = useState('');
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const { data, loading, error, reload } = useFetch(`/api/fees/status${query ? `?${query}` : ''}`);
  const [collect, setCollect] = useState(null);
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);

  const sems = semesterList.filter((s) => !filters.courseId || s.courseId === filters.courseId);
  const q = search.trim().toLowerCase();
  const rows = (data?.rows || []).filter((r) => !q || `${r.rollno} ${r.name}`.toLowerCase().includes(q));
  const summary = data?.summary;

  const remind = async () => {
    setBusy(true);
    try {
      const { data: res } = await api.post('/api/fees/remind', { courseId: filters.courseId, semesterId: filters.semesterId });
      onFlash(res.message);
    } catch (err) {
      onFlash(apiMessage(err, 'Could not send reminders'));
    } finally {
      setBusy(false);
    }
  };

  const exportCSV = () => {
    const head = ['Roll no', 'Name', 'Course', 'Semester', 'Total', 'Fine', 'Paid', 'Balance', 'Status', 'Due date'];
    const body = rows.map((r) => [r.rollno, r.name, r.courseId, r.semesterId, r.fee.total, r.fee.fine, r.fee.paid, r.fee.balance, r.fee.status, r.fee.dueDate ? fmtDate(r.fee.dueDate) : '']);
    const csv = [head, ...body].map((l) => l.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    link.download = 'fee-status.csv';
    link.click();
  };

  return (
    <>
      <Card style={{ marginBottom: 16 }}>
        <div className="pt-toolbar">
          <Field label="Course">
            <select value={filters.courseId} onChange={(e) => setFilters({ ...filters, courseId: e.target.value, semesterId: '' })}>
              <option value="">All courses</option>
              {courseList.map((c) => <option key={c._id} value={c.courseId}>{c.courseId} — {c.name}</option>)}
            </select>
          </Field>
          <Field label="Semester">
            <select value={filters.semesterId} onChange={(e) => setFilters({ ...filters, semesterId: e.target.value })}>
              <option value="">All semesters</option>
              {sems.map((s) => <option key={s._id} value={s.semesterId}>{s.name} ({s.semesterId})</option>)}
            </select>
          </Field>
          <Field label="Status">
            <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
              <option value="">All</option>
              <option value="due">Any balance due</option>
              <option value="Overdue">Overdue</option>
              <option value="Partial">Partial</option>
              <option value="Unpaid">Unpaid</option>
              <option value="Paid">Paid</option>
              <option value="Not set">No fee structure</option>
            </select>
          </Field>
          <Field label="Search">
            <input placeholder="Roll no or name" value={search} onChange={(e) => setSearch(e.target.value)} />
          </Field>
          <span className="spacer" />
          <button className="btn ghost" onClick={exportCSV} disabled={!rows.length}>Export CSV</button>
          <button className="btn ghost" onClick={remind} disabled={busy}>{busy ? 'Sending…' : 'Send reminders'}</button>
          <button className="btn primary" onClick={() => setCollect({ rollno: '', name: '' })}>+ Record payment</button>
        </div>
      </Card>

      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <>
          <div className="stat-grid four">
            <StatCard label="Expected" value={rupees(summary.expected)} hint="Fees + fines" tone="primary" />
            <StatCard label="Collected" value={rupees(summary.collected)} tone="teal" />
            <StatCard label="Outstanding" value={rupees(summary.outstanding)} tone="rose" />
            <StatCard label="Students with dues" value={summary.defaulters} hint={`of ${data.rows.length}`} tone="amber" />
          </div>
          <Card>
            <DataTable
              rows={rows}
              empty="No students match"
              columns={[
                { key: 'rollno', label: 'Roll no', render: (r) => <span className="pt-code">{r.rollno}</span> },
                { key: 'name', label: 'Student', render: (r) => <><strong>{r.name}</strong><div className="muted-sm">{r.courseId} · {r.semesterId || '—'}</div></> },
                { key: 'total', label: 'Fee', render: (r) => (r.fee.configured ? rupees(r.fee.total) : '—') },
                { key: 'fine', label: 'Fine', render: (r) => (r.fee.fine ? <span className="text-danger">{rupees(r.fee.fine)}</span> : '—') },
                { key: 'paid', label: 'Paid', render: (r) => rupees(r.fee.paid) },
                { key: 'balance', label: 'Balance', render: (r) => <strong className={r.fee.balance ? 'text-danger' : ''}>{rupees(r.fee.balance)}</strong> },
                { key: 'status', label: 'Status', render: (r) => <span className={`badge ${FEE_TONE[r.fee.status]}`}>{r.fee.status}</span> },
                {
                  key: 'actions', label: '', render: (r) => (
                    <div className="row-actions">
                      <button className="btn small ghost" onClick={() => setAccount(r.rollno)}>View</button>
                      {r.fee.configured && r.fee.balance > 0 && (
                        <button className="btn small primary" onClick={() => setCollect({ rollno: r.rollno, name: r.name, balance: r.fee.balance })}>Collect</button>
                      )}
                    </div>
                  )
                }
              ]}
            />
          </Card>
        </>
      )}

      {collect && (
        <CollectModal
          initial={collect}
          onClose={() => setCollect(null)}
          onSaved={(payment) => { setCollect(null); reload(); onFlash(`Payment recorded. Receipt ${payment.receiptNo}`); }}
        />
      )}
      {account && <AccountModal rollno={account} onClose={() => { setAccount(''); reload(); }} />}
    </>
  );
}

function CollectModal({ initial, onClose, onSaved }) {
  const [form, setForm] = useState({
    rollno: initial.rollno, amount: initial.balance || '', mode: 'Cash', reference: '', paidAt: toInputDate(new Date()), note: ''
  });
  const lookup = useFetch(form.rollno.length >= 3 ? `/api/fees/student/${encodeURIComponent(form.rollno)}` : '', form.rollno.length >= 3);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Ignore a stale lookup left over from a previously typed roll number.
  const acc = lookup.data?.student?.rollno === form.rollno && !lookup.loading ? lookup.data : null;

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/api/fees/payments', { ...form, amount: Number(form.amount) });
      onSaved(data);
    } catch (err) {
      setError(apiMessage(err, 'Could not record payment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Record fee payment" onClose={onClose} width={600}>
      <Alert type="error" message={error} onClose={() => setError('')} />
      <form onSubmit={save} className="form-grid">
        <Field label="Roll number">
          <input required value={form.rollno} onChange={(e) => setForm({ ...form, rollno: e.target.value.trim() })} disabled={!!initial.rollno} />
        </Field>
        <Field label="Amount (₹)">
          <input type="number" min="1" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
        </Field>
        <div className="field full">
          {lookup.loading ? <span className="muted-sm">Looking up student…</span>
            : acc ? (
              <div className={`pt-hint ${acc.summary.balance ? 'warn' : 'ok'}`}>
                <strong>{acc.student.name}</strong> · {acc.student.courseId} · {acc.student.semesterName || acc.student.semesterId}
                {' — '}
                {acc.summary.configured ? `Balance ${rupees(acc.summary.balance)} (fee ${rupees(acc.summary.total)}, paid ${rupees(acc.summary.paid)}${acc.summary.fine ? `, fine ${rupees(acc.summary.fine)}` : ''})` : 'No fee structure for this semester'}
              </div>
            ) : form.rollno.length >= 3 && lookup.error ? <span className="text-danger muted-sm">No student with this roll number</span> : null}
        </div>
        <Field label="Payment mode">
          <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
            {MODES.map((m) => <option key={m}>{m}</option>)}
          </select>
        </Field>
        <Field label="Payment date">
          <input type="date" required value={form.paidAt} onChange={(e) => setForm({ ...form, paidAt: e.target.value })} />
        </Field>
        <Field label="Reference (UTR / DD / cheque no.)">
          <input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
        </Field>
        <Field label="Note">
          <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        </Field>
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !acc}>{busy ? 'Saving…' : 'Save & generate receipt'}</button>
        </div>
      </form>
    </Modal>
  );
}

function AccountModal({ rollno, onClose }) {
  const { data, loading, error, reload } = useFetch(`/api/fees/student/${encodeURIComponent(rollno)}`);
  const [receiptId, setReceiptId] = useState('');
  const [deleting, setDeleting] = useState(null);
  const [msg, setMsg] = useState('');

  const remove = async () => {
    try {
      await api.delete(`/api/fees/payments/${deleting._id}`);
      setDeleting(null);
      reload();
    } catch (err) {
      setDeleting(null);
      setMsg(apiMessage(err, 'Could not remove payment'));
    }
  };

  return (
    <Modal title={`Fee account · ${rollno}`} onClose={onClose} width={780}>
      <Alert type="error" message={msg} onClose={() => setMsg('')} />
      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <>
          <p style={{ marginBottom: 12 }}>
            <strong>{data.student.name}</strong> · {data.student.courseName} · {data.student.semesterName || data.student.semesterId}
          </p>
          <div className="stat-grid four">
            <StatCard label="Fee" value={rupees(data.summary.total)} tone="primary" />
            <StatCard label="Fine" value={rupees(data.summary.fine)} tone="amber" />
            <StatCard label="Paid" value={rupees(data.summary.paid)} tone="teal" />
            <StatCard label="Balance" value={rupees(data.summary.balance)} tone="rose" />
          </div>
          <DataTable
            rows={data.payments}
            empty="No payments recorded"
            columns={[
              { key: 'paidAt', label: 'Date', render: (p) => fmtDate(p.paidAt) },
              { key: 'receiptNo', label: 'Receipt', render: (p) => <span className="mono">{p.receiptNo}</span> },
              { key: 'semesterId', label: 'Sem' },
              { key: 'mode', label: 'Mode' },
              { key: 'amount', label: 'Amount', render: (p) => rupees(p.amount) },
              {
                key: 'a', label: '', render: (p) => (
                  <div className="row-actions">
                    <button className="btn small ghost" onClick={() => setReceiptId(p._id)}>Receipt</button>
                    {p.mode !== 'Online' && <button className="btn small danger-ghost" onClick={() => setDeleting(p)}>Delete</button>}
                  </div>
                )
              }
            ]}
          />
        </>
      )}
      {receiptId && <FeeReceipt paymentId={receiptId} onClose={() => setReceiptId('')} />}
      {deleting && (
        <ConfirmDialog
          message={`Delete payment ${deleting.receiptNo} of ${rupees(deleting.amount)}? Use this only for a wrong entry.`}
          onConfirm={remove}
          onCancel={() => setDeleting(null)}
        />
      )}
    </Modal>
  );
}

/* ---------------- Fee structures ---------------- */

function Structures({ courseList, semesterList, onFlash }) {
  const { data, loading, error, reload } = useFetch('/api/fees/structures');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const semName = Object.fromEntries(semesterList.map((s) => [s.semesterId, s.name]));
  const courseName = Object.fromEntries(courseList.map((c) => [c.courseId, c.name]));
  const taken = new Set((data || []).map((s) => s.semesterId));
  const sems = semesterList.filter((s) => !editing?.courseId || s.courseId === editing.courseId);
  const total = (editing?.heads || []).reduce((n, h) => n + (Number(h.amount) || 0), 0);

  const openNew = () => {
    setFormError('');
    setEditing({ courseId: courseList[0]?.courseId || '', semesterId: '', session: '', heads: DEFAULT_HEADS.map((h) => ({ ...h })), dueDate: '', lateFinePerDay: 0, maxLateFine: 0, notes: '' });
  };

  const setHead = (i, key, value) => {
    const heads = editing.heads.map((h, idx) => (idx === i ? { ...h, [key]: value } : h));
    setEditing({ ...editing, heads });
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setFormError('');
    try {
      const payload = { ...editing, heads: editing.heads.filter((h) => h.name.trim()).map((h) => ({ name: h.name, amount: Number(h.amount) || 0 })) };
      if (editing._id) await api.put(`/api/fees/structures/${editing._id}`, payload);
      else await api.post('/api/fees/structures', payload);
      setEditing(null);
      reload();
      onFlash('Fee structure saved');
    } catch (err) {
      setFormError(apiMessage(err, 'Could not save fee structure'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      await api.delete(`/api/fees/structures/${deleting._id}`);
      setDeleting(null);
      reload();
    } catch (err) {
      setDeleting(null);
      onFlash(apiMessage(err, 'Could not delete'));
    }
  };

  const missing = semesterList.filter((s) => !taken.has(s.semesterId));

  return (
    <>
      <div className="pt-toolbar">
        <span className="muted-sm">One fee structure per semester. Every student of that semester is charged this amount.</span>
        <span className="spacer" />
        <button className="btn primary" onClick={openNew}>+ Add fee structure</button>
      </div>
      {missing.length > 0 && (
        <div className="pt-hint warn" style={{ marginBottom: 14 }}>
          No fee set for: {missing.map((s) => `${s.name} (${s.semesterId})`).join(', ')}
        </div>
      )}
      <Card>
        <DataTable
          rows={data}
          empty="No fee structures yet"
          columns={[
            { key: 'courseId', label: 'Course', render: (s) => <><span className="pt-code">{s.courseId}</span> <span className="muted-sm">{courseName[s.courseId]}</span></> },
            { key: 'semesterId', label: 'Semester', render: (s) => semName[s.semesterId] || s.semesterId },
            { key: 'session', label: 'Session', render: (s) => s.session || '—' },
            { key: 'heads', label: 'Heads', render: (s) => s.heads.map((h) => h.name).join(', ') },
            { key: 'total', label: 'Total', render: (s) => <strong>{rupees(s.heads.reduce((n, h) => n + h.amount, 0))}</strong> },
            { key: 'dueDate', label: 'Due', render: (s) => fmtDate(s.dueDate) },
            { key: 'fine', label: 'Fine / day', render: (s) => (s.lateFinePerDay ? rupees(s.lateFinePerDay) : '—') },
            {
              key: 'a', label: '', render: (s) => (
                <div className="row-actions">
                  <button className="btn small ghost" onClick={() => { setFormError(''); setEditing({ ...s, dueDate: toInputDate(s.dueDate), heads: s.heads.map((h) => ({ ...h })) }); }}>Edit</button>
                  <button className="btn small danger-ghost" onClick={() => setDeleting(s)}>Delete</button>
                </div>
              )
            }
          ]}
        />
      </Card>

      {editing && (
        <Modal title={editing._id ? 'Edit fee structure' : 'Add fee structure'} onClose={() => setEditing(null)} width={640}>
          <Alert type="error" message={formError} onClose={() => setFormError('')} />
          <form onSubmit={save} className="form-grid">
            <Field label="Course">
              <select value={editing.courseId} disabled={!!editing._id} onChange={(e) => setEditing({ ...editing, courseId: e.target.value, semesterId: '' })}>
                {courseList.map((c) => <option key={c._id} value={c.courseId}>{c.courseId} — {c.name}</option>)}
              </select>
            </Field>
            <Field label="Semester">
              <select required value={editing.semesterId} disabled={!!editing._id} onChange={(e) => setEditing({ ...editing, semesterId: e.target.value })}>
                <option value="">Select semester</option>
                {sems.map((s) => (
                  <option key={s._id} value={s.semesterId} disabled={!editing._id && taken.has(s.semesterId)}>
                    {s.name} ({s.semesterId}){taken.has(s.semesterId) ? ' — already set' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Session"><input placeholder="2026-27" value={editing.session} onChange={(e) => setEditing({ ...editing, session: e.target.value })} /></Field>
            <Field label="Due date"><input type="date" required value={editing.dueDate} onChange={(e) => setEditing({ ...editing, dueDate: e.target.value })} /></Field>

            <div className="field full">
              <span>Fee heads</span>
              <div className="pt-heads">
                {editing.heads.map((h, i) => (
                  <div className="pt-head-row" key={i}>
                    <input placeholder="Head name, e.g. Hostel fee" value={h.name} onChange={(e) => setHead(i, 'name', e.target.value)} />
                    <input type="number" min="0" placeholder="Amount" value={h.amount} onChange={(e) => setHead(i, 'amount', e.target.value)} />
                    <button type="button" className="icon-btn small" aria-label="Remove head" onClick={() => setEditing({ ...editing, heads: editing.heads.filter((_, idx) => idx !== i) })}>×</button>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button type="button" className="btn small ghost" onClick={() => setEditing({ ...editing, heads: [...editing.heads, { name: '', amount: '' }] })}>+ Add head</button>
                  <strong>Total {rupees(total)}</strong>
                </div>
              </div>
            </div>

            <Field label="Late fine per day (₹)"><input type="number" min="0" value={editing.lateFinePerDay} onChange={(e) => setEditing({ ...editing, lateFinePerDay: e.target.value })} /></Field>
            <Field label="Maximum fine (₹, 0 = no limit)"><input type="number" min="0" value={editing.maxLateFine} onChange={(e) => setEditing({ ...editing, maxLateFine: e.target.value })} /></Field>
            <div className="field full">
              <span>Note for students</span>
              <textarea rows="2" value={editing.notes} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} />
            </div>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog message={`Delete fee structure of ${semName[deleting.semesterId] || deleting.semesterId}? Recorded payments stay.`} onConfirm={remove} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}

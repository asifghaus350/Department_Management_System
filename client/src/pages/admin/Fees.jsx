import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';
import FeeReceipt from '../../components/FeeReceipt';
import { FEE_TONE, fmtDate, naturalSort, rupees, toInputDate } from '../../utils/format';
import '../../styles/portal.css';

const MODES = ['Cash', 'UPI', 'Card', 'DD', 'Bank transfer', 'Cheque'];
const CATEGORIES = ['Tuition', 'Exam', 'Lab', 'Library', 'Hostel', 'Transport', 'Development', 'Other'];
const ADJUSTMENT_TYPES = ['Scholarship', 'Concession', 'Waiver', 'Adjustment', 'Refund'];
const DEFAULT_HEADS = [
  { name: 'Tuition fee', category: 'Tuition', amount: '' },
  { name: 'Examination fee', category: 'Exam', amount: '' },
  { name: 'Lab fee', category: 'Lab', amount: '' }
];
const STATE_TONE = {
  Paid: 'success', 'Verification pending': 'warning', 'In progress': 'primary', 'Not completed': 'neutral',
  Failed: 'danger', Approved: 'success', 'Refund approved': 'primary', Cancelled: 'neutral'
};
const COMPLAINT_TONE = { Open: 'warning', 'In review': 'primary', Resolved: 'success', Rejected: 'danger' };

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
        <button className={tab === 'verify' ? 'active' : ''} onClick={() => setTab('verify')}>Verification & complaints</button>
        <button className={tab === 'structures' ? 'active' : ''} onClick={() => setTab('structures')}>Fee structures</button>
      </div>
      {tab === 'status' && <FeeStatus courseList={courseList} semesterList={semesterList} onFlash={setFlash} />}
      {tab === 'verify' && <Verification onFlash={setFlash} />}
      {tab === 'structures' && <Structures courseList={courseList} semesterList={semesterList} onFlash={setFlash} />}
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
  const [adjusting, setAdjusting] = useState(false);
  const [adj, setAdj] = useState({ type: 'Scholarship', amount: '', reason: '', reference: '' });

  const saveAdjustment = async (event) => {
    event.preventDefault();
    try {
      await api.post('/api/fees/adjustments', { ...adj, rollno, semesterId: data.selectedSemesterId, amount: Number(adj.amount) });
      setAdjusting(false);
      setAdj({ type: 'Scholarship', amount: '', reason: '', reference: '' });
      reload();
    } catch (err) {
      setMsg(apiMessage(err, 'Could not save adjustment'));
    }
  };

  const cancelAdjustment = async (t) => {
    try {
      await api.put(`/api/fees/adjustments/${t._id}/cancel`);
      reload();
    } catch (err) {
      setMsg(apiMessage(err, 'Could not cancel adjustment'));
    }
  };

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
            <StatCard label="Fee" value={rupees(data.summary.total)} hint={data.summary.credits ? `Less ${rupees(data.summary.credits)} concession` : ''} tone="primary" />
            <StatCard label="Fine" value={rupees(data.summary.fine)} tone="amber" />
            <StatCard label="Verified paid" value={rupees(data.summary.paid)} hint={data.summary.refunds ? `Refunded ${rupees(data.summary.refunds)}` : ''} tone="teal" />
            <StatCard label="Balance" value={rupees(data.summary.balance)} tone="rose" />
          </div>
          <div className="pt-toolbar" style={{ margin: '10px 0' }}>
            {data.semesters?.length > 1 && <span className="muted-sm">Semester: {data.selectedSemesterId}</span>}
            <span className="spacer" />
            <button className="btn small ghost" onClick={() => setAdjusting(!adjusting)}>{adjusting ? 'Close' : '+ Scholarship / concession / refund'}</button>
          </div>
          {adjusting && (
            <form onSubmit={saveAdjustment} className="form-grid" style={{ marginBottom: 12 }}>
              <Field label="Type">
                <select value={adj.type} onChange={(e) => setAdj({ ...adj, type: e.target.value })}>
                  {ADJUSTMENT_TYPES.map((t) => <option key={t}>{t}</option>)}
                </select>
              </Field>
              <Field label="Amount (₹)"><input type="number" min="1" required value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} /></Field>
              <Field label="Reason / sanction"><input required minLength={3} value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} /></Field>
              <Field label="Reference (order / UTR)"><input value={adj.reference} onChange={(e) => setAdj({ ...adj, reference: e.target.value })} /></Field>
              <div className="form-actions"><button className="btn primary">Approve & save</button></div>
            </form>
          )}
          <DataTable
            rows={data.transactions || []}
            empty="No transactions for this semester"
            columns={[
              { key: 'date', label: 'Date', render: (t) => fmtDate(t.date) },
              { key: 'kind', label: 'Type' },
              { key: 'ref', label: 'Reference', render: (t) => (
                <span className="mono">{t.attemptRef || t.reference || '—'}{t.receiptNo && <div className="muted-sm">{t.receiptNo}</div>}</span>
              ) },
              { key: 'amount', label: 'Amount', render: (t) => rupees(t.amount) },
              { key: 'state', label: 'Status', render: (t) => <><Badge tone={STATE_TONE[t.state] || 'neutral'}>{t.state}</Badge>{t.note && <div className="muted-sm">{t.note}</div>}</> },
              {
                key: 'a', label: '', render: (t) => (
                  <div className="row-actions">
                    {t.receiptNo && <button className="btn small ghost" onClick={() => setReceiptId(t._id)}>Receipt</button>}
                    {t.entry === 'payment' && t.source === 'offline' && t.state === 'Paid' && (
                      <button className="btn small danger-ghost" onClick={() => setDeleting(t)}>Delete</button>
                    )}
                    {t.entry === 'adjustment' && t.state !== 'Cancelled' && (
                      <button className="btn small danger-ghost" onClick={() => cancelAdjustment(t)}>Cancel</button>
                    )}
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
  const planned = (editing?.installments || []).reduce((n, i) => n + (Number(i.amount) || 0), 0);
  const setInst = (i, key, value) => setEditing({
    ...editing, installments: editing.installments.map((x, idx) => (idx === i ? { ...x, [key]: value } : x))
  });

  const openNew = () => {
    setFormError('');
    setEditing({ courseId: courseList[0]?.courseId || '', semesterId: '', session: '', heads: DEFAULT_HEADS.map((h) => ({ ...h })), installments: [], allowPartial: true, dueDate: '', lateFinePerDay: 0, maxLateFine: 0, notes: '' });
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
      const payload = {
        ...editing,
        heads: editing.heads.filter((h) => h.name.trim()).map((h) => ({ name: h.name, category: h.category || 'Other', amount: Number(h.amount) || 0 })),
        installments: (editing.installments || []).map((i) => ({ label: i.label, amount: Number(i.amount) || 0, dueDate: i.dueDate }))
      };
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
      <PaymentInfo onFlash={onFlash} />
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
            { key: 'heads', label: 'Heads', render: (s) => s.heads.map((h) => `${h.name}${h.category ? ` (${h.category})` : ''}`).join(', ') },
            { key: 'inst', label: 'Instalments', render: (s) => (s.installments?.length ? `${s.installments.length}${s.allowPartial === false ? ' · fixed' : ''}` : '—') },
            { key: 'total', label: 'Total', render: (s) => <strong>{rupees(s.heads.reduce((n, h) => n + h.amount, 0))}</strong> },
            { key: 'dueDate', label: 'Due', render: (s) => fmtDate(s.dueDate) },
            { key: 'fine', label: 'Fine / day', render: (s) => (s.lateFinePerDay ? rupees(s.lateFinePerDay) : '—') },
            {
              key: 'a', label: '', render: (s) => (
                <div className="row-actions">
                  <button className="btn small ghost" onClick={() => { setFormError(''); setEditing({ ...s, dueDate: toInputDate(s.dueDate), heads: s.heads.map((h) => ({ ...h, category: h.category || 'Other' })), installments: (s.installments || []).map((i) => ({ ...i, dueDate: toInputDate(i.dueDate) })), allowPartial: s.allowPartial !== false }); }}>Edit</button>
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
                  <div className="pt-head-row with-cat" key={i}>
                    <input placeholder="Head name, e.g. Hostel fee" value={h.name} onChange={(e) => setHead(i, 'name', e.target.value)} />
                    <select aria-label="Category" value={h.category || 'Other'} onChange={(e) => setHead(i, 'category', e.target.value)}>
                      {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                    </select>
                    <input type="number" min="0" placeholder="Amount" value={h.amount} onChange={(e) => setHead(i, 'amount', e.target.value)} />
                    <button type="button" className="icon-btn small" aria-label="Remove head" onClick={() => setEditing({ ...editing, heads: editing.heads.filter((_, idx) => idx !== i) })}>×</button>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button type="button" className="btn small ghost" onClick={() => setEditing({ ...editing, heads: [...editing.heads, { name: '', category: 'Other', amount: '' }] })}>+ Add head</button>
                  <strong>Total {rupees(total)}</strong>
                </div>
              </div>
            </div>

            <div className="field full">
              <span>Instalments (optional — must add up to the total)</span>
              <div className="pt-heads">
                {(editing.installments || []).map((inst, i) => (
                  <div className="pt-head-row with-cat" key={i}>
                    <input placeholder={`Instalment ${i + 1}`} value={inst.label} onChange={(e) => setInst(i, 'label', e.target.value)} />
                    <input type="date" required value={inst.dueDate} onChange={(e) => setInst(i, 'dueDate', e.target.value)} />
                    <input type="number" min="1" required placeholder="Amount" value={inst.amount} onChange={(e) => setInst(i, 'amount', e.target.value)} />
                    <button type="button" className="icon-btn small" aria-label="Remove instalment" onClick={() => setEditing({ ...editing, installments: editing.installments.filter((_, idx) => idx !== i) })}>×</button>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button type="button" className="btn small ghost" onClick={() => setEditing({ ...editing, installments: [...(editing.installments || []), { label: `Instalment ${(editing.installments || []).length + 1}`, dueDate: '', amount: '' }] })}>+ Add instalment</button>
                  {editing.installments?.length > 0 && <strong className={planned === total ? '' : 'text-danger'}>Planned {rupees(planned)} / {rupees(total)}</strong>}
                </div>
              </div>
            </div>
            <label className="field full" style={{ flexDirection: 'row', gap: 8, alignItems: 'center', display: 'flex' }}>
              <input type="checkbox" checked={editing.allowPartial !== false} onChange={(e) => setEditing({ ...editing, allowPartial: e.target.checked })} style={{ width: 'auto' }} />
              <span>Allow students to pay any part amount online (otherwise current instalment or full balance only)</span>
            </label>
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

/* ---------------- How students can pay (shown when online payment is off) ---------------- */

function PaymentInfo({ onFlash }) {
  const { data, loading } = useFetch('/api/admit/settings');
  const [text, setText] = useState(null);
  if (loading || !data) return null;
  const value = text ?? data.feePaymentInfo ?? '';
  const save = async () => {
    try {
      await api.put('/api/admit/settings', { feePaymentInfo: value });
      onFlash('Payment instructions saved');
    } catch (err) {
      onFlash(apiMessage(err, 'Could not save'));
    }
  };
  return (
    <Card style={{ marginBottom: 16 }}>
      <div className="card-title"><h2>Payment instructions for students</h2></div>
      <p className="muted-sm">Shown on every student's fee page — bank account / UPI ID / counter timings. Online payment appears only when the gateway keys are configured on the server.</p>
      <textarea rows="3" style={{ width: '100%', marginTop: 8 }} value={value} onChange={(e) => setText(e.target.value)}
        placeholder="Accounts Office, Block A, 10am–3pm. Bank: … A/c no: … IFSC: …" />
      <div className="form-actions"><button className="btn primary small" onClick={save}>Save</button></div>
    </Card>
  );
}

/* ---------------- Accounts Office: verification queue & complaints ---------------- */

function Verification({ onFlash }) {
  const queue = useFetch('/api/fees/verification');
  const [complaintStatus, setComplaintStatus] = useState('Open');
  const complaints = useFetch(`/api/fees/complaints${complaintStatus ? `?status=${encodeURIComponent(complaintStatus)}` : ''}`);
  const [deciding, setDeciding] = useState(null);
  const [replying, setReplying] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const refresh = async (p) => {
    try {
      const { data } = await api.post(`/api/fees/payments/${p._id}/refresh`);
      onFlash(`${data.attemptRef}: ${data.state}`);
      queue.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not check with the gateway'));
    }
  };

  const decide = async (decision) => {
    try {
      await api.put(`/api/fees/payments/${deciding._id}/verify`, { decision, note });
      onFlash(decision === 'Approve' ? 'Payment verified and receipt issued' : 'Payment rejected');
      setDeciding(null);
      setNote('');
      queue.reload();
      complaints.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not save decision'));
    }
  };

  const reply = async (status) => {
    try {
      await api.put(`/api/fees/complaints/${replying._id}`, { status, response: note });
      onFlash(`Complaint ${replying.reference} updated`);
      setReplying(null);
      setNote('');
      complaints.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not update complaint'));
    }
  };

  return (
    <>
      <Alert type="error" message={error} onClose={() => setError('')} />
      <Card style={{ marginBottom: 16 }}>
        <div className="card-title"><h2>Payments awaiting verification</h2><span>{queue.data?.length || 0}</span></div>
        {queue.loading ? <Loading /> : queue.error ? <ErrorBox message={queue.error} onRetry={queue.reload} /> : (
          <DataTable
            rows={queue.data}
            empty="Nothing waiting for verification"
            columns={[
              { key: 'createdAt', label: 'Reported', render: (p) => fmtDate(p.createdAt) },
              { key: 'student', label: 'Student', render: (p) => <><strong>{p.name}</strong><div className="muted-sm">{p.rollno} · {p.semesterId}</div></> },
              { key: 'mode', label: 'Mode', render: (p) => `${p.source === 'online' ? 'Online' : p.mode}` },
              { key: 'ref', label: 'Reference', render: (p) => <span className="mono">{p.attemptRef}<div className="muted-sm">{p.reference || p.razorpayOrderId}</div></span> },
              { key: 'amount', label: 'Amount', render: (p) => <strong>{rupees(p.amount)}</strong> },
              { key: 'note', label: 'Note', render: (p) => p.failureReason || p.note || '—' },
              {
                key: 'a', label: '', render: (p) => (
                  <div className="row-actions">
                    {p.razorpayOrderId && <button className="btn small ghost" onClick={() => refresh(p)}>Check gateway</button>}
                    <button className="btn small primary" onClick={() => { setNote(''); setDeciding(p); }}>Verify</button>
                  </div>
                )
              }
            ]}
          />
        )}
      </Card>

      <Card>
        <div className="card-title">
          <h2>Fee complaints</h2>
          <select value={complaintStatus} onChange={(e) => setComplaintStatus(e.target.value)} aria-label="Complaint status">
            <option value="">All</option>
            {Object.keys(COMPLAINT_TONE).map((s) => <option key={s}>{s}</option>)}
          </select>
        </div>
        {complaints.loading ? <Loading /> : complaints.error ? <ErrorBox message={complaints.error} onRetry={complaints.reload} /> : (
          complaints.data?.length ? (
            <DataTable
              rows={complaints.data}
              columns={[
                { key: 'reference', label: 'Ref', render: (c) => <span className="mono">{c.reference}<div className="muted-sm">{fmtDate(c.createdAt)}</div></span> },
                { key: 'student', label: 'Student', render: (c) => <><strong>{c.name}</strong><div className="muted-sm">{c.rollno}</div></> },
                { key: 'type', label: 'Issue', render: (c) => <><div>{c.type}</div><div className="muted-sm">{c.description}</div></> },
                { key: 'txn', label: 'Transaction', render: (c) => (c.payment
                  ? <span className="mono">{c.payment.attemptRef} · {rupees(c.payment.amount)}<div><Badge tone={STATE_TONE[c.payment.state] || 'neutral'}>{c.payment.state}</Badge></div></span>
                  : <span className="mono">{c.transactionRef || '—'}</span>) },
                { key: 'status', label: 'Status', render: (c) => <><Badge tone={COMPLAINT_TONE[c.status]}>{c.status}</Badge>{c.response && <div className="muted-sm">{c.response}</div>}</> },
                {
                  key: 'a', label: '', render: (c) => ['Open', 'In review'].includes(c.status) && (
                    <button className="btn small primary" onClick={() => { setNote(c.response || ''); setReplying(c); }}>Respond</button>
                  )
                }
              ]}
            />
          ) : <Empty message="No complaints" />
        )}
      </Card>

      {deciding && (
        <Modal title={`Verify ${deciding.attemptRef}`} onClose={() => setDeciding(null)}>
          <p>
            {deciding.name} ({deciding.rollno}) · {rupees(deciding.amount)} · {deciding.source === 'online' ? 'Online' : deciding.mode}
            {deciding.reference && <> · Ref <span className="mono">{deciding.reference}</span></>}
          </p>
          <p className="muted-sm">Approve only after the amount is seen in the bank statement / gateway dashboard. Approval issues a receipt.</p>
          <Field label="Note (required to reject)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="form-actions">
            <button className="btn danger-ghost" onClick={() => decide('Reject')}>Reject</button>
            <button className="btn primary" onClick={() => decide('Approve')}>Approve & issue receipt</button>
          </div>
        </Modal>
      )}
      {replying && (
        <Modal title={`Complaint ${replying.reference}`} onClose={() => setReplying(null)}>
          <p><strong>{replying.type}</strong></p>
          <p className="muted-sm">{replying.description}</p>
          <Field label="Reply to student"><textarea rows="3" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="form-actions">
            {replying.status === 'Open' && <button className="btn ghost" onClick={() => reply('In review')}>Mark in review</button>}
            <button className="btn danger-ghost" onClick={() => reply('Rejected')}>Reject</button>
            <button className="btn primary" onClick={() => reply('Resolved')}>Resolve</button>
          </div>
        </Modal>
      )}
    </>
  );
}

import { useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, Empty, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import FeeReceipt from '../../components/FeeReceipt';
import { FEE_TONE, fmtDate, rupees } from '../../utils/format';
import '../../styles/portal.css';

// Today's date on the student's own calendar; toISOString() gives the UTC
// date, which is yesterday before 05:30 IST (C8).
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const loadRazorpay = () => new Promise((resolve) => {
  if (window.Razorpay) return resolve(true);
  const script = document.createElement('script');
  script.src = 'https://checkout.razorpay.com/v1/checkout.js';
  script.onload = () => resolve(true);
  script.onerror = () => resolve(false);
  document.body.appendChild(script);
});

const STATE_TONE = {
  Paid: 'success',
  'Verification pending': 'warning',
  'In progress': 'primary',
  'Not completed': 'neutral',
  Failed: 'danger',
  Approved: 'success',
  'Refund approved': 'primary',
  Cancelled: 'neutral'
};
const COMPLAINT_TONE = { Open: 'warning', 'In review': 'primary', Resolved: 'success', Rejected: 'danger' };
const COMPLAINT_TYPES = ['Payment deducted but not reflected', 'Incorrect fee amount'];
const INSTALMENT_TONE = { Paid: 'success', Partial: 'warning', Overdue: 'danger', Upcoming: 'neutral' };

export default function Fees() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const semesterParam = params.get('semester') || '';
  const { data, loading, error, reload } = useFetch(
    `/api/fees/me${semesterParam ? `?semesterId=${encodeURIComponent(semesterParam)}` : ''}`,
    {
      events: ['payment.confirmed', 'fee.updated', 'receipt.generated', 'notification.created'],
      refetchOnFocus: true,
      refetchOnReconnect: true
    }
  );
  const [receiptId, setReceiptId] = useState('');
  const [payOpen, setPayOpen] = useState(false);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [complaintFor, setComplaintFor] = useState(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // A "payment received" notification links here with ?receipt=<paymentId>.
  const receiptParam = params.get('receipt') || '';
  useEffect(() => {
    if (receiptParam) setReceiptId(receiptParam);
  }, [receiptParam]);
  const closeReceipt = () => {
    setReceiptId('');
    if (receiptParam) {
      const next = new URLSearchParams(params);
      next.delete('receipt');
      setParams(next, { replace: true });
    }
  };

  useEffect(() => {
    if (data && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [data, location.hash]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const {
    student, structure, summary, transactions = [], complaints = [], online, paymentInfo,
    offlineModes = [], semesters = [], selectedSemesterId
  } = data;
  const viewing = selectedSemesterId || student.semesterId;
  const isCurrent = viewing === student.semesterId;
  const viewingName = semesters.find((s) => s.semesterId === viewing)?.name || viewing;
  const pending = transactions.filter((t) => t.state === 'Verification pending');
  const current = summary.currentInstallment;
  const suggested = current ? current.remaining : summary.balance;

  // Group the fee heads by category (tuition, exam, lab, ...).
  const byCategory = (summary.heads || []).reduce((acc, h) => {
    (acc[h.category] = acc[h.category] || []).push(h);
    return acc;
  }, {});

  const describe = (attempt) => {
    if (!attempt) return '';
    if (attempt.status === 'Success') return `Payment verified. Receipt ${attempt.receiptNo}.`;
    if (attempt.status === 'Pending') return `Verification pending for ${attempt.attemptRef}. If money was debited it will reflect once confirmed — no need to pay again.`;
    if (attempt.status === 'Failed') return `Payment ${attempt.attemptRef} failed${attempt.note ? `: ${attempt.note}` : ''}.`;
    return `Payment ${attempt.attemptRef} is not complete yet.`;
  };

  const afterAttempt = (attempt) => {
    if (attempt?.status === 'Success') {
      setMessage(describe(attempt));
      setReceiptId(attempt._id);
    } else if (attempt) {
      setErrorMessage(describe(attempt));
    }
    reload();
  };

  const startPayment = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      const ok = await loadRazorpay();
      if (!ok) throw new Error('Could not load the payment window. Check your internet connection.');
      const { data: order } = await api.post('/api/fees/online/order', { amount: Number(amount) || suggested });
      setPayOpen(false);
      setMessage(`Payment ${order.attemptRef} started. Complete it in the payment window.`);
      const checkout = new window.Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: 'Semester fee',
        description: `${student.rollno} · ${order.attemptRef}`,
        prefill: { name: student.name, email: student.email },
        theme: { color: '#4f46e5' },
        handler: async (response) => {
          setMessage('Confirming your payment…');
          try {
            const { data: attempt } = await api.post('/api/fees/online/verify', response);
            setMessage('');
            afterAttempt(attempt);
          } catch (err) {
            setMessage('');
            setErrorMessage(err.response?.data?.attempt
              ? describe(err.response.data.attempt)
              : apiMessage(err, `Could not confirm payment ${order.attemptRef}. Use "Check status" below.`));
            reload();
          }
        },
        modal: { ondismiss: () => reload() }
      });
      checkout.on('payment.failed', (resp) => {
        setErrorMessage(`Payment ${order.attemptRef} failed: ${resp.error?.description || 'declined'}`);
      });
      checkout.open();
    } catch (err) {
      const attempt = err.response?.data?.attempt;
      setErrorMessage(attempt ? describe(attempt) : err.response ? apiMessage(err, 'Could not start payment') : err.message);
      if (err.response?.status === 409) setPayOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const checkStatus = async (t) => {
    setErrorMessage('');
    try {
      const { data: attempt } = await api.post(`/api/fees/payments/${t._id}/refresh`);
      if (attempt.status === 'Success') afterAttempt(attempt);
      else { setMessage(describe(attempt)); reload(); }
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not check the payment status'));
    }
  };

  const payButton = summary.configured && summary.balance > 0 && isCurrent;

  return (
    <>
      <PageHeader
        title="My fees"
        subtitle={`${student.courseName || ''} · ${viewingName || ''}${summary.academicYear ? ` · ${summary.academicYear}` : ''}`}
        action={semesters.length > 1 && (
          <select value={viewing} aria-label="Semester" onChange={(e) => setParams({ semester: e.target.value })}>
            {semesters.map((s) => <option key={s.semesterId} value={s.semesterId}>{s.name}{s.current ? ' (current)' : ''}</option>)}
          </select>
        )}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      {pending.length > 0 && (
        <p className="pt-hint warn" style={{ marginBottom: 14 }}>
          Verification pending for {pending.map((t) => `${t.attemptRef || t.reference} (${rupees(t.amount)})`).join(', ')}.
          These are not counted as paid until the Accounts Office or the payment gateway confirms them.
        </p>
      )}

      {!summary.configured ? (
        <Card><Empty message={`Fee structure for ${viewingName || 'your semester'} has not been published yet.`} /></Card>
      ) : (
        <>
          <div className={`pt-banner ${summary.balance === 0 ? 'ok' : summary.status === 'Overdue' ? 'bad' : 'warn'}`}>
            <div>
              <h2>
                {summary.balance === 0
                  ? 'All fees paid'
                  : current
                    ? `${current.label}: ${rupees(current.remaining)} due ${current.status === 'Overdue' ? '(overdue)' : `by ${fmtDate(current.dueDate)}`}`
                    : `${rupees(summary.balance)} due ${summary.status === 'Overdue' ? '(overdue)' : `by ${fmtDate(summary.dueDate)}`}`}
              </h2>
              <p>
                {summary.balance === 0
                  ? `Nothing pending for ${viewingName}.`
                  : [
                    current && summary.otherDues > 0 && `Remaining later instalments: ${rupees(summary.otherDues)}.`,
                    summary.fine > 0 && `Includes late fine of ${rupees(summary.fine)} (${summary.daysLate} days late).`,
                    online ? 'Pay online or at the Accounts Office.' : 'Online payment is not available — see how to pay below.'
                  ].filter(Boolean).join(' ')}
              </p>
            </div>
            {payButton && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {online && (
                  <button className="btn primary" onClick={() => { setAmount(String(suggested)); setPayOpen(true); }}>Pay online</button>
                )}
                <button className="btn ghost" onClick={() => setOfflineOpen(true)}>Report a bank / DD payment</button>
              </div>
            )}
          </div>

          <div className="stat-grid four">
            <StatCard label="Total charges" value={rupees(summary.total)} hint={summary.academicYear || 'This semester'} tone="primary" />
            <StatCard label="Scholarship / concession" value={rupees(summary.credits)} hint="Approved only" tone="teal" />
            <StatCard label="Verified paid" value={rupees(summary.paid)} hint={summary.refunds ? `Refunded ${rupees(summary.refunds)}` : 'Confirmed payments'} tone="teal" />
            <StatCard label="Outstanding" value={rupees(summary.balance)} hint={summary.fine ? `Fine ${rupees(summary.fine)}` : `Due ${fmtDate(summary.dueDate)}`} tone={summary.balance ? 'rose' : 'teal'} />
          </div>

          <div className="pt-two">
            <Card>
              <div className="card-title"><h2>Fee breakdown</h2><span>{summary.academicYear} · {viewingName}</span></div>
              <table>
                <tbody>
                  {Object.entries(byCategory).map(([category, heads]) => heads.map((h, i) => (
                    <tr key={`${category}-${h.name}`}>
                      <td>{i === 0 ? <strong>{category}</strong> : ''}</td>
                      <td>{h.name}</td>
                      <td style={{ textAlign: 'right' }} className="money">{rupees(h.amount)}</td>
                    </tr>
                  )))}
                  <tr><td colSpan="2"><strong>Total charges</strong></td><td style={{ textAlign: 'right' }}><strong>{rupees(summary.total)}</strong></td></tr>
                  {summary.credits > 0 && <tr><td colSpan="2">Less: scholarship / concession</td><td style={{ textAlign: 'right' }}>− {rupees(summary.credits)}</td></tr>}
                  {summary.fine > 0 && <tr><td colSpan="2">Add: late fine</td><td style={{ textAlign: 'right' }}>+ {rupees(summary.fine)}</td></tr>}
                  <tr><td colSpan="2">Less: verified payments</td><td style={{ textAlign: 'right' }}>− {rupees(summary.paid)}</td></tr>
                  {summary.refunds > 0 && <tr><td colSpan="2">Add: refunded to you</td><td style={{ textAlign: 'right' }}>+ {rupees(summary.refunds)}</td></tr>}
                  <tr><td colSpan="2"><strong>Outstanding balance</strong></td><td style={{ textAlign: 'right' }}><strong>{rupees(summary.balance)}</strong></td></tr>
                  {summary.excess > 0 && <tr><td colSpan="2">Excess paid (adjustable / refundable)</td><td style={{ textAlign: 'right' }}>{rupees(summary.excess)}</td></tr>}
                </tbody>
              </table>
              <dl className="pt-kv" style={{ marginTop: 14 }}>
                <div><dt>Status</dt><dd><span className={`badge ${FEE_TONE[summary.status]}`}>{summary.status}</span></dd></div>
                <div><dt>Final due date</dt><dd>{fmtDate(summary.finalDueDate)}</dd></div>
                <div><dt>Late fine</dt><dd>{structure.lateFinePerDay ? `${rupees(structure.lateFinePerDay)} per day` : 'None'}</dd></div>
                {structure.maxLateFine > 0 && <div><dt>Maximum fine</dt><dd>{rupees(structure.maxLateFine)}</dd></div>}
                <div><dt>Part payment</dt><dd>{summary.allowPartial ? 'Allowed' : 'Not allowed'}</dd></div>
              </dl>
              {structure.notes && <p className="pt-hint info" style={{ marginTop: 12 }}>{structure.notes}</p>}
            </Card>

            <Card>
              <div className="card-title"><h2>How to pay</h2>{online && <Badge tone="success">Online enabled</Badge>}</div>
              {online
                ? <p className="muted-sm">Pay online with UPI, card or net banking. Your fee is marked paid only after the payment is confirmed by the gateway.</p>
                : <p className="pt-hint warn">Online payment is not available right now.</p>}
              {paymentInfo
                ? <p style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>{paymentInfo}</p>
                : <p className="muted-sm" style={{ marginTop: 10 }}>Pay at the Accounts Office counter (cash, DD or cheque). Ask for a receipt.</p>}
              <p className="muted-sm" style={{ marginTop: 10 }}>
                Paid by bank transfer or DD? Use “Report a bank / DD payment” with the transaction number — it shows as
                verification pending until the Accounts Office confirms it.
              </p>
              {summary.installments?.length > 0 && (
                <>
                  <h3 style={{ marginTop: 16 }}>Instalments</h3>
                  <DataTable
                    rows={summary.installments.map((i) => ({ ...i, _id: i.index }))}
                    columns={[
                      { key: 'label', label: 'Instalment', render: (i) => (current?.index === i.index ? <strong>{i.label} (current)</strong> : i.label) },
                      { key: 'dueDate', label: 'Due', render: (i) => fmtDate(i.dueDate) },
                      { key: 'amount', label: 'Amount', render: (i) => rupees(i.amount) },
                      { key: 'remaining', label: 'Remaining', render: (i) => rupees(i.remaining) },
                      { key: 'status', label: 'Status', render: (i) => <Badge tone={INSTALMENT_TONE[i.status]}>{i.status}</Badge> }
                    ]}
                  />
                </>
              )}
            </Card>
          </div>
        </>
      )}

      <Card>
        <div className="card-title">
          <h2>Transactions</h2>
          <button className="btn small ghost" onClick={() => setComplaintFor({})}>Report a fee problem</button>
        </div>
        <DataTable
          rows={transactions}
          empty="No transactions for this semester"
          columns={[
            { key: 'date', label: 'Date', render: (t) => fmtDate(t.date) },
            { key: 'kind', label: 'Type', render: (t) => t.kind },
            { key: 'ref', label: 'Reference', render: (t) => (
              <span className="mono">
                {t.attemptRef && <div>{t.attemptRef}</div>}
                {t.reference && t.reference !== t.attemptRef && <div className="muted-sm">{t.reference}</div>}
                {t.receiptNo && <div className="muted-sm">Receipt {t.receiptNo}</div>}
              </span>
            ) },
            { key: 'amount', label: 'Amount', render: (t) => (
              <strong className="money">{t.entry === 'adjustment' && t.kind !== 'Refund' ? '− ' : ''}{rupees(t.amount)}</strong>
            ) },
            { key: 'state', label: 'Status', render: (t) => (
              <>
                <Badge tone={STATE_TONE[t.state] || 'neutral'}>{t.state}</Badge>
                {t.note && <div className="muted-sm">{t.note}</div>}
              </>
            ) },
            { key: 'actions', label: '', render: (t) => t.entry === 'payment' && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {t.receiptNo && <button className="btn small ghost" onClick={() => setReceiptId(t._id)}>Receipt</button>}
                {t.source === 'online' && ['Verification pending', 'In progress', 'Not completed'].includes(t.state) && (
                  <button className="btn small ghost" onClick={() => checkStatus(t)}>Check status</button>
                )}
                {t.state !== 'In progress' && (
                  <button className="btn small ghost" onClick={() => setComplaintFor(t)}>Raise complaint</button>
                )}
              </div>
            ) }
          ]}
        />
      </Card>

      <Card id="complaints">
        <div className="card-title"><h2>My fee complaints</h2></div>
        <DataTable
          rows={complaints}
          empty="No complaints raised"
          columns={[
            { key: 'reference', label: 'Reference', render: (c) => <span className="mono">{c.reference}</span> },
            { key: 'createdAt', label: 'Raised', render: (c) => fmtDate(c.createdAt) },
            { key: 'type', label: 'Issue', render: (c) => (
              <>
                <div>{c.type}</div>
                {c.transactionRef && <div className="muted-sm mono">{c.transactionRef}</div>}
              </>
            ) },
            { key: 'status', label: 'Status', render: (c) => <Badge tone={COMPLAINT_TONE[c.status]}>{c.status}</Badge> },
            { key: 'response', label: 'Accounts Office reply', render: (c) => c.response || '—' }
          ]}
        />
      </Card>

      {payOpen && (
        <Modal title="Pay fee online" onClose={() => setPayOpen(false)}>
          <form onSubmit={startPayment}>
            <Field
              label="Amount to pay (₹)"
              hint={summary.allowPartial
                ? `Outstanding ${rupees(summary.balance)}${current ? ` · current instalment ${rupees(current.remaining)}` : ''}. You can pay part of it.`
                : `Pay ${current ? `the current instalment (${rupees(current.remaining)}) or ` : ''}the full balance (${rupees(summary.balance)}).`}
            >
              {summary.allowPartial ? (
                <input type="number" min="1" max={summary.balance} required value={amount} onChange={(e) => setAmount(e.target.value)} />
              ) : (
                <select value={amount} onChange={(e) => setAmount(e.target.value)}>
                  {current && <option value={current.remaining}>{current.label} — {rupees(current.remaining)}</option>}
                  {(!current || current.remaining !== summary.balance) && <option value={summary.balance}>Full balance — {rupees(summary.balance)}</option>}
                </select>
              )}
            </Field>
            <p className="muted-sm">Do not refresh or close the page until the payment window says it is done.</p>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setPayOpen(false)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Opening…' : `Pay ${rupees(amount)}`}</button>
            </div>
          </form>
        </Modal>
      )}
      {offlineOpen && (
        <OfflinePaymentModal
          modes={offlineModes.filter((m) => m !== 'Cash')}
          suggested={suggested}
          onClose={() => setOfflineOpen(false)}
          onDone={(attempt) => {
            setOfflineOpen(false);
            setMessage(`Payment reported as ${attempt.attemptRef}. It will count once the Accounts Office verifies it.`);
            reload();
          }}
        />
      )}
      {complaintFor && (
        <ComplaintModal
          transaction={complaintFor._id ? complaintFor : null}
          onClose={() => setComplaintFor(null)}
          onDone={(c) => {
            setComplaintFor(null);
            setMessage(`Complaint ${c.reference} sent to the Accounts Office.`);
            reload();
          }}
        />
      )}
      {receiptId && <FeeReceipt paymentId={receiptId} onClose={closeReceipt} />}
    </>
  );
}

function OfflinePaymentModal({ modes, suggested, onClose, onDone }) {
  const [form, setForm] = useState({ amount: String(suggested || ''), mode: modes[0] || '', reference: '', paidOn: localToday(), note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/api/fees/offline-claims', { ...form, amount: Number(form.amount) });
      onDone(data);
    } catch (err) {
      setError(apiMessage(err, 'Could not report payment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Report a bank / DD payment" onClose={onClose}>
      <form onSubmit={submit}>
        <Alert type="error" message={error} onClose={() => setError('')} />
        <Field label="Amount paid (₹)"><input type="number" min="1" required value={form.amount} onChange={set('amount')} /></Field>
        <Field label="Paid by">
          <select value={form.mode} onChange={set('mode')}>{modes.map((m) => <option key={m}>{m}</option>)}</select>
        </Field>
        <Field label="Transaction / UTR / DD number"><input required minLength={4} value={form.reference} onChange={set('reference')} /></Field>
        <Field label="Payment date"><input type="date" required max={localToday()} value={form.paidOn} onChange={set('paidOn')} /></Field>
        <Field label="Note (optional)"><input value={form.note} onChange={set('note')} /></Field>
        <p className="muted-sm">This is not counted as paid until the Accounts Office verifies it with the bank.</p>
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Submit for verification'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ComplaintModal({ transaction, onClose, onDone }) {
  const [type, setType] = useState(transaction ? COMPLAINT_TYPES[0] : COMPLAINT_TYPES[1]);
  const [transactionRef, setTransactionRef] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/api/fees/complaints', {
        type, description, paymentId: transaction?._id, transactionRef: transaction ? undefined : transactionRef
      });
      onDone(data);
    } catch (err) {
      setError(apiMessage(err, 'Could not send complaint'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Complaint to Accounts Office" onClose={onClose}>
      <form onSubmit={submit}>
        <Alert type="error" message={error} onClose={() => setError('')} />
        {transaction && (
          <p className="pt-hint info">
            Transaction {transaction.attemptRef || transaction.reference} · {rupees(transaction.amount)} · {transaction.state}
          </p>
        )}
        <Field label="Problem">
          <select value={type} onChange={(e) => setType(e.target.value)}>{COMPLAINT_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        </Field>
        {!transaction && type === COMPLAINT_TYPES[0] && (
          <Field label="Bank / UPI transaction reference">
            <input required minLength={4} value={transactionRef} onChange={(e) => setTransactionRef(e.target.value)} />
          </Field>
        )}
        <Field label="Details">
          <textarea rows="4" required minLength={10} value={description} onChange={(e) => setDescription(e.target.value)}
            placeholder="When you paid, how much was debited, what you expected…" />
        </Field>
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send complaint'}</button>
        </div>
      </form>
    </Modal>
  );
}

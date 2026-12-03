import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, Empty, ErrorBox, Field, Loading, Modal, PageHeader, StatCard } from '../../components/UI';
import FeeReceipt from '../../components/FeeReceipt';
import { FEE_TONE, fmtDate, rupees } from '../../utils/format';
import '../../styles/portal.css';

const loadRazorpay = () => new Promise((resolve) => {
  if (window.Razorpay) return resolve(true);
  const script = document.createElement('script');
  script.src = 'https://checkout.razorpay.com/v1/checkout.js';
  script.onload = () => resolve(true);
  script.onerror = () => resolve(false);
  document.body.appendChild(script);
});

export default function Fees() {
  const [params, setParams] = useSearchParams();
  const semesterParam = params.get('semester') || '';
  const { data, loading, error, reload } = useFetch(
    `/api/fees/me${semesterParam ? `?semesterId=${encodeURIComponent(semesterParam)}` : ''}`
  );
  const [receiptId, setReceiptId] = useState('');
  const [payOpen, setPayOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { student, structure, summary, payments, online, semesters = [], selectedSemesterId } = data;
  const viewing = selectedSemesterId || student.semesterId;
  const isCurrent = viewing === student.semesterId;
  const viewingName = semesters.find((s) => s.semesterId === viewing)?.name || viewing;

  const startPayment = async (event) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage('');
    try {
      const ok = await loadRazorpay();
      if (!ok) throw new Error('Could not load the payment window. Check your internet connection.');
      const { data: order } = await api.post('/api/fees/online/order', { amount: Number(amount) || summary.balance });
      const checkout = new window.Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: 'Semester fee',
        description: `${student.rollno} · ${student.semesterName || student.semesterId}`,
        prefill: { name: student.name, email: student.email },
        theme: { color: '#4f46e5' },
        handler: async (response) => {
          try {
            const { data: payment } = await api.post('/api/fees/online/verify', response);
            setPayOpen(false);
            setMessage(`Payment successful. Receipt ${payment.receiptNo}`);
            reload();
            setReceiptId(payment._id);
          } catch (err) {
            setErrorMessage(apiMessage(err, 'Payment received but verification failed. Contact the accounts office.'));
          }
        },
        modal: { ondismiss: () => setBusy(false) }
      });
      checkout.on('payment.failed', (resp) => setErrorMessage(resp.error?.description || 'Payment failed'));
      checkout.open();
    } catch (err) {
      setErrorMessage(err.response ? apiMessage(err, 'Could not start payment') : err.message);
    } finally {
      setBusy(false);
    }
  };

  const current = payments.filter((p) => p.semesterId === viewing);
  const older = payments.filter((p) => p.semesterId !== viewing);

  return (
    <>
      <PageHeader
        title="Fees"
        subtitle={`${student.courseName || ''} · ${viewingName || ''}`}
        action={semesters.length > 1 && (
          <select value={viewing} aria-label="Semester" onChange={(e) => setParams({ semester: e.target.value })}>
            {semesters.map((s) => <option key={s.semesterId} value={s.semesterId}>{s.name}{s.current ? ' (current)' : ''}</option>)}
          </select>
        )}
      />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      {!summary.configured ? (
        <Card><Empty message={`Fee structure for ${viewingName || 'your semester'} has not been published yet.`} /></Card>
      ) : (
        <>
          <div className={`pt-banner ${summary.balance === 0 ? 'ok' : summary.status === 'Overdue' ? 'bad' : 'warn'}`}>
            <div>
              <h2>
                {summary.balance === 0
                  ? 'All fees paid'
                  : `${rupees(summary.balance)} due ${summary.status === 'Overdue' ? '(overdue)' : `by ${fmtDate(summary.dueDate)}`}`}
              </h2>
              <p>
                {summary.balance === 0
                  ? `Nothing pending for ${viewingName}.`
                  : summary.fine
                    ? `Includes late fine of ${rupees(summary.fine)} (${summary.daysLate} days late).`
                    : online
                      ? 'Pay online or at the accounts office.'
                      : 'Pay at the accounts office. Online payment is not enabled yet.'}
              </p>
            </div>
            {summary.balance > 0 && isCurrent && (
              <button
                className="btn primary"
                disabled={!online}
                title={online ? '' : 'Online payment is not enabled yet'}
                onClick={() => { setAmount(String(summary.balance)); setPayOpen(true); }}
              >
                Pay online
              </button>
            )}
          </div>

          <div className="stat-grid four">
            <StatCard label="Total fee" value={rupees(summary.total)} hint={structure.session || 'This semester'} tone="primary" />
            <StatCard label="Paid" value={rupees(summary.paid)} hint={`${current.length} payment(s)`} tone="teal" />
            <StatCard label="Late fine" value={rupees(summary.fine)} hint={structure.lateFinePerDay ? `${rupees(structure.lateFinePerDay)} / day` : 'No fine'} tone="amber" />
            <StatCard label="Balance" value={rupees(summary.balance)} hint={`Due ${fmtDate(summary.dueDate)}`} tone={summary.balance ? 'rose' : 'teal'} />
          </div>

          <div className="pt-two">
            <Card>
              <div className="card-title"><h2>Payment history</h2><span className={`badge ${FEE_TONE[summary.status]}`}>{summary.status}</span></div>
              <DataTable
                rows={payments}
                empty="No payments yet"
                columns={[
                  { key: 'paidAt', label: 'Date', render: (p) => fmtDate(p.paidAt) },
                  { key: 'receiptNo', label: 'Receipt', render: (p) => <span className="mono">{p.receiptNo}</span> },
                  { key: 'semesterId', label: 'Semester' },
                  { key: 'mode', label: 'Mode' },
                  { key: 'amount', label: 'Amount', render: (p) => <strong className="money">{rupees(p.amount)}</strong> },
                  { key: 'actions', label: '', render: (p) => <button className="btn small ghost" onClick={() => setReceiptId(p._id)}>Receipt</button> }
                ]}
              />
              {older.length > 0 && <p className="muted-sm" style={{ marginTop: 10 }}>Includes {older.length} payment(s) from earlier semesters.</p>}
            </Card>

            <Card>
              <div className="card-title"><h2>Fee structure</h2><span>{structure.session}</span></div>
              <table>
                <tbody>
                  {structure.heads.map((h) => (
                    <tr key={h.name}><td>{h.name}</td><td style={{ textAlign: 'right' }} className="money">{rupees(h.amount)}</td></tr>
                  ))}
                  <tr><td><strong>Total</strong></td><td style={{ textAlign: 'right' }}><strong>{rupees(summary.total)}</strong></td></tr>
                </tbody>
              </table>
              <dl className="pt-kv" style={{ marginTop: 14 }}>
                <div><dt>Due date</dt><dd>{fmtDate(structure.dueDate)}</dd></div>
                <div><dt>Late fine</dt><dd>{structure.lateFinePerDay ? `${rupees(structure.lateFinePerDay)} per day` : 'None'}</dd></div>
                {structure.maxLateFine > 0 && <div><dt>Maximum fine</dt><dd>{rupees(structure.maxLateFine)}</dd></div>}
              </dl>
              {structure.notes && <p className="pt-hint info" style={{ marginTop: 12 }}>{structure.notes}</p>}
            </Card>
          </div>
        </>
      )}

      {payOpen && (
        <Modal title="Pay fee online" onClose={() => setPayOpen(false)}>
          <form onSubmit={startPayment}>
            <Field label="Amount to pay (₹)" hint={`You can pay the full balance of ${rupees(summary.balance)} or a part of it.`}>
              <input type="number" min="1" max={summary.balance} required value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setPayOpen(false)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Opening…' : `Pay ${rupees(amount)}`}</button>
            </div>
          </form>
        </Modal>
      )}
      {receiptId && <FeeReceipt paymentId={receiptId} onClose={() => setReceiptId('')} />}
    </>
  );
}

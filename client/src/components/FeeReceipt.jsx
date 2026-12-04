import useFetch from '../api/useFetch';
import { ErrorBox, Loading, Modal } from './UI';
import { fmtDate, rupees } from '../utils/format';
import '../styles/portal.css';

// Printable fee receipt shown in a modal. Used by both the student and the admin.
export default function FeeReceipt({ paymentId, onClose }) {
  const { data, loading, error, reload } = useFetch(`/api/fees/receipt/${paymentId}`);

  return (
    <Modal title="Fee receipt" onClose={onClose} width={760}>
      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <>
          <div className="print-area">
            <div className="doc">
              <div className="doc-head">
                <div>
                  <h2>{data.institutionName}</h2>
                  <p>{data.student?.courseName} · Accounts section</p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <strong>Receipt no.</strong>
                  <p className="mono">{data.payment.receiptNo}</p>
                </div>
              </div>
              <div className="doc-title">Fee receipt</div>
              <div className="doc-grid">
                <div><span>Student name</span><strong>{data.student?.name}</strong></div>
                <div><span>Roll number</span><strong>{data.payment.rollno}</strong></div>
                <div><span>Course</span>{data.student?.courseName || data.payment.courseId}</div>
                <div><span>Semester</span>{data.payment.semesterName || data.payment.semesterId}</div>
                <div><span>Payment date</span>{fmtDate(data.payment.paidAt)}</div>
                <div><span>Payment mode</span>{data.payment.mode}</div>
                {data.payment.reference && <div><span>Transaction reference</span><span className="mono" style={{ color: 'inherit' }}>{data.payment.reference}</span></div>}
                {data.payment.attemptRef && <div><span>Payment ID</span><span className="mono" style={{ color: 'inherit' }}>{data.payment.attemptRef}</span></div>}
                {data.structure?.session && <div><span>Session</span>{data.structure.session}</div>}
              </div>

              {data.structure && (
                <table>
                  <thead><tr><th>Fee head (semester structure)</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
                  <tbody>
                    {data.structure.heads.map((h) => (
                      <tr key={h.name}><td>{h.name}</td><td style={{ textAlign: 'right' }}>{rupees(h.amount)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}

              <div className="doc-total">
                <span>Amount received</span>
                <strong>{rupees(data.payment.amount)}</strong>
              </div>
              {data.payment.note && <p className="doc-note">Note: {data.payment.note}</p>}
              <p className="doc-note">This is a computer generated receipt.</p>
              <div className="doc-sign"><span>Student</span><span>Accounts officer</span></div>
            </div>
          </div>
          <div className="doc-actions no-print">
            <button className="btn ghost" onClick={onClose}>Close</button>
            <button className="btn primary" onClick={() => window.print()}>Print / Save PDF</button>
          </div>
        </>
      )}
    </Modal>
  );
}

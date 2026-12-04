import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useFetch from '../../api/useFetch';
import { Card, DataTable, ErrorBox, Loading, Modal, PageHeader } from '../../components/UI';
import { fmtDate, fileUrl } from '../../utils/format';
import '../../styles/portal.css';

export default function Exams() {
  const exams = useFetch('/api/exams');
  const admit = useFetch('/api/admit/me');
  const [showCard, setShowCard] = useState(false);
  const [params] = useSearchParams();
  const wantsCard = params.get('admit') === 'open';

  // Dashboard link "Download admit card" opens the card straight away.
  useEffect(() => {
    const a = admit.data;
    if (wantsCard && a?.released && a.eligible && a.exams?.length) setShowCard(true);
  }, [wantsCard, admit.data]);

  if (exams.loading || admit.loading) return <Loading />;
  if (exams.error) return <ErrorBox message={exams.error} onRetry={exams.reload} />;

  const a = admit.data;
  const upcoming = (exams.data || []).filter((e) => new Date(e.date) >= new Date(new Date().toDateString()));

  return (
    <>
      <PageHeader title="Examination" subtitle="Date sheet and admit card" />

      {admit.error ? (
        <div className="pt-banner warn"><div><h2>Admit card</h2><p>{admit.error}</p></div></div>
      ) : !a.released ? (
        <div className="pt-banner">
          <div>
            <h2>Admit card not released yet</h2>
            <p>It will be available from {fmtDate(a.releaseDate)}.</p>
          </div>
        </div>
      ) : a.eligible ? (
        <div className="pt-banner ok">
          <div>
            <h2>Your admit card is ready</h2>
            <p>{a.examTitle} · {a.exams.length} paper(s){a.overridden ? ' · allowed by the administration' : ''}</p>
          </div>
          <button className="btn primary" onClick={() => setShowCard(true)} disabled={!a.exams.length}>Download admit card</button>
        </div>
      ) : (
        <div className="pt-banner bad">
          <div>
            <h2>Admit card is on hold</h2>
            <p>Clear the following to download it:</p>
            <ul>{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
          <div className="row-actions">
            <Link className="btn ghost" to="/student/fees">Fees</Link>
            <Link className="btn ghost" to="/student/attendance">Attendance</Link>
          </div>
        </div>
      )}

      <Card>
        <div className="card-title"><h2>Date sheet</h2><span>{upcoming.length} upcoming</span></div>
        <DataTable
          rows={exams.data}
          empty="No exams scheduled"
          columns={[
            { key: 'date', label: 'Date', render: (r) => fmtDate(r.date, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) },
            { key: 'time', label: 'Time', render: (r) => r.time || '—' },
            { key: 'subjectId', label: 'Code', render: (r) => <span className="pt-code">{r.subjectId}</span> },
            { key: 'subjectName', label: 'Subject', render: (r) => r.subjectName || r.subjectId },
            { key: 'room', label: 'Room', render: (r) => r.room || '—' },
            {
              key: 's', label: '',
              render: (r) => (new Date(r.date) < new Date(new Date().toDateString())
                ? <span className="badge neutral">Done</span>
                : <span className="badge primary">Upcoming</span>)
            }
          ]}
        />
      </Card>

      {showCard && a && (
        <Modal title="Admit card" onClose={() => setShowCard(false)} width={860}>
          <div className="print-area">
            <div className="doc">
              <div className="doc-head">
                <div>
                  <h2>{a.institutionName}</h2>
                  <p>{a.student.courseName} · {a.student.semesterName}</p>
                </div>
                <div className="doc-photo">
                  {a.student.photo ? <img src={fileUrl(a.student.photo)} alt="" /> : 'Affix photo'}
                </div>
              </div>
              <div className="doc-title">Admit card · {a.examTitle}</div>
              <div className="doc-grid">
                <div><span>Name</span><strong>{a.student.name}</strong></div>
                <div><span>Roll number</span><strong>{a.student.rollno}</strong></div>
                {a.student.enroll && <div><span>Enrollment no.</span>{a.student.enroll}</div>}
                {a.student.dob && <div><span>Date of birth</span>{fmtDate(a.student.dob)}</div>}
              </div>
              <table>
                <thead><tr><th>Date</th><th>Time</th><th>Code</th><th>Subject</th><th>Room</th><th>Invigilator sign</th></tr></thead>
                <tbody>
                  {a.exams.map((e) => (
                    <tr key={e._id}>
                      <td>{fmtDate(e.date)}</td>
                      <td>{e.time || '—'}</td>
                      <td>{e.subjectId}</td>
                      <td>{e.subjectName}</td>
                      <td>{e.room || '—'}</td>
                      <td />
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="doc-note">
                Bring this admit card and your college ID card to every exam. Reach the hall 15 minutes early.
                Mobile phones and electronic devices are not allowed.
              </p>
              <div className="doc-sign"><span>Student signature</span><span>Controller of examinations</span></div>
            </div>
          </div>
          <div className="doc-actions no-print">
            <button className="btn ghost" onClick={() => setShowCard(false)}>Close</button>
            <button className="btn primary" onClick={() => window.print()}>Print / Save PDF</button>
          </div>
        </Modal>
      )}
    </>
  );
}

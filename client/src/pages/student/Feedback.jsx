import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, ErrorBox, Field, Loading, PageHeader } from '../../components/UI';

const RATINGS = [
  { key: 'teaching', label: 'Teaching quality' },
  { key: 'clarity', label: 'Clarity of explanation' },
  { key: 'punctuality', label: 'Punctuality' },
  { key: 'communication', label: 'Communication' }
];
const EMPTY = { facultyId: '', subjectId: '', teaching: 5, clarity: 5, punctuality: 5, communication: 5, comments: '' };

export default function StudentFeedback() {
  const faculty = useFetch('/api/feedback/faculty-list');
  const mine = useFetch('/api/feedback');
  const [form, setForm] = useState({ ...EMPTY });
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (faculty.loading || mine.loading) return <Loading />;
  if (faculty.error || mine.error) return <ErrorBox message={faculty.error || mine.error} />;

  // Only the student's own teachers are listed; subjects follow the chosen teacher.
  const teachers = faculty.data || [];
  const chosen = teachers.find((f) => f.facultyId === form.facultyId);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setErrorMessage('');
    try {
      await api.post('/api/feedback', form);
      setForm({ ...EMPTY });
      setMessage('Thank you! Your feedback has been saved.');
      mine.reload();
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not submit feedback'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Faculty feedback" subtitle="Share honest, respectful feedback about your teachers" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
      <Card className="form-card">
        <form onSubmit={submit} className="form-grid">
          <Field label="Faculty">
            <select required value={form.facultyId} onChange={(e) => setForm({ ...form, facultyId: e.target.value, subjectId: '' })}>
              <option value="">{teachers.length ? 'Select faculty' : 'No teachers assigned to you yet'}</option>
              {teachers.map((f) => <option key={f.facultyId} value={f.facultyId}>{f.name} ({f.facultyId})</option>)}
            </select>
          </Field>
          <Field label="Subject (optional)">
            <select value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
              <option value="">General</option>
              {(chosen?.subjects || []).map((s) => <option key={s.subjectId} value={s.subjectId}>{s.name}</option>)}
            </select>
          </Field>
          {RATINGS.map((rating) => (
            <Field key={rating.key} label={rating.label}>
              <select value={form[rating.key]} onChange={(e) => setForm({ ...form, [rating.key]: Number(e.target.value) })}>
                {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{'★'.repeat(n)} ({n}/5)</option>)}
              </select>
            </Field>
          ))}
          <Field label="Comments"><textarea rows="4" value={form.comments} onChange={(e) => setForm({ ...form, comments: e.target.value })} placeholder="What went well? What can improve?" /></Field>
          <div className="form-actions"><button className="btn primary" disabled={busy || !teachers.length}>{busy ? 'Submitting…' : 'Submit feedback'}</button></div>
        </form>
      </Card>

      <Card>
        <div className="card-title"><h2>My feedback</h2><span>{(mine.data || []).length} submitted</span></div>
        {(mine.data || []).length ? (mine.data || []).map((item) => (
          <div key={item._id} className="faculty-row">
            <div>
              <strong>{item.facultyName}</strong>
              <small>{item.subjectId || 'General'} · Teaching {item.teaching}/5 · Clarity {item.clarity}/5 · Punctuality {item.punctuality}/5 · Communication {item.communication}/5</small>
              {item.comments && <p className="muted" style={{ marginTop: 4 }}>{item.comments}</p>}
            </div>
          </div>
        )) : <p className="muted">You have not submitted feedback yet.</p>}
      </Card>
    </>
  );
}

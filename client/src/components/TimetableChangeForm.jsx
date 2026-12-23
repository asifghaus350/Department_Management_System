import { useEffect, useRef, useState } from 'react';
import api, { apiMessage } from '../api/http';
import { Alert, Badge, Field, Modal } from './UI';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayYmd = () => ymd(new Date());
const DAY_INDEX = { SUNDAY: 0, MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6 };

function nextDateFor(day) {
  const d = new Date();
  const diff = ((DAY_INDEX[day] ?? d.getDay()) - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  return ymd(d);
}

const TYPES = [
  { value: 'Cancelled', label: 'Cancel this class occurrence' },
  { value: 'Rescheduled', label: 'Reschedule to another date/time' },
  { value: 'Substitute', label: 'Assign a substitute faculty' },
  { value: 'RoomChange', label: 'Change the room' },
  { value: 'Makeup', label: 'Schedule a makeup class for a missed occurrence' }
];

export default function TimetableChangeForm({ slot, faculty = [], onClose, onSaved, allowDraft = true }) {
  const slotId = slot?._id || slot?.slotId;
  const day = slot?.day || '';
  const [form, setForm] = useState({
    type: 'Cancelled',
    date: day ? nextDateFor(day) : todayYmd(),
    roomno: '',
    substituteFacultyId: '',
    newDate: '',
    newStartTime: '',
    newEndTime: '',
    reason: ''
  });
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState('');
  const signature = [slotId, day, slot?.time, slot?.roomno || slot?.room || '',
    slot?.subjectId || slot?.subjectName || '', slot?.section || ''].join('|');
  const signatureRef = useRef(signature);

  // Keep unsaved input intact when a background sync updates the class, but
  // ask the user to review the new class data and preview conflicts again.
  useEffect(() => {
    if (signatureRef.current === signature) return;
    signatureRef.current = signature;
    setPreview(null);
    setStale('This class was updated in another session. Your draft is preserved; review the latest class details and check conflicts again before submitting.');
  }, [signature]);

  const set = (patch) => { setForm((current) => ({ ...current, ...patch })); setPreview(null); };

  const payload = (draft = false) => {
    const body = {
      slotId,
      type: form.type,
      date: form.date,
      roomno: form.type === 'Cancelled' ? '' : form.roomno,
      substituteFacultyId: ['Cancelled', 'RoomChange'].includes(form.type) ? (form.type === 'RoomChange' ? form.substituteFacultyId : '') : form.substituteFacultyId,
      newDate: ['Rescheduled', 'Makeup'].includes(form.type) ? form.newDate : '',
      newStartTime: ['Rescheduled', 'Makeup'].includes(form.type) ? form.newStartTime : '',
      newEndTime: ['Rescheduled', 'Makeup'].includes(form.type) ? form.newEndTime : '',
      makeupForDate: form.type === 'Makeup' ? form.date : '',
      reason: form.reason,
      draft: Boolean(draft)
    };
    if (form.type === 'Substitute') body.roomno = form.roomno;
    return body;
  };

  const runPreview = async () => {
    setPreviewError('');
    setPreview(null);
    try {
      const { data } = await api.post('/api/timetable-changes/preview', payload(false));
      setPreview(data);
    } catch (err) {
      setPreviewError(apiMessage(err, 'Could not preview conflicts'));
    }
  };

  const submit = async (draft) => {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/api/timetable-changes', payload(draft));
      onSaved?.(data, draft);
      onClose?.();
    } catch (err) {
      const body = err.response?.data;
      const details = body?.conflicts?.length
        ? ` ${body.conflicts.map((c) => c.message || c.type).join('; ')}`
        : '';
      setError(`${apiMessage(err, 'Could not save change request')}${details}`);
    } finally {
      setBusy(false);
    }
  };

  const needsRoom = ['RoomChange', 'Rescheduled', 'Makeup', 'Substitute'].includes(form.type);

  return (
    <Modal title={`Request change — ${slot?.subjectName || slot?.subjectId || 'Class'} (${day} ${slot?.time || ''})`} onClose={onClose} width={620}>
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); submit(false); }}>
        <Alert type="warning" message={stale} onClose={() => setStale('')} />
        <Alert type="error" message={error} onClose={() => setError('')} />
        <Field label="What changes?">
          <select value={form.type} onChange={(e) => set({ type: e.target.value })}>
            {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Field>
        <Field
          label={form.type === 'Makeup' ? 'Missed class date' : 'Class date'}
          hint={`Must be a ${String(day).toLowerCase()}${form.type === 'Makeup' ? ' (the cancelled/rescheduled occurrence)' : ''}`}
        >
          <input
            type="date"
            required
            min={form.type === 'Makeup' ? undefined : todayYmd()}
            value={form.date}
            onChange={(e) => set({ date: e.target.value })}
          />
        </Field>
        {form.type === 'Makeup' && (
          <Alert type="error" message="A makeup class must link to an approved cancellation or reschedule for the selected missed date." />
        )}
        {['Rescheduled', 'Makeup'].includes(form.type) && (
          <>
            <Field label={form.type === 'Makeup' ? 'Makeup date' : 'New date'}>
              <input type="date" required min={todayYmd()} value={form.newDate} onChange={(e) => set({ newDate: e.target.value })} />
            </Field>
            <Field label="Start time"><input type="time" required value={form.newStartTime} onChange={(e) => set({ newStartTime: e.target.value })} /></Field>
            <Field label="End time"><input type="time" value={form.newEndTime} onChange={(e) => set({ newEndTime: e.target.value })} /></Field>
          </>
        )}
        {needsRoom && (
          <Field label={form.type === 'RoomChange' ? 'New room (required)' : 'Room (optional)'}>
            <input
              required={form.type === 'RoomChange'}
              value={form.roomno}
              placeholder={slot?.roomno || slot?.room || 'Room number'}
              onChange={(e) => set({ roomno: e.target.value })}
            />
          </Field>
        )}
        {['Substitute', 'RoomChange'].includes(form.type) && (
          <Field label={form.type === 'Substitute' ? 'Substitute faculty (required)' : 'Substitute faculty (optional)'}>
            <select
              required={form.type === 'Substitute'}
              value={form.substituteFacultyId}
              onChange={(e) => set({ substituteFacultyId: e.target.value })}
            >
              <option value="">{form.type === 'Substitute' ? 'Choose faculty' : 'Keep regular faculty'}</option>
              {faculty.map((f) => (
                <option key={f.facultyId} value={f.facultyId}>{f.name || f.facultyId}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Reason" hint="Shown to students and recorded in the audit trail">
          <textarea rows="2" required minLength={3} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />
        </Field>
        {previewError && <Alert type="error" message={previewError} onClose={() => setPreviewError('')} />}
        {preview && (
          <div className={preview.ok ? 'pt-banner ok' : 'pt-banner bad'} role="status">
            <strong>{preview.ok ? 'No scheduling conflicts detected' : `${preview.conflicts.length} blocking conflict(s)`}</strong>
            {!preview.ok && (
              <ul>
                {preview.conflicts.map((c, i) => (
                  <li key={`${c.type}-${i}`}><Badge tone="danger">{String(c.type || 'CONFLICT').replaceAll('_', ' ')}</Badge> {c.message}</li>
                ))}
              </ul>
            )}
            {preview.warnings?.length > 0 && (
              <ul>
                {preview.warnings.map((w, i) => <li key={`${w.type}-${i}`}>{w.message}</li>)}
              </ul>
            )}
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn ghost" onClick={runPreview} disabled={busy}>Check conflicts</button>
          {allowDraft && (
            <button type="button" className="btn ghost" onClick={() => submit(true)} disabled={busy || Boolean(stale)}>Save draft</button>
          )}
          <button className="btn primary" disabled={busy || Boolean(stale)}>
            {busy ? 'Saving…' : stale ? 'Review latest class data' : 'Submit for HOD review'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

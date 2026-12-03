import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { useAuth } from '../../context/AuthContext';
import { Alert, Badge, Card, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';
import { fileUrl, fmtDate, toInputDate } from '../../utils/format';
import '../../styles/student-profile.css';

const STATUS_TONE = {
  Active: 'success', Provisional: 'warning', Suspended: 'danger', Detained: 'danger', Withdrawn: 'neutral', Graduated: 'primary'
};
const REQUEST_TONE = { pending: 'warning', approved: 'success', rejected: 'danger' };

const CORRECTIONS = {
  name: { label: 'Official name', proposed: 'Correct name as per documents', docs: 'Attach 10th certificate, Aadhaar or another ID proof' },
  dob: { label: 'Date of birth', proposed: 'Correct date of birth', docs: 'Attach birth certificate or 10th certificate' },
  photo: { label: 'ID / admit-card photo', proposed: 'New passport-size photo', docs: 'Optional: any supporting document' },
  academicRecord: { label: 'Academic record error', proposed: 'What the correct entry should be', docs: 'Attach mark sheet, receipt or other proof' }
};

const PREFS = [
  { key: 'announcements', label: 'Notices & announcements' },
  { key: 'academics', label: 'Classes, attendance & assignments' },
  { key: 'exams', label: 'Exams, admit card & results' },
  { key: 'fees', label: 'Fee dues & payment updates' },
  { key: 'requests', label: 'Decisions on my requests' }
];

function Detail({ label, value, hint }) {
  return (
    <div className="sp-detail">
      <span>{label}</span>
      <strong className={value ? '' : 'empty'}>{value || 'Not recorded'}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export default function StudentProfile() {
  const { updateLocalUser } = useAuth();
  const profile = useFetch('/api/profile');
  const requests = useFetch('/api/profile-requests');
  const [contact, setContact] = useState(null);
  const [prefs, setPrefs] = useState(null);
  const [verifying, setVerifying] = useState('');
  const [correcting, setCorrecting] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const { hash } = useLocation();

  // Deep links such as /student/profile#corrections land on the right card once data is in.
  useEffect(() => {
    if (!profile.loading && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [profile.loading, hash]);

  if (profile.loading) return <Loading />;
  if (profile.error) return <ErrorBox message={profile.error} onRetry={profile.reload} />;

  const p = profile.data;
  const academic = p.academic || {};
  const pending = new Set(p.pendingFields || []);
  const contactForm = contact || {
    address: p.address || '', emergencyContactName: p.emergencyContactName || '', emergencyContactPhone: p.emergencyContactPhone || ''
  };
  const prefForm = prefs || p.notificationPrefs || {};
  const contactDirty = !!contact && ['address', 'emergencyContactName', 'emergencyContactPhone']
    .some((key) => (contact[key] || '') !== (p[key] || ''));
  const prefsDirty = !!prefs && Object.keys(prefs).some((key) => prefs[key] !== p.notificationPrefs?.[key]);

  const notify = (text, isError = false) => {
    setMessage(isError ? '' : text);
    setError(isError ? text : '');
  };

  const applyProfile = (data) => {
    profile.setData(data);
    if (data?.name) updateLocalUser({ name: data.name });
  };

  const saveContact = async (event) => {
    event.preventDefault();
    setBusy('contact');
    try {
      const { data } = await api.put('/api/profile', contactForm);
      applyProfile(data);
      setContact(null);
      notify('Contact details saved');
    } catch (err) {
      notify(apiMessage(err, 'Could not save contact details'), true);
    } finally {
      setBusy('');
    }
  };

  const savePrefs = async () => {
    setBusy('prefs');
    try {
      const { data } = await api.put('/api/profile/preferences', prefForm);
      applyProfile(data);
      setPrefs(null);
      notify('Notification preferences saved');
    } catch (err) {
      notify(apiMessage(err, 'Could not save preferences'), true);
    } finally {
      setBusy('');
    }
  };

  const correctionButton = (field) => (
    pending.has(field)
      ? <Badge tone="warning">Correction pending</Badge>
      : <button type="button" className="btn small ghost" onClick={() => setCorrecting(field)}>Request correction</button>
  );

  return (
    <div className="sp-page">
      <PageHeader title="My profile" subtitle="Your enrolment record, contact details and account settings" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <section className="sp-hero">
        <div className="sp-avatar">
          {p.photo ? <img src={fileUrl(p.photo)} alt="" /> : (p.name || 'S').charAt(0).toUpperCase()}
        </div>
        <div className="sp-hero-body">
          <div className="sp-hero-top">
            <h2>{p.name}</h2>
            <Badge tone={STATUS_TONE[p.enrolmentStatus] || 'neutral'}>{p.enrolmentStatus}</Badge>
          </div>
          <p>
            {p.rollno}
            {academic.programme ? ` · ${academic.programme}` : ''}
            {academic.department ? ` · ${academic.department}` : ''}
          </p>
          <div className="sp-chips">
            {academic.semester && <span>{academic.semester}</span>}
            {p.section && <span>Section {p.section}</span>}
            {p.labGroup && <span>Lab group {p.labGroup}</span>}
            {academic.academicYear && <span>AY {academic.academicYear}</span>}
          </div>
        </div>
      </section>

      <div className="sp-grid">
        <Card className="sp-card">
          <div className="sp-card-head">
            <h3>Academic details</h3>
            <span className="sp-lock">Managed by the department office</span>
          </div>
          <div className="sp-details">
            <Detail label="Roll number" value={p.rollno} />
            <Detail label="Enrolment number" value={p.enroll} />
            <Detail label="Programme" value={academic.programme} />
            <Detail label="Department" value={academic.department} />
            <Detail label="School" value={academic.school} />
            <Detail label="Admission batch" value={p.admissionBatch} />
            <Detail label="Academic year" value={academic.academicYear} />
            <Detail label="Semester" value={academic.semester} />
            <Detail label="Section" value={p.section} />
            <Detail label="Lab group" value={p.labGroup} />
            <Detail label="Enrolment status" value={p.enrolmentStatus} />
          </div>
          <p className="sp-note">
            Something wrong here?{' '}
            <button type="button" className="sp-link" onClick={() => setCorrecting('academicRecord')} disabled={pending.has('academicRecord')}>
              {pending.has('academicRecord') ? 'A correction is already pending' : 'Report an academic record error'}
            </button>
          </p>
        </Card>

        <Card className="sp-card">
          <div className="sp-card-head">
            <h3>Official details</h3>
            <span className="sp-lock">Changes need approval</span>
          </div>
          <div className="sp-official">
            <div className="sp-official-row">
              <Detail label="Official name" value={p.name} />
              {correctionButton('name')}
            </div>
            <div className="sp-official-row">
              <Detail label="Date of birth" value={p.dob ? fmtDate(p.dob) : ''} />
              {correctionButton('dob')}
            </div>
            <div className="sp-official-row">
              <div className="sp-detail">
                <span>ID / admit-card photo</span>
                <div className="sp-photo">
                  {p.photo ? <img src={fileUrl(p.photo)} alt="Current ID photo" /> : <em>No photo on record</em>}
                </div>
              </div>
              {correctionButton('photo')}
            </div>
          </div>
        </Card>

        <Card className="sp-card">
          <div className="sp-card-head">
            <h3>Contact details</h3>
            <span className="sp-lock edit">You can update these</span>
          </div>
          <div className="sp-official">
            <div className="sp-official-row">
              <Detail label="Institutional email" value={p.email} hint="Issued by the college" />
            </div>
            <div className="sp-official-row">
              <Detail
                label="Mobile number"
                value={p.phone}
                hint={p.phoneVerifiedAt ? `Verified ${fmtDate(p.phoneVerifiedAt)}` : p.phone ? 'Not verified' : ''}
              />
              <button type="button" className="btn small ghost" onClick={() => setVerifying('phone')}>
                {p.phone ? 'Change' : 'Add'}
              </button>
            </div>
            <div className="sp-official-row">
              <Detail
                label="Alternate email"
                value={p.alternateEmail}
                hint={p.alternateEmailVerifiedAt ? `Verified ${fmtDate(p.alternateEmailVerifiedAt)}` : p.alternateEmail ? 'Not verified' : 'Used for account recovery'}
              />
              <button type="button" className="btn small ghost" onClick={() => setVerifying('alternateEmail')}>
                {p.alternateEmail ? 'Change' : 'Add'}
              </button>
            </div>
          </div>
          <form className="sp-form" onSubmit={saveContact}>
            <Field label="Address">
              <textarea rows="2" value={contactForm.address} onChange={(e) => setContact({ ...contactForm, address: e.target.value })} />
            </Field>
            <div className="form-grid two">
              <Field label="Emergency contact name">
                <input value={contactForm.emergencyContactName} onChange={(e) => setContact({ ...contactForm, emergencyContactName: e.target.value })} />
              </Field>
              <Field label="Emergency contact number">
                <input type="tel" value={contactForm.emergencyContactPhone} onChange={(e) => setContact({ ...contactForm, emergencyContactPhone: e.target.value })} />
              </Field>
            </div>
            <div className="sp-actions">
              <button type="button" className="btn ghost" disabled={!contactDirty || busy === 'contact'} onClick={() => setContact(null)}>Discard</button>
              <button className="btn primary" disabled={!contactDirty || busy === 'contact'}>{busy === 'contact' ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Card>

        <Card className="sp-card">
          <div className="sp-card-head">
            <h3>Account settings</h3>
          </div>
          <div className="sp-account">
            <div>
              <strong>Password</strong>
              <small>Change the password you use to sign in.</small>
            </div>
            <Link className="btn small ghost" to="/change-password">Change password</Link>
          </div>

          <h4 className="sp-subhead">Notification preferences</h4>
          <div className="sp-prefs">
            {PREFS.map((item) => (
              <label key={item.key} className="sp-toggle">
                <input
                  type="checkbox"
                  checked={!!prefForm[item.key]}
                  onChange={(e) => setPrefs({ ...prefForm, [item.key]: e.target.checked })}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
          <h4 className="sp-subhead">Also send to</h4>
          <div className="sp-prefs">
            <label className="sp-toggle">
              <input type="checkbox" checked={!!prefForm.email} onChange={(e) => setPrefs({ ...prefForm, email: e.target.checked })} />
              <span>My verified email</span>
            </label>
            <label className="sp-toggle">
              <input type="checkbox" checked={!!prefForm.sms} onChange={(e) => setPrefs({ ...prefForm, sms: e.target.checked })} />
              <span>SMS to my verified mobile</span>
            </label>
          </div>
          <small className="sp-muted">
            In-portal notifications are always on. Email and SMS are sent once the college enables those services.
          </small>
          <div className="sp-actions">
            <button type="button" className="btn ghost" disabled={!prefsDirty || busy === 'prefs'} onClick={() => setPrefs(null)}>Discard</button>
            <button type="button" className="btn primary" disabled={!prefsDirty || busy === 'prefs'} onClick={savePrefs}>
              {busy === 'prefs' ? 'Saving…' : 'Save preferences'}
            </button>
          </div>
        </Card>
      </div>

      <Card className="sp-card" id="corrections">
        <div className="sp-card-head">
          <h3>Correction requests</h3>
          <Link className="sp-link" to="/student/requests">All my requests →</Link>
        </div>
        {requests.loading && <Loading />}
        {requests.error && <ErrorBox message={requests.error} onRetry={requests.reload} />}
        {!requests.loading && !requests.error && !requests.data?.length && (
          <p className="sp-muted">You have not raised any correction request.</p>
        )}
        <div className="sp-requests">
          {(requests.data || []).map((r) => (
            <article key={r._id} className="sp-request">
              <div className="sp-request-top">
                <strong>{CORRECTIONS[r.field]?.label || r.field}</strong>
                <Badge tone={REQUEST_TONE[r.status] || 'neutral'}>{r.status}</Badge>
              </div>
              <small className="sp-muted">
                {r.reference || '—'} · submitted {fmtDate(r.createdAt)}
                {r.status === 'pending' ? ' · with the department office' : ''}
              </small>
              {r.field === 'photo' ? (
                <div className="sp-request-photo"><img src={fileUrl(r.requestedValue)} alt="Requested photo" /></div>
              ) : (
                <div className="sp-diff">
                  <span className="old">{r.currentValue || '—'}</span>
                  <span>→</span>
                  <span className="new">{r.requestedValue}</span>
                </div>
              )}
              <small>Reason: {r.reason}</small>
              {!!r.documents?.length && (
                <div className="sp-docs">
                  {r.documents.map((d) => (
                    <a key={d.file} href={fileUrl(d.file)} target="_blank" rel="noreferrer">📎 {d.name}</a>
                  ))}
                </div>
              )}
              {r.reviewNote && <small>Office: {r.reviewNote}{r.reviewedAt ? ` (${fmtDate(r.reviewedAt)})` : ''}</small>}
            </article>
          ))}
        </div>
      </Card>

      {verifying && (
        <VerifyModal
          field={verifying}
          current={p[verifying]}
          onClose={() => setVerifying('')}
          onDone={(data) => {
            applyProfile(data);
            setVerifying('');
            notify(data.message || 'Saved');
          }}
        />
      )}

      {correcting && (
        <CorrectionModal
          field={correcting}
          profile={p}
          onClose={() => setCorrecting('')}
          onDone={() => {
            setCorrecting('');
            profile.reload();
            requests.reload();
            notify('Correction request submitted. The official record stays unchanged until it is approved.');
          }}
        />
      )}
    </div>
  );
}

function VerifyModal({ field, current, onClose, onDone }) {
  const isPhone = field === 'phone';
  const [value, setValue] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async (event) => {
    event?.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/api/profile/verify/start', { field, value });
      setSent(data);
    } catch (err) {
      setError(apiMessage(err, 'Could not send the code'));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/api/profile/verify/confirm', { field, code });
      onDone(data);
    } catch (err) {
      setError(apiMessage(err, 'Could not verify the code'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={isPhone ? 'Verify mobile number' : 'Verify alternate email'} onClose={onClose}>
      <Alert type="error" message={error} onClose={() => setError('')} />
      {!sent ? (
        <form onSubmit={send}>
          {current && <p className="sp-muted">Current: {current}</p>}
          <Field label={isPhone ? 'New mobile number' : 'New alternate email'}>
            <input
              type={isPhone ? 'tel' : 'email'} value={value} required autoFocus
              placeholder={isPhone ? '10-digit mobile number' : 'you@example.com'}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
          <small className="sp-muted">We will send a one-time code. The change is saved only after you enter it.</small>
          <div className="modal-footer">
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send code'}</button>
          </div>
        </form>
      ) : (
        <form onSubmit={confirm}>
          <p className="sp-muted">{sent.message}</p>
          {sent.devCode && (
            <p className="sp-devcode">Development mode — no SMS/email service is configured. Code: <strong>{sent.devCode}</strong></p>
          )}
          <Field label="Verification code">
            <input inputMode="numeric" maxLength={6} value={code} required autoFocus onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <div className="modal-footer">
            <button type="button" className="btn ghost" onClick={() => send()} disabled={busy}>Resend</button>
            <button className="btn primary" disabled={busy || code.length !== 6}>{busy ? 'Verifying…' : 'Verify & save'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function CorrectionModal({ field, profile, onClose, onDone }) {
  const meta = CORRECTIONS[field];
  const [value, setValue] = useState(field === 'dob' ? toInputDate(profile.dob) : field === 'name' ? profile.name || '' : '');
  const [currentValue, setCurrentValue] = useState('');
  const [reason, setReason] = useState('');
  const [photo, setPhoto] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const current = field === 'name' ? profile.name : field === 'dob' ? fmtDate(profile.dob) : '';

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = new FormData();
      body.append('field', field);
      body.append('reason', reason);
      if (field === 'photo') body.append('photo', photo);
      else body.append('value', value);
      if (field === 'academicRecord') body.append('currentValue', currentValue);
      documents.forEach((file) => body.append('documents', file));
      await api.post('/api/profile-requests', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      onDone();
    } catch (err) {
      setError(apiMessage(err, 'Could not submit the request'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Request correction: ${meta.label}`} onClose={onClose} width={560}>
      <Alert type="error" message={error} onClose={() => setError('')} />
      <form onSubmit={submit}>
        {field === 'academicRecord' ? (
          <Field label="What the record shows now">
            <textarea rows="2" required value={currentValue} placeholder="e.g. Semester shown as 3, section B" onChange={(e) => setCurrentValue(e.target.value)} />
          </Field>
        ) : field !== 'photo' && (
          <Field label="Current official value"><input value={current || '—'} disabled /></Field>
        )}

        {field === 'photo' ? (
          <Field label={meta.proposed} hint="JPG or PNG, max 5 MB. Plain background, face clearly visible.">
            <input type="file" accept=".jpg,.jpeg,.png" required onChange={(e) => setPhoto(e.target.files?.[0] || null)} />
          </Field>
        ) : field === 'academicRecord' ? (
          <Field label={meta.proposed}>
            <textarea rows="2" required value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
        ) : (
          <Field label={meta.proposed}>
            <input type={field === 'dob' ? 'date' : 'text'} required value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
        )}

        <Field label="Reason">
          <textarea rows="3" required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label="Supporting documents" hint={`${meta.docs}. PDF, JPG or PNG, up to 3 files of 5 MB each.`}>
          <input
            type="file" multiple accept=".pdf,.jpg,.jpeg,.png"
            required={field !== 'photo'}
            onChange={(e) => setDocuments(Array.from(e.target.files || []).slice(0, 3))}
          />
        </Field>
        <small className="sp-muted">Your official record does not change until the department office approves this request.</small>
        <div className="modal-footer">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit request'}</button>
        </div>
      </form>
    </Modal>
  );
}

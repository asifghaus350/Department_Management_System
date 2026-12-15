import { fileUrl } from '../utils/format';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import { Alert, Card, ErrorBox, Loading, Modal, PageHeader } from '../components/UI';
import '../styles/profile.css';

const FIELD_META = {
  name: { label: 'Full name', type: 'text', hint: 'Change requires registrar approval.' },
  dob: { label: 'Date of birth', type: 'date', hint: 'Part of your admission / HR record.' },
  email: { label: 'Institutional email', type: 'email', hint: 'Issued by the department. Cannot be changed.' },
  phone: { label: 'Mobile number', type: 'tel', placeholder: 'e.g. 9876543210' },
  alternateEmail: { label: 'Alternate personal email', type: 'email', placeholder: 'you@example.com', hint: 'Used for account recovery.' },
  address: { label: 'Address', type: 'text', placeholder: 'Permanent / local address' },
  emergencyContactName: { label: 'Emergency contact name', type: 'text', placeholder: 'Full name' },
  emergencyContactPhone: { label: 'Emergency contact number', type: 'tel', placeholder: 'Mobile number' },
  photo: { label: 'Profile photo', type: 'text', hint: 'Choose a photo from your gallery or take one with the camera (max 5 MB).' },
  researchInterest: { label: 'Research interest', type: 'text', placeholder: 'e.g. Machine Learning' },
  officeHours: { label: 'Office hours', type: 'text', placeholder: 'e.g. Mon-Fri, 10:00-12:00' },
  cabin: { label: 'Cabin / room', type: 'text', placeholder: 'e.g. C-204' },
  qualification: { label: 'Qualification', type: 'text', hint: 'New degrees need HR verification.' },
  rollno: { label: 'Roll number', type: 'text', hint: 'Allotted by the department.' },
  enroll: { label: 'Enrollment number', type: 'text', hint: 'Allotted by the university.' },
  courseId: { label: 'Course', type: 'text', hint: 'Managed by the registrar.' },
  semesterId: { label: 'Semester', type: 'text', hint: 'Managed by the registrar.' },
  facultyId: { label: 'Faculty ID', type: 'text', hint: 'Issued by HR.' },
  hodId: { label: 'HOD ID', type: 'text', hint: 'Issued by HR.' },
  deanId: { label: 'Dean ID', type: 'text', hint: 'Issued by HR.' },
  departmentId: { label: 'Department', type: 'text', hint: 'Assigned by the administration.' },
  username: { label: 'Username', type: 'text', hint: 'Login identity, managed by the admin.' }
};

const PROFILE_GROUPS = {
  student: [
    { title: 'Personal details', description: 'Your identity as recorded by the university.', fields: ['name', 'dob'] },
    { title: 'Academic details', description: 'Managed by the registrar and department.', fields: ['rollno', 'enroll', 'courseId', 'semesterId'] },
    { title: 'Contact details', description: 'How the department can reach you.', fields: ['email', 'phone', 'alternateEmail', 'address'] },
    { title: 'Emergency contact', description: 'Who should we contact in an emergency?', fields: ['emergencyContactName', 'emergencyContactPhone'] },
    { title: 'Profile photo', description: 'Shown on your profile and across the portal.', fields: ['photo'] }
  ],
  faculty: [
    { title: 'Personal details', description: 'Your identity as recorded by the university.', fields: ['name', 'dob'] },
    { title: 'Employment details', description: 'Issued and verified by the department.', fields: ['facultyId', 'departmentId', 'qualification', 'email'] },
    { title: 'Contact details', description: 'How the department can reach you.', fields: ['phone', 'alternateEmail', 'address'] },
    { title: 'Emergency contact', description: 'Who should we contact in an emergency?', fields: ['emergencyContactName', 'emergencyContactPhone'] },
    { title: 'Professional details', description: 'Your teaching and research information.', fields: ['researchInterest', 'officeHours', 'cabin'] },
    { title: 'Profile photo', description: 'Shown on your profile and across the portal.', fields: ['photo'] }
  ],
  hod: [
    { title: 'Personal details', description: 'Your identity as recorded by the university.', fields: ['name', 'dob'] },
    { title: 'Employment details', description: 'Issued and verified by the department.', fields: ['hodId', 'departmentId', 'qualification', 'email'] },
    { title: 'Contact details', description: 'How the department can reach you.', fields: ['phone', 'address'] },
    { title: 'Profile photo', description: 'Shown on your profile and across the portal.', fields: ['photo'] }
  ],
  dean: [
    { title: 'Personal details', description: 'Your identity as recorded by the university.', fields: ['name', 'dob'] },
    { title: 'Employment details', description: 'Issued and verified by the university.', fields: ['deanId', 'qualification', 'email'] },
    { title: 'Contact details', description: 'How the department can reach you.', fields: ['phone', 'address'] },
    { title: 'Profile photo', description: 'Shown on your profile and across the portal.', fields: ['photo'] }
  ],
  admin: [
    { title: 'Account details', description: 'Your administrator identity.', fields: ['username', 'name'] },
    { title: 'Contact details', description: 'Your contact number.', fields: ['phone'] },
    { title: 'Profile photo', description: 'Shown on your profile and across the portal.', fields: ['photo'] }
  ]
};

const REQUESTABLE = {
  student: ['name'],
  faculty: ['name', 'qualification'],
  hod: ['name', 'qualification'],
  dean: ['name', 'qualification'],
  admin: ['name']
};

const ROLE_LABEL = {
  admin: 'Administrator', student: 'Student', faculty: 'Faculty',
  hod: 'Head of Department', dean: 'Dean'
};

const GROUP_ICON = {
  'Personal details': 'user',
  'Academic details': 'book',
  'Employment details': 'building',
  'Account details': 'id',
  'Contact details': 'mail',
  'Emergency contact': 'phone',
  'Professional details': 'briefcase',
  'Profile photo': 'image'
};

const ICON_PATHS = {
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  building: 'M3 21h18M5 21V7l7-4 7 4v14M9 9h1M14 9h1M9 13h1M14 13h1M10 21v-4h4v4',
  id: 'M3 5h18v14H3zM7 15h4M7 11h4M14 15h3M15.5 11.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  mail: 'M4 4h16v16H4zM4 6l8 7 8-7',
  phone: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',
  briefcase: 'M3 7h18v13H3zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18',
  image: 'M3 3h18v18H3zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 21',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  calendar: 'M3 5h18v16H3zM16 3v4M8 3v4M3 10h18',
  key: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v7H2v-7z',
  camera: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  check: 'M20 6L9 17l-5-5'
};

function Icon({ name }) {
  return (
    <svg className="pf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICON_PATHS[name] || ICON_PATHS.user} />
    </svg>
  );
}

// Photo with a graceful fallback: a missing or blocked file shows the initial
// instead of the browser's broken-image icon.
function Avatar({ photo, initial }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photo]);
  if (!photo || failed) return <span className="pf-avatar-initial">{initial}</span>;
  return <img src={fileUrl(photo)} alt="" onError={() => setFailed(true)} />;
}

function toDateInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

const sectionId = (title) => `section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

export default function Profile() {
  const { user, updateLocalUser } = useAuth();
  const { data, loading, error, reload } = useFetch('/api/profile');
  const requests = useFetch('/api/profile-requests');
  const [form, setForm] = useState(null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [requestField, setRequestField] = useState('');
  const [requestValue, setRequestValue] = useState('');
  const [requestReason, setRequestReason] = useState('');
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestMessage, setRequestMessage] = useState('');
  const [requestError, setRequestError] = useState('');

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const current = form || data || {};
  const role = user.role;
  const groups = PROFILE_GROUPS[role] || PROFILE_GROUPS.student;
  const editable = data?.editableFields || current.editableFields || [];
  const canRequest = REQUESTABLE[role] || [];
  const identifier =
    user.identifier || current.username || current.rollno || current.facultyId || current.hodId || current.deanId || '';
  const initial = (current.name || user.name || '?').charAt(0).toUpperCase();
  const joined = current.createdAt
    ? new Date(current.createdAt).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
    : '';

  const isFilled = (key) => String(current[key] || '').trim() !== '';
  const trackable = groups.flatMap((g) => g.fields);
  const completion = trackable.length
    ? Math.round((trackable.filter(isFilled).length / trackable.length) * 100)
    : 100;
  const isDirty = !!form && editable.some((key) => (form[key] || '') !== (data?.[key] || ''));
  const pendingCount = (requests.data || []).filter((item) => item.status === 'pending').length;
  const filledCount = trackable.filter(isFilled).length;
  // Fields the user can fill in themselves right now.
  const missing = groups.flatMap((g) => g.fields.filter((k) => !isFilled(k) && editable.includes(k)).map((k) => ({ key: k, group: g.title })));
  const photoEditable = editable.includes('photo');

  const fieldState = (key) => {
    if (editable.includes(key)) return 'edit';
    if (canRequest.includes(key)) return 'request';
    return 'locked';
  };

  const setField = (key, value) => setForm({ ...current, [key]: value });

  const uploadPhotoFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMessage('');
    setErrorMessage('');
    try {
      const body = new FormData();
      body.append('photo', file);
      const { data: updated } = await api.post('/api/profile/photo', body, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setForm(updated);
      setMessage('Profile photo uploaded');
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not upload photo'));
    } finally {
      setBusy(false);
      event.target.value = '';
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setErrorMessage('');
    try {
      const payload = Object.fromEntries(editable.map((key) => [key, current[key] || '']));
      const { data: updated } = await api.put('/api/profile', payload);
      updateLocalUser({ name: updated.name });
      setForm(updated);
      setMessage('Profile updated successfully');
    } catch (err) {
      setErrorMessage(apiMessage(err, 'Could not update profile'));
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setForm(null);
    setMessage('');
    setErrorMessage('');
  };

  const openRequest = (field) => {
    setRequestField(field);
    setRequestValue(current[field] || '');
    setRequestReason('');
    setRequestMessage('');
    setRequestError('');
  };

  const submitRequest = async (event) => {
    event.preventDefault();
    setRequestBusy(true);
    setRequestMessage('');
    setRequestError('');
    try {
      await api.post('/api/profile-requests', {
        field: requestField,
        value: requestValue,
        reason: requestReason
      });
      setRequestMessage('Request submitted for approval');
      setRequestField('');
      requests.reload();
    } catch (err) {
      setRequestError(apiMessage(err, 'Could not submit request'));
    } finally {
      setRequestBusy(false);
    }
  };

  const displayValue = (key) => {
    const raw = current[key];
    if (!raw) return '';
    if (key === 'dob') {
      const d = new Date(raw);
      return Number.isNaN(d.getTime())
        ? raw
        : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    }
    return raw;
  };

  const renderField = (key) => {
    const meta = FIELD_META[key] || { label: key, type: 'text' };
    const state = fieldState(key);

    if (state !== 'edit') {
      const shown = displayValue(key);
      return (
        <div className={`pf-readonly ${state}`} key={key}>
          <div className="pf-readonly-label">
            <span>{meta.label}</span>
            {state === 'locked'
              ? <span className="pf-lock" title={meta.hint || 'Locked'}><Icon name="lock" /></span>
              : <span className="pf-tag">Approval needed</span>}
          </div>
          <div className="pf-readonly-value">
            <strong className={shown ? '' : 'empty'}>{shown || 'Not provided'}</strong>
            {state === 'request' && (
              <button type="button" className="pf-link-btn" onClick={() => openRequest(key)}>
                <Icon name="edit" /> Request change
              </button>
            )}
          </div>
          {meta.hint && <small className="pf-hint">{meta.hint}</small>}
        </div>
      );
    }

    const value = key === 'dob' ? toDateInput(current.dob) : current[key] || '';
    const input = (
      <input
        type={meta.type}
        value={value}
        placeholder={meta.placeholder}
        onChange={(e) => setField(key, e.target.value)}
      />
    );
    const Wrapper = key === 'photo' ? 'div' : 'label';
    return (
      <Wrapper className={`pf-input ${key === 'photo' ? 'wide' : ''}`} key={key}>
        <span className="pf-input-label">{meta.label}</span>
        {key === 'photo' ? (
          <div className="pf-photo-row">
            <div className="pf-photo-preview">
              <Avatar photo={value} initial={initial} />
            </div>
            <div className="pf-photo-actions">
              <label className="btn small ghost pf-upload-btn">
                🖼 Gallery
                <input type="file" accept="image/*" onChange={uploadPhotoFile} hidden />
              </label>
              <label className="btn small ghost pf-upload-btn">
                📷 Camera
                <input type="file" accept="image/*" capture="environment" onChange={uploadPhotoFile} hidden />
              </label>
            </div>
          </div>
        ) : input}
        {meta.hint && <small className="pf-hint">{meta.hint}</small>}
      </Wrapper>
    );
  };

  return (
    <div className="profile-page">
      <PageHeader title="My profile" subtitle="Manage your personal details and account information" />

      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <section className="profile-hero">
        <div className="profile-hero-avatar">
          <Avatar photo={current.photo} initial={initial} />
          {photoEditable && (
            <label className="pf-avatar-edit" title="Change photo">
              <Icon name="camera" />
              <input type="file" accept="image/*" onChange={uploadPhotoFile} hidden disabled={busy} />
            </label>
          )}
        </div>
        <div className="profile-hero-body">
          <div className="profile-hero-top">
            <h2>{current.name || 'Your profile'}</h2>
            <span className="profile-role-badge">{ROLE_LABEL[role] || role}</span>
          </div>
          <p>{current.email || (identifier ? `Signed in as ${identifier}` : 'Keep your details up to date.')}</p>
          <div className="profile-hero-chips">
            <span><Icon name="id" /> {identifier || '—'}</span>
            {current.courseId && (
              <span><Icon name="book" /> {current.courseId}{current.semesterId ? ` · ${current.semesterId}` : ''}</span>
            )}
            {current.departmentId && <span><Icon name="building" /> {current.departmentId}</span>}
            {joined && <span><Icon name="calendar" /> Since {joined}</span>}
          </div>
        </div>
        <div className="profile-hero-side">
          <div className="pf-ring" style={{ '--pct': completion }}>
            <div><strong>{completion}%</strong><small>complete</small></div>
          </div>
          <small className="pf-ring-caption">{filledCount} of {trackable.length} details filled</small>
          <Link className="btn pf-hero-btn" to="/change-password"><Icon name="key" /> Change password</Link>
        </div>
      </section>

      <div className="profile-layout">
        <aside className="profile-side">
          <Card className="pf-nav-card">
            <h3 className="pf-side-title">On this page</h3>
            <nav className="pf-nav">
              {groups.map((group) => {
                const total = group.fields.length;
                const done = group.fields.filter(isFilled).length;
                return (
                  <a key={group.title} href={`#${sectionId(group.title)}`}>
                    <span className="pf-nav-icon"><Icon name={GROUP_ICON[group.title] || 'user'} /></span>
                    <span className="pf-nav-text">{group.title}</span>
                    <span className={`pf-nav-count ${done === total ? 'done' : ''}`}>{done}/{total}</span>
                  </a>
                );
              })}
            </nav>
            <div className="pf-legend">
              <span><i className="legend-dot edit" /> You can edit</span>
              <span><i className="legend-dot request" /> Needs approval</span>
              <span><i className="legend-dot locked" /> Locked</span>
            </div>
          </Card>

          {missing.length > 0 && (
            <Card className="pf-todo-card">
              <h3 className="pf-side-title">Complete your profile</h3>
              <ul className="pf-todo">
                {missing.map((m) => (
                  <li key={m.key}>
                    <a href={`#${sectionId(m.group)}`}>
                      <span className="pf-todo-dot" />
                      {FIELD_META[m.key]?.label || m.key}
                    </a>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="profile-requests-card">
            <div className="pf-side-head">
              <h3 className="pf-side-title">Change requests</h3>
              {pendingCount > 0 && <span className="req-status pending">{pendingCount} pending</span>}
            </div>
            {requests.data?.length ? requests.data.map((item) => (
              <div className="request-row" key={item._id}>
                <div className="request-row-top">
                  <strong>{FIELD_META[item.field]?.label || item.field}</strong>
                  <span className={`req-status ${item.status}`}>{item.status}</span>
                </div>
                <div className="request-diff">
                  <span className="old">{item.currentValue || '—'}</span>
                  <span className="arrow">→</span>
                  <span className="new">{item.requestedValue}</span>
                </div>
                {item.reason && <small className="request-note">Reason: {item.reason}</small>}
                {item.reviewNote && <small className="request-note">Note: {item.reviewNote}</small>}
              </div>
            )) : (
              <div className="pf-empty">
                <span className="pf-empty-icon"><Icon name="inbox" /></span>
                <p>No change requests yet</p>
                <small>Use “Request change” on fields that need approval.</small>
              </div>
            )}
          </Card>
        </aside>

        <form className="pf-main" onSubmit={save}>
          {groups.map((group) => {
            const editCount = group.fields.filter((k) => fieldState(k) === 'edit').length;
            return (
              <Card className="pf-section" key={group.title} id={sectionId(group.title)}>
                <div className="pf-section-head">
                  <span className="pf-section-icon"><Icon name={GROUP_ICON[group.title] || 'user'} /></span>
                  <div className="pf-section-title">
                    <h3>{group.title}</h3>
                    <p>{group.description}</p>
                  </div>
                  <span className={`pf-section-pill ${editCount ? 'edit' : 'locked'}`}>
                    {editCount ? `${editCount} editable` : 'Read only'}
                  </span>
                </div>
                <div className="pf-section-grid">
                  {group.fields.map(renderField)}
                </div>
              </Card>
            );
          })}

          {editable.some((k) => k !== 'photo') && (
          <div className={`pf-savebar ${isDirty ? 'dirty' : ''}`} aria-hidden={!isDirty}>
            <div className="pf-savebar-msg">
              <i className={`legend-dot ${isDirty ? 'request' : 'edit'}`} />
              <span>{isDirty ? 'You have unsaved changes' : 'All changes saved'}</span>
            </div>
            <div className="profile-savebar-actions">
              <button type="button" className="btn ghost" onClick={reset} disabled={busy || !isDirty}>Discard</button>
              <button className="btn primary" disabled={busy || !isDirty}>{busy ? 'Saving...' : 'Save changes'}</button>
            </div>
          </div>
          )}
        </form>
      </div>

      {requestField && (
        <Modal title={`Request ${FIELD_META[requestField]?.label || requestField} change`} onClose={() => setRequestField('')}>
          <form onSubmit={submitRequest}>
            <Alert message={requestMessage} onClose={() => setRequestMessage('')} />
            <Alert type="error" message={requestError} onClose={() => setRequestError('')} />
            <div className="form-grid">
              <div className="field">
                <span>Current value</span>
                <input value={requestField === 'dob' ? toDateInput(current.dob) : current[requestField] || ''} disabled />
              </div>
              <div className="field">
                <span>New value</span>
                <input value={requestValue} onChange={(e) => setRequestValue(e.target.value)} required />
              </div>
              <div className="field full">
                <span>Reason for change</span>
                <textarea rows="3" value={requestReason} onChange={(e) => setRequestReason(e.target.value)} required />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn ghost" onClick={() => setRequestField('')}>Cancel</button>
              <button className="btn primary" disabled={requestBusy}>{requestBusy ? 'Submitting...' : 'Submit request'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

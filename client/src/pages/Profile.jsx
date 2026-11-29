import { useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import { Alert, Card, ErrorBox, Loading, Modal, PageHeader } from '../components/UI';

const FIELD_META = {
  name: { label: 'Full name', type: 'text', hint: 'Change requires registrar approval.' },
  dob: { label: 'Date of birth', type: 'date', hint: 'Part of your admission / HR record.' },
  email: { label: 'Institutional email', type: 'email', hint: 'Issued by the department. Cannot be changed.' },
  phone: { label: 'Mobile number', type: 'tel', placeholder: 'e.g. 9876543210' },
  alternateEmail: { label: 'Alternate personal email', type: 'email', placeholder: 'you@example.com', hint: 'Used for account recovery.' },
  address: { label: 'Address', type: 'text', placeholder: 'Permanent / local address' },
  emergencyContactName: { label: 'Emergency contact name', type: 'text', placeholder: 'Full name' },
  emergencyContactPhone: { label: 'Emergency contact number', type: 'tel', placeholder: 'Mobile number' },
  photo: { label: 'Profile photo URL', type: 'url', placeholder: 'https://...' },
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
    { title: 'Profile photo', description: 'Paste a link to your photo.', fields: ['photo'] }
  ],
  faculty: [
    { title: 'Personal details', description: 'Your identity as recorded by the university.', fields: ['name', 'dob'] },
    { title: 'Employment details', description: 'Issued and verified by the department.', fields: ['facultyId', 'departmentId', 'qualification', 'email'] },
    { title: 'Contact details', description: 'How the department can reach you.', fields: ['phone', 'alternateEmail', 'address'] },
    { title: 'Emergency contact', description: 'Who should we contact in an emergency?', fields: ['emergencyContactName', 'emergencyContactPhone'] },
    { title: 'Professional details', description: 'Your teaching and research information.', fields: ['researchInterest', 'officeHours', 'cabin'] },
    { title: 'Profile photo', description: 'Paste a link to your photo.', fields: ['photo'] }
  ],
  hod: [
    { title: 'Personal details', description: 'Your identity as recorded by the university.', fields: ['name', 'dob'] },
    { title: 'Employment details', description: 'Issued and verified by the department.', fields: ['hodId', 'departmentId', 'qualification', 'email'] },
    { title: 'Contact details', description: 'How the department can reach you.', fields: ['phone', 'address'] }
  ],
  dean: [
    { title: 'Personal details', description: 'Your identity as recorded by the university.', fields: ['name', 'dob'] },
    { title: 'Employment details', description: 'Issued and verified by the university.', fields: ['deanId', 'qualification', 'email'] },
    { title: 'Contact details', description: 'How the department can reach you.', fields: ['phone', 'address'] }
  ],
  admin: [
    { title: 'Account details', description: 'Your administrator identity.', fields: ['username', 'name'] },
    { title: 'Contact details', description: 'Your contact number.', fields: ['phone'] }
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

const STATE_LABEL = {
  edit: 'Editable',
  request: 'Needs approval',
  locked: 'Locked'
};

function toDateInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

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

  const fieldState = (key) => {
    if (editable.includes(key)) return 'edit';
    if (canRequest.includes(key)) return 'request';
    return 'locked';
  };

  const setField = (key, value) => setForm({ ...current, [key]: value });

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

  const renderField = (key) => {
    const meta = FIELD_META[key] || { label: key, type: 'text' };
    const state = fieldState(key);
    const value = key === 'dob' ? toDateInput(current.dob) : current[key] || '';
    return (
      <div className={`profile-field ${state}`} key={key}>
        <div className="profile-field-head">
          <span>{meta.label}</span>
          <em className={`field-state ${state}`}>{STATE_LABEL[state]}</em>
        </div>
        <div className="profile-field-control">
          <input
            type={meta.type}
            value={value}
            placeholder={state === 'edit' ? meta.placeholder : ''}
            disabled={state !== 'edit'}
            onChange={(e) => setField(key, e.target.value)}
          />
          {state === 'request' && (
            <button type="button" className="btn small ghost" onClick={() => openRequest(key)}>
              Request change
            </button>
          )}
        </div>
        {state !== 'edit' && meta.hint && <small className="profile-field-hint">{meta.hint}</small>}
      </div>
    );
  };

  return (
    <div className="profile-page">
      <PageHeader
        title="My profile"
        subtitle="Manage your personal details and account information"
        action={<Link className="btn ghost" to="/change-password">Change password</Link>}
      />

      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <section className="profile-hero">
        <div className="profile-hero-avatar">
          {current.photo ? <img src={current.photo} alt="" /> : initial}
        </div>
        <div className="profile-hero-body">
          <div className="profile-hero-top">
            <h2>{current.name || 'Your profile'}</h2>
            <span className="profile-role-badge">{ROLE_LABEL[role] || role}</span>
          </div>
          <p>{identifier ? `Signed in as ${identifier}` : 'Keep your details up to date.'}</p>
          <div className="profile-hero-meta">
            <span><small>Login ID</small><strong>{identifier || '—'}</strong></span>
            {current.departmentId && <span><small>Department</small><strong>{current.departmentId}</strong></span>}
            {joined && <span><small>Member since</small><strong>{joined}</strong></span>}
          </div>
        </div>
      </section>

      <div className="profile-layout">
        <aside className="profile-side">
          <Card className="profile-side-card">
            <div className="profile-side-head">
              <div className="profile-side-avatar">
                {current.photo ? <img src={current.photo} alt="" /> : initial}
              </div>
              <div className="profile-side-name">
                <strong>{current.name || 'Account'}</strong>
                <small>{ROLE_LABEL[role] || role}</small>
              </div>
            </div>
            <dl className="profile-detail-list">
              <div className="profile-detail"><dt>Role</dt><dd>{ROLE_LABEL[role] || role}</dd></div>
              <div className="profile-detail"><dt>Login ID</dt><dd>{identifier || '—'}</dd></div>
              {current.departmentId && <div className="profile-detail"><dt>Department</dt><dd>{current.departmentId}</dd></div>}
              {joined && <div className="profile-detail"><dt>Member since</dt><dd>{joined}</dd></div>}
            </dl>
            <Link className="btn ghost block profile-side-action" to="/change-password">Update password</Link>
          </Card>

          <Card className="profile-requests-card">
            <div className="card-title">
              <h2>Change requests</h2>
              <span>{requests.data?.length || 0}</span>
            </div>
            {requests.data?.length ? requests.data.map((item) => (
              <div className="request-row" key={item._id}>
                <div className="request-row-top">
                  <strong>{FIELD_META[item.field]?.label || item.field}</strong>
                  <span className={`req-status ${item.status}`}>{item.status}</span>
                </div>
                <small>{item.currentValue || '—'} <span className="muted">to</span> {item.requestedValue}</small>
                {item.reason && <small className="request-note">Reason: {item.reason}</small>}
                {item.reviewNote && <small className="request-note">Note: {item.reviewNote}</small>}
              </div>
            )) : <p className="muted profile-empty">No change requests yet.</p>}
          </Card>
        </aside>

        <Card className="profile-form-card">
          <div className="profile-legend">
            <span><i className="legend-dot edit" /> Editable by you</span>
            <span><i className="legend-dot request" /> Needs admin approval</span>
            <span><i className="legend-dot locked" /> Locked by the department</span>
          </div>
          <form onSubmit={save}>
            <div className="profile-form-body">
              {groups.map((group) => (
                <section className="profile-section" key={group.title}>
                  <div className="profile-section-head">
                    <h3>{group.title}</h3>
                    <p>{group.description}</p>
                  </div>
                  <div className="profile-section-grid">
                    {group.fields.map(renderField)}
                  </div>
                </section>
              ))}
            </div>

            <div className="profile-savebar">
              <small>Only editable fields are saved. Others stay disabled.</small>
              <div className="profile-savebar-actions">
                <button type="button" className="btn ghost" onClick={reset} disabled={busy || !form}>Reset</button>
                <button className="btn primary" disabled={busy || !form}>{busy ? 'Saving...' : 'Save changes'}</button>
              </div>
            </div>
          </form>
        </Card>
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

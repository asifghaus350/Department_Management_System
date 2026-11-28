import { useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiMessage } from '../api/http';
import useFetch from '../api/useFetch';
import { useAuth } from '../context/AuthContext';
import { Alert, Card, ErrorBox, Field, Loading, PageHeader } from '../components/UI';

const FIELD_META = {
  name: { label: 'Full name', placeholder: 'Enter your full name', type: 'text', autoComplete: 'name' },
  email: { label: 'Email address', placeholder: 'you@example.com', type: 'email', autoComplete: 'email' },
  phone: { label: 'Phone number', placeholder: 'e.g. 9876543210', type: 'tel', autoComplete: 'tel' },
  address: { label: 'Address', placeholder: 'City, state', type: 'text', autoComplete: 'street-address' },
  qualification: { label: 'Qualification', placeholder: 'e.g. Ph.D, M.Tech', type: 'text', autoComplete: 'off' },
  researchInterest: { label: 'Research interest', placeholder: 'e.g. Machine Learning', type: 'text', autoComplete: 'off' }
};

const ROLE_FIELDS = {
  admin: { personal: ['name', 'phone'], extra: [] },
  student: { personal: ['name', 'email', 'phone'], extra: ['address'] },
  faculty: { personal: ['name', 'email', 'phone'], extra: ['qualification', 'address', 'researchInterest'] },
  hod: { personal: ['name', 'email', 'phone'], extra: ['qualification', 'address'] },
  dean: { personal: ['name', 'email', 'phone'], extra: ['qualification', 'address'] }
};

const ROLE_LABEL = {
  admin: 'Administrator',
  student: 'Student',
  faculty: 'Faculty',
  hod: 'Head of Department',
  dean: 'Dean'
};

export default function Profile() {
  const { user, updateLocalUser } = useAuth();
  const { data, loading, error, reload } = useFetch('/api/profile');
  const [form, setForm] = useState(null);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const current = form || data || {};
  const role = user.role;
  const groups = ROLE_FIELDS[role] || ROLE_FIELDS.student;
  const editable = [...groups.personal, ...groups.extra];

  const identifier =
    user.identifier ||
    current.username ||
    current.rollno ||
    current.facultyId ||
    current.hodId ||
    current.deanId ||
    '';
  const initial = (current.name || user.name || '?').charAt(0).toUpperCase();
  const joined = current.createdAt
    ? new Date(current.createdAt).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
    : '';

  const details = [
    { label: 'Role', value: ROLE_LABEL[role] || role },
    { label: 'Login ID', value: identifier || '—' },
    current.departmentId ? { label: 'Department', value: current.departmentId } : null,
    current.courseId ? { label: 'Course', value: current.courseId } : null,
    current.semesterId ? { label: 'Semester', value: current.semesterId } : null,
    joined ? { label: 'Member since', value: joined } : null
  ].filter(Boolean);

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

  const renderField = (key) => {
    const meta = FIELD_META[key];
    return (
      <Field key={key} label={meta.label}>
        <input
          type={meta.type}
          value={current[key] || ''}
          placeholder={meta.placeholder}
          autoComplete={meta.autoComplete}
          onChange={(e) => setField(key, e.target.value)}
        />
      </Field>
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
        <div className="profile-hero-avatar">{initial}</div>
        <div className="profile-hero-body">
          <div className="profile-hero-top">
            <h2>{current.name || 'Your profile'}</h2>
            <span className="profile-role-badge">{ROLE_LABEL[role] || role}</span>
          </div>
          <p>{identifier ? `Signed in as ${identifier}` : 'Keep your details up to date.'}</p>
          <div className="profile-hero-meta">
            <span>
              <small>Login ID</small>
              <strong>{identifier || '—'}</strong>
            </span>
            {current.departmentId && (
              <span>
                <small>Department</small>
                <strong>{current.departmentId}</strong>
              </span>
            )}
            {joined && (
              <span>
                <small>Member since</small>
                <strong>{joined}</strong>
              </span>
            )}
          </div>
        </div>
      </section>

      <div className="profile-layout">
        <aside className="profile-side">
          <Card className="profile-side-card">
            <div className="profile-side-head">
              <div className="profile-side-avatar">{initial}</div>
              <div className="profile-side-name">
                <strong>{current.name || 'Account'}</strong>
                <small>{ROLE_LABEL[role] || role}</small>
              </div>
            </div>

            <dl className="profile-detail-list">
              {details.map((item) => (
                <div className="profile-detail" key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
            </dl>

            <Link className="btn ghost block profile-side-action" to="/change-password">
              Update password
            </Link>
          </Card>
        </aside>

        <Card className="profile-form-card">
          <form onSubmit={save}>
            <div className="profile-form-body">
              <section className="profile-section">
                <div className="profile-section-head">
                  <h3>Personal information</h3>
                  <p>Basic details shown across the portal.</p>
                </div>
                <div className="profile-section-grid">
                  {groups.personal.map(renderField)}
                </div>
              </section>

              {groups.extra.length > 0 && (
                <section className="profile-section">
                  <div className="profile-section-head">
                    <h3>Additional details</h3>
                    <p>Optional information that helps the department reach you.</p>
                  </div>
                  <div className="profile-section-grid">
                    {groups.extra.map(renderField)}
                  </div>
                </section>
              )}
            </div>

            <div className="profile-savebar">
              <small>{busy ? 'Saving your changes…' : 'Changes apply immediately after saving.'}</small>
              <div className="profile-savebar-actions">
                <button type="button" className="btn ghost" onClick={reset} disabled={busy || !form}>
                  Reset
                </button>
                <button className="btn primary" disabled={busy}>
                  {busy ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}

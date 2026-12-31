import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { homeFor } from '../utils/roleHome';
import { apiMessage } from '../api/http';
import { Alert, Card, PageHeader } from '../components/UI';

const EMPTY = { currentPassword: '', newPassword: '' };

function strengthOf(value) {
  if (!value) return { score: 0, label: 'Enter a new password', tone: '' };
  let score = 0;
  if (value.length >= 4) score += 1;
  if (value.length >= 8) score += 1;
  if (/[A-Za-z]/.test(value) && /\d/.test(value)) score += 1;
  if (/[^A-Za-z0-9]/.test(value)) score += 1;
  score = Math.min(score, 4);
  const labels = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'];
  const tones = ['', 'low', 'average', 'average', 'good'];
  return { score, label: labels[score], tone: tones[score] };
}

function PasswordField({ label, value, onChange, placeholder, autoComplete, show, onToggle, hint }) {
  return (
    <div className="pw-field">
      <span className="pw-label">{label}</span>
      <div className="pw-input-wrap">
        <input
          type={show ? 'text' : 'password'}
          value={value}
          placeholder={placeholder}
          autoComplete={autoComplete}
          required
          onChange={(event) => onChange(event.target.value)}
        />
        <button type="button" className="pw-toggle" onClick={onToggle} aria-label={show ? 'Hide password' : 'Show password'}>
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
      {hint && <small className="pw-hint">{hint}</small>}
    </div>
  );
}

export default function ChangePassword() {
  const { changePassword, user } = useAuth();
  // This page sits outside the portal layout, so it needs its own way back.
  const home = homeFor(user?.activeRole || user?.role);
  const [form, setForm] = useState(EMPTY);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);

  const strength = strengthOf(form.newPassword);

  const submit = async (event) => {
    event.preventDefault();
    setMessage('');
    setError('');
    setBusy(true);
    try {
      const data = await changePassword(form);
      setMessage(data.message);
      setForm(EMPTY);
      setShowCurrent(false);
      setShowNew(false);
    } catch (err) {
      setError(apiMessage(err, 'Could not change password'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="security-page">
      <PageHeader
        title="Change password"
        subtitle="Keep your account secure"
        action={<Link className="btn small ghost" to={home}>← Back to portal</Link>}
      />

      <div className="security-layout">
        <Card className="security-card">
          <div className="security-head">
            <div className="security-shield">S</div>
            <div>
              <h2>Password settings</h2>
              <p>Update the password you use to sign in to the portal.</p>
            </div>
          </div>

          <Alert message={message} onClose={() => setMessage('')} />
          <Alert type="error" message={error} onClose={() => setError('')} />

          <form onSubmit={submit}>
            <div className="security-form-body">
              <PasswordField
                label="Current password"
                value={form.currentPassword}
                onChange={(value) => setForm({ ...form, currentPassword: value })}
                placeholder="Enter your current password"
                autoComplete="current-password"
                show={showCurrent}
                onToggle={() => setShowCurrent((value) => !value)}
              />

              <PasswordField
                label="New password"
                value={form.newPassword}
                onChange={(value) => setForm({ ...form, newPassword: value })}
                placeholder="Enter a new password"
                autoComplete="new-password"
                show={showNew}
                onToggle={() => setShowNew((value) => !value)}
              />

              {form.newPassword && (
                <div className="pw-strength">
                  <div className="pw-strength-bars">
                    {[1, 2, 3, 4].map((step) => (
                      <span
                        key={step}
                        className={step <= strength.score ? `filled ${strength.tone}` : ''}
                      />
                    ))}
                  </div>
                  <small className={strength.tone}>{strength.label}</small>
                </div>
              )}

              <ul className="pw-checks">
                <li className={form.newPassword.length >= 4 ? 'ok' : ''}>
                  At least 4 characters <em>required</em>
                </li>
                <li className={form.newPassword.length >= 8 ? 'ok' : ''}>
                  Use 8 or more characters (recommended)
                </li>
                <li className={/[A-Za-z]/.test(form.newPassword) && /\d/.test(form.newPassword) ? 'ok' : ''}>
                  Mix letters and numbers
                </li>
              </ul>
            </div>

            <div className="security-savebar">
              <small>Your new password takes effect immediately.</small>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Saving...' : 'Update password'}
              </button>
            </div>
          </form>
        </Card>

        <Card className="security-tips">
          <h3>Stay secure</h3>
          <p className="security-tips-intro">A few habits that keep your account safe:</p>
          <ul>
            <li>Use a password you have not used elsewhere.</li>
            <li>Combine letters, numbers and symbols.</li>
            <li>Never share your password with anyone.</li>
            <li>Change it if you suspect someone else knows it.</li>
          </ul>
          <div className="security-note">
            <strong>Good to know</strong>
            <span>You will stay signed in after changing your password.</span>
          </div>
        </Card>
      </div>
    </div>
  );
}

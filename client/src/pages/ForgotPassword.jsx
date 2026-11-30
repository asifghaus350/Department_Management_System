import { useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiMessage } from '../api/http';
import { Alert, Field } from '../components/UI';

export default function ForgotPassword() {
  const [form, setForm] = useState({ username: '', usertype: 'student', reason: '' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const { data } = await api.post('/api/auth/reset-request', form);
      setMessage(data.message);
      setForm({ username: '', usertype: 'student', reason: '' });
    } catch (err) {
      setError(apiMessage(err, 'Could not submit request'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-visual">
        <div className="login-brand">
          <div className="brand-mark">D</div>
          <div><strong>DMS</strong><small>Department Management System</small></div>
        </div>
        <h1>Reset your password.</h1>
        <p>There is no email or OTP step. Submit a request with your ID and reason — the administrator will verify it and reset your password manually.</p>
        <div className="login-features"><span>◉ Admin verified</span><span>✓ No email needed</span></div>
      </div>
      <div className="login-panel">
        <form className="login-card" onSubmit={submit}>
          <h2>Forgot password</h2>
          <p className="login-subtitle">Send a reset request to the administrator</p>
          <Alert message={message} onClose={() => setMessage('')} />
          <Alert type="error" message={error} onClose={() => setError('')} />
          <Field label="User type">
            <select value={form.usertype} onChange={(e) => setForm({ ...form, usertype: e.target.value })}>
              <option value="student">Student</option>
              <option value="faculty">Faculty</option>
              <option value="hod">Head of Department</option>
              <option value="dean">Dean</option>
              <option value="admin">Admin</option>
            </select>
          </Field>
          <Field label="Your ID / username"><input required value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="Roll number / Faculty ID / username" /></Field>
          <Field label="Reason"><textarea rows="3" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Why do you need a reset?" /></Field>
          <button className="btn primary block" disabled={busy}>{busy ? 'Submitting…' : 'Submit request'}</button>
          <p className="auth-switch"><Link to="/login">Back to sign in</Link></p>
        </form>
      </div>
    </div>
  );
}

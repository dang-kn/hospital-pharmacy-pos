import React, { useState } from 'react';
import { LogIn, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const SignInPage: React.FC = () => {
  const { login } = useAuth();
  const [username, setUsername] = useState('director');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await login(username, password);
    } catch (err: any) {
      setError(err.message || 'Sign-in failed. Verify your username and password and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="signin-wrap">
      <div className="signin-box">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <ShieldCheck size={32} color="#0B4F8A" />
          <h1 style={{ margin: 0 }}>Hospital Pharmacy Sign In</h1>
        </div>
        <p className="secondary-text">
          Enter your hospital pharmacy credentials. Every session and action is audited.
        </p>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="login-username">Username</label>
            <input
              id="login-username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              autoFocus
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%' }}
            disabled={busy}
          >
            <LogIn size={22} />
            {busy ? 'Signing In...' : 'Sign In'}
          </button>
        </form>

        <div
          style={{
            marginTop: 20,
            paddingTop: 16,
            borderTop: '2px solid #9CA3AF',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Starter Operational Accounts</div>
          <div className="secondary-text">
            Default password for starter accounts: <code>ChangeMe123!</code>
          </div>
          <div className="secondary-text" style={{ marginTop: 6 }}>
            <code>director</code> (PD) · <code>sysadmin</code> (SA) · <code>chiefpharm</code> (CP) ·{' '}
            <code>storemgr</code> (SM) · <code>opdhead</code> (UH) · <code>cashier1</code> (CA, PIN
            1234) · <code>auditor</code> (AU) · <code>finance</code> (FO)
          </div>
        </div>
      </div>
    </div>
  );
};

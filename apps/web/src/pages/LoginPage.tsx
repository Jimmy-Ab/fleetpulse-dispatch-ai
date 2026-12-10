import { useState, type FormEvent } from 'react';
import { ApiClientError, dispatchApiClient } from '../services/api-client';
import { setSession } from '../services/session';
import { describeError } from '../lib/format';
import { BrandMark } from '../components/dispatch/TopBar';

/** Sign-in for dispatchers and viewers. Accounts come from DISPATCHER_USERS on the API. */
export function LoginPage(): JSX.Element {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      setSession(await dispatchApiClient.login({ username, password }));
    } catch (cause) {
      // On this page a 401 means a wrong password, not an expired session, so show the API's own reason.
      setError(cause instanceof ApiClientError && (cause.statusCode === 401 || cause.statusCode === 429) ? cause.message : describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form className="login-card surface" onSubmit={(event) => void submit(event)} aria-labelledby="login-title">
        <div className="brand">
          <BrandMark />
          <div>
            <h1 id="login-title">FleetPulse</h1>
            <p>Sign in to the dispatch console</p>
          </div>
        </div>
        <label className="field">
          <span>Username</span>
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        </label>
        {error && <p className="hint tone-critical" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {import.meta.env.DEV && (
          <p className="hint">Local demo: sign in as <strong>dispatcher</strong> or <strong>viewer</strong> with the password <strong>fleetpulse-demo</strong>. These accounts only exist while DISPATCHER_USERS is empty outside production.</p>
        )}
      </form>
    </main>
  );
}

import { useState, type FormEvent } from 'react';
import { api, errorText, type Session } from '../api';

export interface LoginScreenProps {
  reason?: string;
  onLoggedIn: (session: Session) => void;
}

export function LoginScreen({ reason, onLoggedIn }: LoginScreenProps) {
  const [arl, setArl] = useState('');
  const [error, setError] = useState<string | null>(reason ?? null);
  const [busy, setBusy] = useState<'login' | 'scan' | null>(null);

  const finish = async (action: () => Promise<Session>, mode: 'login' | 'scan'): Promise<void> => {
    setBusy(mode);
    setError(null);
    try {
      onLoggedIn(await action());
    } catch (loginError) {
      setError(errorText(loginError));
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const token = arl.trim();
    if (token === '') {
      setError('Paste your Deezer ARL token.');
      return;
    }
    void finish(() => api.login(token), 'login');
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark" aria-hidden="true">
            ♫
          </span>
          <div>
            <h1>Deemix GUI</h1>
            <p className="muted">Log in with your Deezer account to browse and download.</p>
          </div>
        </div>

        <form className="login-form" onSubmit={handleSubmit}>
          <label className="field">
            <span className="field-label">Deezer ARL token</span>
            <textarea
              className="input arl-input"
              rows={3}
              value={arl}
              spellCheck={false}
              autoComplete="off"
              placeholder="Paste the value of the “arl” cookie here"
              onChange={(event) => setArl(event.target.value)}
              disabled={busy !== null}
            />
          </label>

          {error ? (
            <p className="inline-error" role="alert">
              {error}
            </p>
          ) : null}

          <button className="button primary wide" type="submit" disabled={busy !== null}>
            {busy === 'login' ? 'Checking ARL…' : 'Log in'}
          </button>
        </form>

        <button
          className="button wide"
          type="button"
          onClick={() => void finish(api.loginFromBrowser, 'scan')}
          disabled={busy !== null}
        >
          {busy === 'scan' ? 'Reading browser cookies…' : 'Find my ARL in this browser'}
        </button>

        <div className="login-help">
          <h2>How to find your ARL</h2>
          <ol>
            <li>Open deezer.com in Firefox or Chrome and log in.</li>
            <li>
              Press <strong>Find my ARL in this browser</strong> above. The server reads the{' '}
              <code>arl</code> cookie from the browser files on this computer.
            </li>
            <li>
              If that does not work, open the developer tools (F12) on deezer.com, copy the cookie named{' '}
              <code>arl</code> and paste it above.
            </li>
          </ol>
          <p className="muted small">
            The browser scan works only when the browser and this server run on the same computer. The
            ARL is kept on the server only. If downloads stop working later, log out and log in again.
          </p>
        </div>
      </div>
    </div>
  );
}

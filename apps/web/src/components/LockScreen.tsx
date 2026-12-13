import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api';

export interface LockScreenProps {
  /** True when the server has an access password. False means it allows this machine only. */
  passwordRequired: boolean;
  onUnlocked: () => void;
}

/** Shown instead of the app when another device opens it without the access password. */
export function LockScreen({ passwordRequired, onUnlocked }: LockScreenProps) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (password === '') {
      setError('Type the access password.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await api.unlock(password);
      onUnlocked();
    } catch (unlockError) {
      setError(errorText(unlockError));
    } finally {
      setBusy(false);
    }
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
            <p className="muted">This app is locked for other devices.</p>
          </div>
        </div>

        {passwordRequired ? (
          <form className="login-form" onSubmit={(event) => void submit(event)}>
            <label className="field">
              <span className="field-label">Access password</span>
              <input
                className="input"
                type="password"
                value={password}
                autoComplete="current-password"
                autoFocus
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy}
              />
            </label>

            {error ? (
              <p className="inline-error" role="alert">
                {error}
              </p>
            ) : null}

            <button className="button primary wide" type="submit" disabled={busy}>
              {busy ? 'Checking…' : 'Unlock'}
            </button>
          </form>
        ) : (
          <p className="inline-error" role="alert">
            No access password is set. Open the app on the computer that runs the server, then set a
            password in Settings.
          </p>
        )}

        <div className="login-help">
          <h2>Why is this page here?</h2>
          <p className="muted small">
            The server answers other devices only when an access password is set. This keeps your
            library and your Deezer account away from other people on the network.
          </p>
        </div>
      </div>
    </div>
  );
}

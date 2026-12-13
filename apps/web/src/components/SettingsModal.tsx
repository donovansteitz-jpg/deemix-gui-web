import { useEffect, useState, type FormEvent } from 'react';
import {
  api,
  BITRATES,
  errorText,
  type Bitrate,
  type Settings,
  type ShareSummary,
} from '../api';

export interface SettingsModalProps {
  open: boolean;
  settings: Settings;
  saving: boolean;
  onClose: () => void;
  onSave: (patch: Partial<Settings>) => Promise<void>;
  accessPasswordSet: boolean;
  /** True when another device has Settings open and the app has no password. */
  accessOpenWarning: boolean;
  onChangeAccessPassword: (password: string) => Promise<void>;
  milkdropBackground: boolean;
  onToggleMilkdrop: () => void;
}

export function SettingsModal({
  open,
  settings,
  saving,
  onClose,
  onSave,
  accessPasswordSet,
  accessOpenWarning,
  onChangeAccessPassword,
  milkdropBackground,
  onToggleMilkdrop,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [error, setError] = useState<string | null>(null);
  const [accessPassword, setAccessPassword] = useState('');
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessNote, setAccessNote] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [shares, setShares] = useState<ShareSummary[] | null>(null);
  const [sharesError, setSharesError] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setError(null);
    }
  }, [open, settings]);

  // Clear the password fields on open only, so the "saved" note survives a settings refresh.
  useEffect(() => {
    if (!open) return;
    setAccessPassword('');
    setAccessNote(null);
    setAccessError(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setShares(null);
    setSharesError(null);
    api
      .shares()
      .then((result) => {
        if (active) setShares(result.shares);
      })
      .catch((loadError: unknown) => {
        if (active) setSharesError(errorText(loadError));
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const applyAccessPassword = async (password: string): Promise<void> => {
    setAccessBusy(true);
    setAccessNote(null);
    setAccessError(null);
    try {
      await onChangeAccessPassword(password);
      setAccessPassword('');
      setAccessNote(
        password === ''
          ? 'Password removed. Other devices can open the app again.'
          : 'Password saved. Other devices must type it.',
      );
    } catch (changeError) {
      setAccessError(errorText(changeError));
    } finally {
      setAccessBusy(false);
    }
  };

  const revokeShare = async (id: string): Promise<void> => {
    if (!window.confirm('Revoke this link? It stops working for everyone.')) return;
    setShareBusy(id);
    setSharesError(null);
    try {
      await api.deleteShare(id);
      setShares((current) => (current === null ? current : current.filter((entry) => entry.id !== id)));
    } catch (revokeError) {
      setSharesError(errorText(revokeError));
    } finally {
      setShareBusy(null);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);
    try {
      await onSave({
        downloadDir: draft.downloadDir,
        deemixConfigDir: draft.deemixConfigDir,
        deemixBin: draft.deemixBin,
        bitrate: draft.bitrate,
        maxConcurrency: draft.maxConcurrency,
      });
    } catch (saveError) {
      setError(errorText(saveError));
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <form onSubmit={(event) => void handleSubmit(event)}>
          <div className="modal-head">
            <h2 id="settings-title">Settings</h2>
            <button className="button ghost small" type="button" onClick={onClose} aria-label="Close settings">
              Close
            </button>
          </div>

          <div className="switch-row">
            <span className="switch-text">
              <span className="field-label">MilkDrop background</span>
              <span className="hint">Draw the animated visualizer behind menus and libraries.</span>
            </span>
            <input
              className="switch-input"
              type="checkbox"
              checked={milkdropBackground}
              onChange={onToggleMilkdrop}
              aria-label="MilkDrop background"
            />
          </div>

          <label className="field">
            <span className="field-label">Download directory</span>
            <input
              className="input"
              type="text"
              value={draft.downloadDir}
              spellCheck={false}
              onChange={(event) => setDraft({ ...draft, downloadDir: event.target.value })}
              required
            />
            <span className="hint">Absolute path where deemix writes the music files.</span>
          </label>

          <label className="field">
            <span className="field-label">deemix binary</span>
            <input
              className="input"
              type="text"
              value={draft.deemixBin}
              spellCheck={false}
              placeholder="deemix"
              onChange={(event) => setDraft({ ...draft, deemixBin: event.target.value })}
              required
            />
            <span className="hint">Command name on PATH, or a full path to the binary.</span>
          </label>

          <label className="field">
            <span className="field-label">deemix config folder</span>
            <input
              className="input"
              type="text"
              value={draft.deemixConfigDir}
              spellCheck={false}
              onChange={(event) => setDraft({ ...draft, deemixConfigDir: event.target.value })}
              required
            />
            <span className="hint">Your ARL is written to <code>.arl</code> in this folder for the CLI.</span>
          </label>

          <div className="field-row">
            <label className="field">
              <span className="field-label">Bitrate</span>
              <select
                className="input"
                value={draft.bitrate}
                onChange={(event) => setDraft({ ...draft, bitrate: event.target.value as Bitrate })}
              >
                {BITRATES.map((bitrate) => (
                  <option key={bitrate} value={bitrate}>
                    {bitrate === 'flac' ? 'FLAC (lossless)' : `${bitrate} kbps`}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span className="field-label">Parallel downloads</span>
              <input
                className="input"
                type="number"
                min={1}
                max={10}
                step={1}
                value={draft.maxConcurrency}
                onChange={(event) => setDraft({ ...draft, maxConcurrency: Number(event.target.value) })}
              />
            </label>
          </div>

          <div className="settings-section">
            <h3>Access from other devices</h3>
            {accessOpenWarning ? (
              <p className="settings-warning" role="alert">
                You opened Settings from another device, and the app has no access password.
                Anyone on your network can open it. Type a password to lock it.
              </p>
            ) : null}
            <label className="field">
              <span className="field-label">Access password</span>
              <input
                className="input"
                type="password"
                value={accessPassword}
                autoComplete="new-password"
                placeholder={accessPasswordSet ? 'A password is set' : 'At least 8 characters'}
                onChange={(event) => setAccessPassword(event.target.value)}
              />
              <span className="hint">
                This computer never asks for it. With no password, every device on your network can
                browse and play. Only this computer can change the account, change settings, or start
                downloads. Set a password to do those from another device. Press Remove password to
                turn it off again.
              </span>
            </label>

            {accessError ? (
              <p className="inline-error" role="alert">
                {accessError}
              </p>
            ) : null}
            {accessNote ? (
              <p className="hint" role="status">
                {accessNote}
              </p>
            ) : null}

            <div className="field-row">
              <button
                className="button"
                type="button"
                disabled={accessBusy || accessPassword.trim().length < 8}
                onClick={() => void applyAccessPassword(accessPassword)}
              >
                {accessBusy ? 'Saving…' : accessPasswordSet ? 'Change password' : 'Set password'}
              </button>
              {accessPasswordSet ? (
                <button
                  className="button ghost"
                  type="button"
                  disabled={accessBusy}
                  onClick={() => {
                    if (window.confirm('Remove the access password? Other devices on the network can then open the app.')) {
                      void applyAccessPassword('');
                    }
                  }}
                >
                  Remove password
                </button>
              ) : null}
            </div>
          </div>

          <div className="settings-section">
            <h3>Shared links</h3>
            {sharesError ? (
              <p className="inline-error" role="alert">
                {sharesError}
              </p>
            ) : null}
            {shares === null && sharesError === null ? <p className="hint">Loading…</p> : null}
            {shares !== null && shares.length === 0 ? (
              <p className="hint">No share links yet. Open a playlist and press Share link.</p>
            ) : null}
            {shares !== null && shares.length > 0 ? (
              <ul className="share-manage">
                {shares.map((share) => (
                  <li className="share-manage-row" key={share.id}>
                    <span className="share-manage-main">
                      <span className="share-manage-title">{share.title}</span>
                      <span className="hint">
                        {share.trackCount} tracks · created{' '}
                        {new Date(share.createdAt).toLocaleDateString()} ·{' '}
                        {share.expiresAt === null
                          ? 'never expires'
                          : `expires ${new Date(share.expiresAt).toLocaleDateString()}`}
                      </span>
                    </span>
                    <button
                      className="button ghost small"
                      type="button"
                      disabled={shareBusy === share.id}
                      onClick={() => void revokeShare(share.id)}
                    >
                      {shareBusy === share.id ? 'Revoking…' : 'Revoke'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {error ? (
            <p className="inline-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="modal-actions">
            <button className="button ghost" type="button" onClick={onClose}>
              Cancel
            </button>
            <button className="button primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

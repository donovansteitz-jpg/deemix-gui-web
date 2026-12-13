import { useEffect, useState, type FormEvent } from 'react';
import { BITRATES, errorText, type Bitrate, type Settings } from '../api';

export interface SettingsModalProps {
  open: boolean;
  settings: Settings;
  saving: boolean;
  onClose: () => void;
  onSave: (patch: Partial<Settings>) => Promise<void>;
  milkdropBackground: boolean;
  onToggleMilkdrop: () => void;
}

export function SettingsModal({
  open,
  settings,
  saving,
  onClose,
  onSave,
  milkdropBackground,
  onToggleMilkdrop,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setError(null);
    }
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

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

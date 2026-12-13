import { useState, type FormEvent } from 'react';
import type { NewQueueItem, QueueItem, QueueSnapshot, QueueStatus } from '../api';
import { Cover } from '../ui';

export interface QueueDrawerProps {
  snapshot: QueueSnapshot | null;
  open: boolean;
  pending: string | null;
  onToggle: () => void;
  onPause: () => void;
  onResume: () => void;
  onClearFinished: () => void;
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
  onRemove: (id: string) => void;
  onAddLinks: (items: NewQueueItem[]) => void;
}

/** Titles can hold characters that a file name cannot. */
function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '_');
}

/**
 * Download the finished files to this device.
 * The browser saves them to its usual download folder. Several files come as one ZIP.
 */
function saveToDevice(item: QueueItem): void {
  const archive = (item.fileCount ?? 0) > 1;
  const href = `/api/queue/${item.id}/${archive ? 'archive' : 'file'}`;
  const name = safeName(
    archive ? `${item.title ?? 'download'}.zip` : (item.fileName ?? item.title ?? 'download'),
  );
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

const STATUS_LABELS: Record<QueueStatus, string> = {
  queued: 'Queued',
  running: 'Downloading',
  done: 'Done',
  failed: 'Failed',
  canceled: 'Canceled',
};

function QueueRow({
  item,
  pending,
  onRetry,
  onCancel,
  onRemove,
}: {
  item: QueueItem;
  pending: string | null;
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const busy = pending === item.id;
  const active = item.status === 'running' || item.status === 'queued';
  const fileCount = item.fileCount ?? 0;
  const percent = item.status === 'done' ? 100 : Math.max(0, Math.min(100, item.progress));

  return (
    <li className="queue-row">
      <Cover src={item.cover ?? null} alt="" className="queue-cover" />
      <div className="queue-row-main">
        <div className="queue-row-top">
          <span className="queue-title" title={item.title ?? item.url}>
            {item.title ?? item.url}
          </span>
          <span className={`badge badge-${item.status}`}>{STATUS_LABELS[item.status]}</span>
        </div>
        <div className="progress">
          <span className="progress-bar" style={{ width: `${percent}%` }} />
        </div>
        <p className="queue-message" title={item.error ?? item.message}>
          {item.message}
        </p>
      </div>
      <div className="queue-row-actions">
        {active ? (
          <button className="button ghost small" type="button" disabled={busy} onClick={() => onCancel(item.id)}>
            Cancel
          </button>
        ) : (
          <>
            {item.status === 'done' && fileCount > 0 ? (
              <button className="button small" type="button" disabled={busy} onClick={() => saveToDevice(item)}>
                {fileCount > 1 ? `Save ${fileCount} files` : 'Save to device'}
              </button>
            ) : null}
            {item.status !== 'done' ? (
              <button className="button ghost small" type="button" disabled={busy} onClick={() => onRetry(item.id)}>
                Retry
              </button>
            ) : null}
            <button className="button ghost small" type="button" disabled={busy} onClick={() => onRemove(item.id)}>
              Remove
            </button>
          </>
        )}
      </div>
    </li>
  );
}

export function QueueDrawer({
  snapshot,
  open,
  pending,
  onToggle,
  onPause,
  onResume,
  onClearFinished,
  onRetry,
  onCancel,
  onRemove,
  onAddLinks,
}: QueueDrawerProps) {
  const [links, setLinks] = useState('');

  const counts = snapshot?.counts;
  const items = snapshot?.items ?? [];
  const finished = (counts?.done ?? 0) + (counts?.failed ?? 0) + (counts?.canceled ?? 0);
  const total = items.length;
  const doneCount = counts?.done ?? 0;
  const summary =
    counts && counts.running > 0
      ? `${counts.running} downloading${counts.queued > 0 ? ` · ${counts.queued} waiting` : ''}`
      : counts && counts.queued > 0
        ? `${counts.queued} waiting`
        : total > 0
          ? `${doneCount} of ${total} finished`
          : 'Nothing queued';

  // The server checks that each link is a Deezer link.
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const values = links
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter((value) => value !== '');
    if (values.length === 0) return;
    setLinks('');
    onAddLinks(values.map((url) => ({ url })));
  };

  return (
    <aside className={`queue ${open ? 'is-open' : ''}`} aria-label="Download queue">
      <button className="queue-bar" type="button" onClick={onToggle} aria-expanded={open}>
        <span className="queue-bar-title">Downloads</span>
        <span className="queue-bar-summary">{summary}</span>
        <span className="queue-bar-progress" aria-hidden="true">
          <span style={{ width: total === 0 ? '0%' : `${Math.round((finished / total) * 100)}%` }} />
        </span>
        <span className="queue-bar-hint">{open ? 'Hide list' : 'Show list'}</span>
      </button>

      {open ? (
        <div className="queue-panel">
          <div className="queue-toolbar">
            <div className="queue-toolbar-group">
              {snapshot?.paused ? (
                <button className="button small" type="button" onClick={onResume}>
                  Resume
                </button>
              ) : (
                <button
                  className="button small"
                  type="button"
                  onClick={onPause}
                  disabled={!counts || (counts.queued === 0 && counts.running === 0)}
                >
                  Pause
                </button>
              )}
              <button className="button ghost small" type="button" onClick={onClearFinished} disabled={finished === 0}>
                Clear finished
              </button>
            </div>
            <span className="muted small">
              {snapshot?.concurrency ?? '—'} parallel · {doneCount} done
            </span>
          </div>

          <form className="queue-add" onSubmit={submit}>
            <input
              className="input"
              type="text"
              value={links}
              placeholder="Paste Deezer links and press Add"
              aria-label="Add Deezer links to the queue"
              onChange={(event) => setLinks(event.target.value)}
            />
            <button className="button small" type="submit">
              Add
            </button>
          </form>

          {items.length === 0 ? (
            <p className="muted empty-line">No downloads yet. Use a download button anywhere in the app.</p>
          ) : (
            <ol className="queue-list">
              {items.map((item) => (
                <QueueRow
                  key={item.id}
                  item={item}
                  pending={pending}
                  onRetry={onRetry}
                  onCancel={onCancel}
                  onRemove={onRemove}
                />
              ))}
            </ol>
          )}
        </div>
      ) : null}
    </aside>
  );
}

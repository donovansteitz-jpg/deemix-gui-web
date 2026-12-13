import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CliAdapter } from '../adapters/types.js';
import type { AppSettings } from '../config/store.js';
import type {
  NewQueueItem,
  QueueCounts,
  QueueItem,
  QueueSnapshot,
  QueueStatus,
} from './types.js';

const HISTORY_LIMIT = 100;
const MAX_ITEMS = 500;
const SAVE_DELAY_MS = 400;
const FINISHED: QueueStatus[] = ['done', 'failed', 'canceled'];
const STATUSES: QueueStatus[] = ['queued', 'running', 'done', 'failed', 'canceled'];

export class QueueError extends Error {
  constructor(
    message: string,
    readonly statusCode = 409,
  ) {
    super(message);
    this.name = 'QueueError';
  }
}

export interface QueueManagerOptions {
  adapter: CliAdapter;
  getSettings: () => AppSettings;
  /** Called with the absolute paths of every file a download saved. */
  onSaved?: (files: string[]) => void;
  /** File that keeps the queue across restarts. Omit to keep it in memory only. */
  persistPath?: string;
}

export class QueueManager {
  private readonly items: QueueItem[] = [];
  private readonly controllers = new Map<string, AbortController>();
  /** Absolute paths of saved files, kept off the snapshot sent to the browser. */
  private readonly files = new Map<string, string[]>();
  private paused = false;
  private pumping = false;
  private readonly adapter: CliAdapter;
  private readonly getSettings: () => AppSettings;
  private readonly onSaved: ((files: string[]) => void) | undefined;
  private readonly persistPath: string | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saveChain: Promise<void> = Promise.resolve();
  private shuttingDown = false;

  constructor(options: QueueManagerOptions) {
    this.adapter = options.adapter;
    this.getSettings = options.getSettings;
    this.onSaved = options.onSaved;
    this.persistPath = options.persistPath;
  }

  /**
   * Read the saved queue. A download that was running when the server stopped goes
   * back to "queued", because its files are not known and its progress is lost.
   */
  async restore(): Promise<void> {
    if (this.persistPath === undefined) return;

    let text: string;
    try {
      text = await fs.readFile(this.persistPath, 'utf8');
    } catch {
      return;
    }

    try {
      const parsed: unknown = JSON.parse(text);
      const payload =
        parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      this.paused = payload.paused === true;

      const rawItems = Array.isArray(payload.items) ? payload.items : [];
      for (const entry of rawItems) {
        if (entry === null || typeof entry !== 'object') continue;
        const raw = entry as Partial<QueueItem>;
        if (typeof raw.id !== 'string' || typeof raw.url !== 'string') continue;
        if (typeof raw.status !== 'string' || !STATUSES.includes(raw.status as QueueStatus)) continue;

        const status = raw.status as QueueStatus;
        const item: QueueItem = {
          id: raw.id,
          url: raw.url,
          status: status === 'running' ? 'queued' : status,
          progress: typeof raw.progress === 'number' ? raw.progress : 0,
          message: typeof raw.message === 'string' ? raw.message : '',
          createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
        };
        if (typeof raw.title === 'string') item.title = raw.title;
        if (typeof raw.cover === 'string') item.cover = raw.cover;
        if (status === 'running') {
          item.progress = 0;
          item.message = 'Restored after a restart.';
        } else if (typeof raw.startedAt === 'string') {
          item.startedAt = raw.startedAt;
        }
        if (typeof raw.finishedAt === 'string') item.finishedAt = raw.finishedAt;
        if (typeof raw.error === 'string') item.error = raw.error;
        this.items.push(item);
      }

      this.trimHistory();
    } catch {
      // A broken file starts a fresh queue.
      this.items.length = 0;
    }

    this.pump();
  }

  enqueue(entries: NewQueueItem[]): QueueItem[] {
    if (this.items.length + entries.length > MAX_ITEMS) {
      throw new QueueError(`Queue is full. The limit is ${MAX_ITEMS} items.`);
    }

    const created = entries.map((entry) => {
      const item: QueueItem = {
        id: randomUUID(),
        url: entry.url,
        status: 'queued',
        progress: 0,
        message: 'Waiting in queue.',
        createdAt: new Date().toISOString(),
      };
      if (entry.title) item.title = entry.title;
      if (entry.cover) item.cover = entry.cover;
      this.items.push(item);
      return item;
    });

    this.scheduleSave();
    this.pump();
    return created;
  }

  /** Absolute paths of the saved files, or undefined when the item saved none. */
  filesFor(id: string): string[] | undefined {
    return this.files.get(id);
  }

  itemFor(id: string): QueueItem | undefined {
    return this.items.find((item) => item.id === id);
  }

  snapshot(): QueueSnapshot {
    const counts: QueueCounts = { queued: 0, running: 0, done: 0, failed: 0, canceled: 0 };
    for (const item of this.items) counts[item.status] += 1;

    return {
      paused: this.paused,
      concurrency: this.limit(),
      counts,
      items: this.items.map((item) => ({ ...item })),
    };
  }

  pause(): QueueSnapshot {
    this.paused = true;
    this.scheduleSave();
    return this.snapshot();
  }

  resume(): QueueSnapshot {
    this.paused = false;
    this.scheduleSave();
    this.pump();
    return this.snapshot();
  }

  retry(id: string): QueueItem {
    const item = this.find(id);
    if (!FINISHED.includes(item.status)) {
      throw new QueueError('Only finished items can be retried.');
    }

    item.status = 'queued';
    item.progress = 0;
    item.message = 'Waiting in queue.';
    delete item.error;
    delete item.fileName;
    delete item.fileCount;
    delete item.startedAt;
    delete item.finishedAt;
    this.files.delete(id);
    this.pump();
    this.scheduleSave();
    return { ...item };
  }

  cancel(id: string): QueueItem {
    const item = this.find(id);
    if (FINISHED.includes(item.status)) return { ...item };

    if (item.status === 'running') {
      this.controllers.get(id)?.abort();
    }
    item.status = 'canceled';
    item.message = 'Canceled.';
    item.finishedAt = new Date().toISOString();
    this.pump();
    this.scheduleSave();
    return { ...item };
  }

  remove(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) throw new QueueError('Queue item not found.', 404);

    const item = this.items[index];
    if (item && item.status === 'running') this.controllers.get(id)?.abort();
    this.files.delete(id);
    this.items.splice(index, 1);
    this.pump();
    this.scheduleSave();
  }

  clearFinished(): number {
    let removed = 0;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i];
      if (item && FINISHED.includes(item.status)) {
        this.files.delete(item.id);
        this.items.splice(i, 1);
        removed += 1;
      }
    }
    this.scheduleSave();
    return removed;
  }

  /**
   * Stop the downloads, then write the queue one last time. An item that was running
   * goes back to "queued", so the next start downloads it again.
   */
  async shutdown(): Promise<void> {
    if (this.shuttingDown) {
      await this.flush();
      return;
    }
    this.shuttingDown = true;

    for (const item of this.items) {
      if (item.status !== 'running') continue;
      item.status = 'queued';
      item.progress = 0;
      item.message = 'Restored after a restart.';
      delete item.startedAt;
    }

    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    await this.flush();
  }

  /** Write the queue now. Tests and shutdown use this. */
  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.save();
    await this.saveChain.catch(() => undefined);
  }

  private find(id: string): QueueItem {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!item) throw new QueueError('Queue item not found.', 404);
    return item;
  }

  private limit(): number {
    const value = this.getSettings().maxConcurrency;
    if (!Number.isInteger(value)) return 1;
    return Math.min(10, Math.max(1, value));
  }

  private pump(): void {
    if (this.pumping || this.shuttingDown) return;
    this.pumping = true;
    try {
      let running = this.items.filter((item) => item.status === 'running').length;
      while (!this.paused && running < this.limit()) {
        const next = this.items.find((item) => item.status === 'queued');
        if (!next) break;
        this.run(next);
        running += 1;
      }
    } finally {
      this.pumping = false;
    }
  }

  private run(item: QueueItem): void {
    const controller = new AbortController();
    this.controllers.set(item.id, controller);

    item.status = 'running';
    item.progress = 0;
    item.message = 'Starting…';
    item.startedAt = new Date().toISOString();

    void this.adapter
      .download(
        { url: item.url, bitrate: this.getSettings().bitrate },
        {
          onProgress: (percent, message) => {
            if (percent >= 0) item.progress = Math.min(100, Math.max(0, Math.round(percent)));
            item.message = message.slice(0, 300);
          },
        },
        controller.signal,
      )
      .then((result) => {
        if (this.shuttingDown || item.status === 'canceled') return;
        item.status = result.ok ? 'done' : 'failed';
        if (result.ok) item.progress = 100;
        if (result.ok && result.files !== undefined && result.files.length > 0) {
          this.files.set(item.id, result.files);
          item.fileCount = result.files.length;
          const [first] = result.files;
          if (result.files.length === 1 && first !== undefined) item.fileName = path.basename(first);
          try {
            this.onSaved?.(result.files);
          } catch (error) {
            console.error('[queue] Cannot add the saved files to the library:', error);
          }
        }
        item.message = result.message.slice(0, 300);
        if (!result.ok) item.error = result.message.slice(0, 300);
      })
      .catch((error: unknown) => {
        if (this.shuttingDown || item.status === 'canceled') return;
        const message = error instanceof Error ? error.message : String(error);
        item.status = 'failed';
        item.message = message.slice(0, 300);
        item.error = message.slice(0, 300);
      })
      .finally(() => {
        if (!item.finishedAt) item.finishedAt = new Date().toISOString();
        this.controllers.delete(item.id);
        this.trimHistory();
        this.pump();
        this.scheduleSave();
      });
  }

  private scheduleSave(): void {
    if (this.persistPath === undefined || this.saveTimer !== null) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  private save(): Promise<void> {
    const file = this.persistPath;
    if (file === undefined) return Promise.resolve();

    // File names and paths stay out of the file: they can point outside the download folder.
    const items = this.items.map((item) => {
      const { fileName: _name, fileCount: _count, ...rest } = item;
      return rest;
    });
    const payload = `${JSON.stringify({ paused: this.paused, items }, null, 2)}\n`;
    // A unique name keeps two saves apart, and a removed folder is not an error.
    const tmpPath = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;

    this.saveChain = this.saveChain
      .catch(() => undefined)
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
        await fs.chmod(tmpPath, 0o600).catch(() => undefined);
        await fs.rename(tmpPath, file);
      })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return;
        console.warn('[queue] Cannot save the queue:', error.message);
      });
    return this.saveChain;
  }

  private trimHistory(): void {
    const finished = this.items.filter((item) => FINISHED.includes(item.status));
    const excess = finished.length - HISTORY_LIMIT;
    for (let i = 0; i < excess; i += 1) {
      const oldest = finished[i];
      if (!oldest) break;
      const index = this.items.indexOf(oldest);
      if (index !== -1) this.items.splice(index, 1);
    }
  }
}

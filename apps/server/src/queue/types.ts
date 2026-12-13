export type QueueStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled';

export interface QueueItem {
  id: string;
  url: string;
  title?: string;
  cover?: string;
  status: QueueStatus;
  /** 0-100. */
  progress: number;
  message: string;
  error?: string;
  /** Name of the saved file, when the download wrote exactly one. */
  fileName?: string;
  /** Absolute paths of the saved files. Only the queue file holds them, not the browser. */
  files?: string[];
  /** Number of saved files. Several files are sent to the browser as one ZIP. */
  fileCount?: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** True when a failed playlist was already turned into single tracks. */
  split?: boolean;
}

export interface NewQueueItem {
  url: string;
  title?: string;
  cover?: string;
}

export type QueueCounts = Record<QueueStatus, number>;

export interface QueueSnapshot {
  paused: boolean;
  concurrency: number;
  counts: QueueCounts;
  items: QueueItem[];
}

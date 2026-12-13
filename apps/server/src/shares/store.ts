import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** One Deezer link in a shared playlist. No audio data is stored. */
export interface SharedTrack {
  url: string;
  title: string;
  artist: string;
  cover: string | null;
}

export interface SharedPlaylist {
  id: string;
  title: string;
  creator: string | null;
  cover: string | null;
  trackCount: number;
  tracks: SharedTrack[];
  createdAt: string;
  /** ISO time when the link stops working, or null when it never expires. */
  expiresAt: string | null;
}

export interface NewShare {
  title: string;
  creator?: string;
  cover?: string;
  /** ISO time when the link stops working. Omit for a link that never expires. */
  expiresAt?: string | null;
  tracks: SharedTrack[];
}

const SHARE_LIMIT = 300;

/** Share links live in one small JSON file next to the settings. */
export class ShareStore {
  private readonly items = new Map<string, SharedPlaylist>();
  private writeChain: Promise<void> = Promise.resolve();
  private readonly filePath: string;

  private constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'shares.json');
  }

  static async open(dataDir: string): Promise<ShareStore> {
    const store = new ShareStore(dataDir);
    await fs.mkdir(path.dirname(store.filePath), { recursive: true });
    await store.load();
    return store;
  }

  get(id: string): SharedPlaylist | undefined {
    return this.items.get(id);
  }

  /** Every share, newest first. The caller hides the track list. */
  list(): SharedPlaylist[] {
    return Array.from(this.items.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Remove one share. Returns false when the id is unknown. */
  async remove(id: string): Promise<boolean> {
    if (!this.items.delete(id)) return false;
    await this.persist();
    return true;
  }

  /** True when the share had an expiry time and that time has passed. */
  static expired(share: SharedPlaylist, now = Date.now()): boolean {
    if (share.expiresAt === null) return false;
    const time = Date.parse(share.expiresAt);
    return Number.isFinite(time) && time <= now;
  }

  async create(input: NewShare): Promise<SharedPlaylist> {
    const share: SharedPlaylist = {
      id: randomBytes(9).toString('base64url'),
      title: input.title,
      creator: input.creator ?? null,
      cover: input.cover ?? null,
      trackCount: input.tracks.length,
      tracks: input.tracks.map((track) => ({ ...track })),
      createdAt: new Date().toISOString(),
      expiresAt: input.expiresAt ?? null,
    };

    this.items.set(share.id, share);
    const all = Array.from(this.items.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    for (const old of all.slice(SHARE_LIMIT)) this.items.delete(old.id);
    await this.persist();
    return share;
  }

  private async load(): Promise<void> {
    let text: string;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch {
      return;
    }

    try {
      const parsed: unknown = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed !== null && typeof parsed === 'object' && Array.isArray((parsed as { shares?: unknown }).shares)
          ? ((parsed as { shares: unknown[] }).shares)
          : [];

      for (const entry of list) {
        if (entry === null || typeof entry !== 'object') continue;
        const share = entry as Partial<SharedPlaylist>;
        if (typeof share.id !== 'string' || typeof share.title !== 'string') continue;
        if (!Array.isArray(share.tracks)) continue;
        const tracks: SharedTrack[] = [];
        for (const item of share.tracks) {
          if (item === null || typeof item !== 'object') continue;
          const track = item as Partial<SharedTrack>;
          if (typeof track.url !== 'string' || typeof track.title !== 'string') continue;
          tracks.push({
            url: track.url,
            title: track.title,
            artist: typeof track.artist === 'string' ? track.artist : '',
            cover: typeof track.cover === 'string' ? track.cover : null,
          });
        }
        if (tracks.length === 0) continue;
        this.items.set(share.id, {
          id: share.id,
          title: share.title,
          creator: typeof share.creator === 'string' ? share.creator : null,
          cover: typeof share.cover === 'string' ? share.cover : null,
          trackCount: tracks.length,
          tracks,
          createdAt: typeof share.createdAt === 'string' ? share.createdAt : new Date().toISOString(),
          expiresAt: typeof share.expiresAt === 'string' ? share.expiresAt : null,
        });
      }
    } catch {
      // A broken file starts empty; new shares overwrite it.
    }
  }

  private persist(): Promise<void> {
    const payload = `${JSON.stringify({ shares: Array.from(this.items.values()) }, null, 2)}\n`;
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmpPath, this.filePath);
      });
    return this.writeChain;
  }
}

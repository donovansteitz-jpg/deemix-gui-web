import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  AUDIO_EXTENSIONS,
  readAudioFile,
  tagsFromPath,
  type CoverPicture,
} from './metadata.js';

/** One saved file, as the web app sees it. */
export interface LibraryTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  trackNumber: number | null;
  year: string | null;
  /** ISO time of the file, used as the time it was added. */
  addedAt: string;
  size: number;
  /** Cover URL, or null when the file has no art. */
  cover: string | null;
  /** Stream URL for the player. */
  src: string;
}

export interface LibrarySnapshot {
  tracks: LibraryTrack[];
  scannedAt: string | null;
  totalBytes: number;
}

interface Entry {
  file: string;
  mtimeMs: number;
  size: number;
  track: LibraryTrack;
  hasPicture: boolean;
}

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const COVER_NAMES = ['cover', 'folder', 'front', 'album'];
const DEPTH_LIMIT = 6;
const PICTURE_CACHE_LIMIT = 64;
const FOLDER_PICTURE_LIMIT = 64;

function trackId(file: string): string {
  return createHash('sha1').update(file).digest('hex').slice(0, 16);
}

function isAudioFile(name: string): boolean {
  return AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase());
}

export class Library {
  private readonly entries = new Map<string, Entry>();
  private readonly pictureCache = new Map<string, CoverPicture | null>();
  private readonly pictureLoads = new Map<string, Promise<CoverPicture | null>>();
  private readonly folderPictures = new Map<string, CoverPicture | null>();
  private scanPromise: Promise<number> | null = null;
  private scannedAt: string | null = null;

  constructor(private readonly getRoot: () => string) {}

  /** Read the download folder again. Several callers share one scan. */
  scan(): Promise<number> {
    if (this.scanPromise) return this.scanPromise;
    const task = this.runScan().finally(() => {
      this.scanPromise = null;
    });
    this.scanPromise = task;
    return task;
  }

  /** Add or refresh the files of one finished download. */
  async addFiles(files: string[]): Promise<void> {
    let added = 0;
    for (const file of files) {
      if (!isAudioFile(file)) continue;
      const entry = await this.load(file, true);
      if (entry) added += 1;
    }
    if (added > 0) this.scannedAt = new Date().toISOString();
  }

  snapshot(): LibrarySnapshot {
    const tracks = Array.from(this.entries.values())
      .map((entry) => ({ ...entry.track }))
      .sort(compareTracks);
    return {
      tracks,
      scannedAt: this.scannedAt,
      totalBytes: tracks.reduce((sum, track) => sum + track.size, 0),
    };
  }

  /** Absolute path for a track id, only when it is still inside the download folder. */
  fileFor(id: string): string | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    const root = path.resolve(this.getRoot());
    const relative = path.relative(root, entry.file);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
    return entry.file;
  }

  async coverFor(id: string): Promise<CoverPicture | null> {
    const entry = this.entries.get(id);
    if (!entry) return null;

    const fromFolder = await this.folderPicture(path.dirname(entry.file));
    if (fromFolder) return fromFolder;
    if (!entry.hasPicture) return null;

    const cached = this.pictureCache.get(id);
    if (cached !== undefined) return cached;

    const running = this.pictureLoads.get(id);
    if (running) return running;

    const load = readAudioFile(entry.file, true)
      .then((parsed) => parsed.picture)
      .catch(() => null)
      .then((picture) => {
        this.pictureCache.set(id, picture);
        if (this.pictureCache.size > PICTURE_CACHE_LIMIT) {
          const oldest = this.pictureCache.keys().next().value;
          if (oldest !== undefined) this.pictureCache.delete(oldest);
        }
        return picture;
      })
      .finally(() => {
        this.pictureLoads.delete(id);
      });

    this.pictureLoads.set(id, load);
    return load;
  }

  private async runScan(): Promise<number> {
    const root = path.resolve(this.getRoot());
    this.folderPictures.clear();
    this.pictureCache.clear();

    const found: string[] = [];
    await this.walk(root, 0, found);

    const seen = new Set<string>();
    for (const file of found) {
      const entry = await this.load(file, true);
      if (entry) seen.add(entry.track.id);
    }

    for (const id of this.entries.keys()) {
      if (!seen.has(id)) this.entries.delete(id);
    }

    this.scannedAt = new Date().toISOString();
    return this.entries.size;
  }

  private async walk(dir: string, depth: number, found: string[]): Promise<void> {
    if (depth > DEPTH_LIMIT) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await this.walk(full, depth + 1, found);
      } else if (entry.isFile() && isAudioFile(entry.name)) {
        found.push(full);
      }
    }
  }

  private async load(file: string, withPicture: boolean): Promise<Entry | null> {
    let stats;
    try {
      stats = await fs.stat(file);
    } catch {
      return null;
    }
    if (!stats.isFile()) return null;

    const id = trackId(file);
    const current = this.entries.get(id);
    if (current && current.mtimeMs === stats.mtimeMs && current.size === stats.size) {
      return current;
    }

    const [parsed, folderPicture] = await Promise.all([
      readAudioFile(file, withPicture),
      this.folderPicture(path.dirname(file)),
    ]);

    const fallback = tagsFromPath(file);
    const tags = parsed.tags;
    const title = (tags.title ?? fallback.title ?? path.basename(file)).trim();
    const artist = (tags.artist ?? fallback.artist ?? 'Unknown artist').trim();
    const album = (tags.album ?? fallback.album ?? '').trim();

    const track: LibraryTrack = {
      id,
      title: title === '' ? path.basename(file) : title,
      artist,
      album,
      duration: tags.duration,
      trackNumber: tags.trackNumber ?? fallback.trackNumber ?? null,
      year: tags.year ?? null,
      addedAt: stats.mtime.toISOString(),
      size: stats.size,
      cover: parsed.picture !== null || folderPicture !== null ? `/api/library/${id}/cover` : null,
      src: `/api/library/${id}/stream`,
    };

    const entry: Entry = {
      file,
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      track,
      hasPicture: parsed.picture !== null,
    };
    this.entries.set(id, entry);
    return entry;
  }

  private async folderPicture(dir: string): Promise<CoverPicture | null> {
    const cached = this.folderPictures.get(dir);
    if (cached !== undefined) return cached;

    let picture: CoverPicture | null = null;
    try {
      const files = await fs.readdir(dir);
      const image = files.find((name) => {
        const extension = path.extname(name).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(extension)) return false;
        return COVER_NAMES.includes(path.basename(name, extension).toLowerCase());
      });
      if (image) {
        const data = await fs.readFile(path.join(dir, image));
        const mime = path.extname(image).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
        picture = { mime, data };
      }
    } catch {
      picture = null;
    }

    this.folderPictures.set(dir, picture);
    if (this.folderPictures.size > FOLDER_PICTURE_LIMIT) {
      const oldest = this.folderPictures.keys().next().value;
      if (oldest !== undefined) this.folderPictures.delete(oldest);
    }
    return picture;
  }
}

function text(value: string): string {
  return value.toLocaleLowerCase();
}

function compareTracks(a: LibraryTrack, b: LibraryTrack): number {
  return (
    text(a.artist).localeCompare(text(b.artist)) ||
    text(a.album).localeCompare(text(b.album)) ||
    (a.trackNumber ?? 0) - (b.trackNumber ?? 0) ||
    text(a.title).localeCompare(text(b.title))
  );
}

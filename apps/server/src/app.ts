import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  ACCESS_COOKIE,
  ACCESS_COOKIE_OPTIONS,
  accessToken,
  isLoopback,
  isUnlocked,
  verifyPassword,
} from './access.js';
import { BrowserArlError, findBrowserArl } from './config/browserArl.js';
import { parseSettingsPatch, type ConfigStore } from './config/store.js';
import { DeezerApi, DeezerError } from './deezer/client.js';
import { deezerLinkTarget } from './deezer/links.js';
import type { SearchType } from './deezer/types.js';
import type { Library } from './library/library.js';
import { isInsideFolder, QueueError, type QueueManager } from './queue/queueManager.js';
import { ArchiveError, sendZip } from './queue/zip.js';
import type { NewQueueItem } from './queue/types.js';
import { ShareStore, type NewShare, type SharedTrack } from './shares/store.js';

export interface AppOptions {
  store: ConfigStore;
  queue: QueueManager;
  deezer: DeezerApi;
  library: Library;
  shares: ShareStore;
  webDistPath: string;
}

type AsyncHandler = (req: Request, res: Response) => Promise<void>;

const asyncHandler =
  (handler: AsyncHandler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };

const ALLOWED_HOSTS = ['deezer.com', 'deezer.page.link', 'deezer.link'];
const SEARCH_TYPES: SearchType[] = ['all', 'track', 'album', 'artist', 'playlist'];
const COVER_HOSTS = ['dzcdn.net', 'deezer.com'];
/** Playlists are shared as links, so the limit only guards the JSON body. */
const SHARE_TRACK_LIMIT = 500;

/** Names for links that arrived without a title, so the queue shows a song, not a URL. */
async function fillMissingTitles(deezer: DeezerApi, items: NewQueueItem[]): Promise<void> {
  const missing = items.filter((item) => item.title === undefined).slice(0, 20);
  if (missing.length === 0) return;

  const work = missing.map(async (item) => {
    const target = deezerLinkTarget(item.url);
    if (target === null) return;
    try {
      if (target.kind === 'track') {
        const track = await deezer.track(target.id);
        item.title = `${track.title}${track.artist === '' ? '' : ` — ${track.artist}`}`.slice(0, 200);
        if (item.cover === undefined && track.cover) item.cover = track.cover;
      } else if (target.kind === 'album') {
        const album = await deezer.album(target.id);
        item.title = `${album.artist === '' ? '' : `${album.artist} — `}${album.title}`.slice(0, 200);
        if (item.cover === undefined && album.cover) item.cover = album.cover;
      } else if (target.kind === 'playlist') {
        const playlist = await deezer.playlist(target.id);
        item.title = playlist.title.slice(0, 200);
        if (item.cover === undefined && playlist.cover) item.cover = playlist.cover;
      } else {
        const artist = await deezer.artist(target.id);
        item.title = artist.name.slice(0, 200);
        if (item.cover === undefined && artist.picture) item.cover = artist.picture;
      }
    } catch {
      // Deezer did not answer. Keep the URL as the title.
    }
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 4_000);
    timer.unref?.();
  });
  await Promise.race([Promise.all(work).then(() => undefined), timeout]);
  if (timer !== undefined) clearTimeout(timer);
}

/**
 * Routes that can change the Deezer account, run another program, or start downloads.
 * While the app has no password, another device must not call them.
 */
function isStrongApi(req: Request, path: string): boolean {
  if (req.method === 'POST') {
    return (
      path === '/api/auth/login' ||
      path === '/api/auth/login-from-browser' ||
      path === '/api/auth/logout' ||
      path === '/api/queue'
    );
  }
  return req.method === 'PUT' && path === '/api/settings';
}

/** The API paths that work without the access password. */
function isPublicApi(req: Request, path: string): boolean {
  if (req.method === 'GET' && path === '/api/access') return true;
  if (req.method === 'POST' && path === '/api/access/login') return true;
  // A share link is readable by anyone who has it, even on a locked server.
  return req.method === 'GET' && /^\/api\/shares\/[A-Za-z0-9_-]+$/.test(path);
}

function isDeezerUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function readMeta(value: unknown, maxLength = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text.slice(0, maxLength);
}

function readCover(value: unknown): string | undefined {
  const text = readMeta(value, 600);
  if (!text) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const host = url.hostname.toLowerCase();
    if (!COVER_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) {
      return undefined;
    }
    return text;
  } catch {
    return undefined;
  }
}

function readItems(body: unknown): { items: NewQueueItem[]; errors: string[] } {
  const errors: string[] = [];
  const payload =
    body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const entries = Array.isArray(payload.items) ? payload.items : [];

  if (entries.length === 0) {
    return { items: [], errors: ['Provide "items" with at least one Deezer link.'] };
  }
  if (entries.length > 100) {
    return { items: [], errors: ['Add no more than 100 links at a time.'] };
  }

  const items: NewQueueItem[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    const record =
      entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    const rawUrl = record?.url;
    if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
      errors.push('Each item needs a Deezer URL.');
      continue;
    }
    const url = rawUrl.trim();
    if (!isDeezerUrl(url)) {
      errors.push(`Not a Deezer link: ${url}`);
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const item: NewQueueItem = { url };
    const title = readMeta(record?.title);
    const cover = readCover(record?.cover);
    if (title) item.title = title;
    if (cover) item.cover = cover;
    items.push(item);
  }

  return { items, errors };
}

function readId(raw: string): number {
  if (!/^\d{1,20}$/.test(raw)) throw new DeezerError('Invalid Deezer id.', 400);
  return Number(raw);
}

export function createApp(options: AppOptions): express.Express {
  const { store, queue, deezer, library, shares, webDistPath } = options;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  /* ------------------------------ access gate ---------------------------- */

  app.use('/api', (req, res, next) => {
    const path = req.originalUrl.split('?')[0] ?? '';
    if (isPublicApi(req, path)) return next();
    if (isUnlocked(req, store.get())) return next();
    res.status(401).json({
      code: 'locked',
      error:
        'This app is locked for other devices. Enter the access password, or open it on the computer that runs the server.',
    });
  });

  /**
   * With no password, another device may browse the library and play music. These strong routes
   * stay on this computer, so a guest cannot take over the account, run another program, or
   * start downloads. A password opens them to every device that types it.
   */
  app.use('/api', (req, res, next) => {
    if (store.get().accessPasswordHash !== '') return next();
    const path = req.originalUrl.split('?')[0] ?? '';
    if (!isStrongApi(req, path)) return next();
    if (isLoopback(req)) return next();
    res.status(403).json({
      code: 'local-only',
      error:
        'This action works only on the computer that runs the server while the app has no access password. Set the password to use it from another device.',
    });
  });

  /** Does the browser need a password? Loopback clients never do. */
  app.get('/api/access', (req, res) => {
    const settings = store.get();
    const passwordRequired = settings.accessPasswordHash !== '';
    res.json({
      passwordRequired,
      unlocked: isUnlocked(req, settings),
      // Lets Settings warn the owner when the app is open on the network.
      openToNetwork: !passwordRequired && !isLoopback(req),
    });
  });

  app.post(
    '/api/access/login',
    asyncHandler(async (req, res) => {
      const settings = store.get();
      if (settings.accessPasswordHash === '') {
        res.status(400).json({ error: 'This app has no access password.' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const password = typeof body.password === 'string' ? body.password : '';
      if (!verifyPassword(password, settings.accessPasswordHash)) {
        res.status(401).json({ error: 'Wrong password.' });
        return;
      }

      res.cookie(ACCESS_COOKIE, accessToken(settings.sessionSecret), ACCESS_COOKIE_OPTIONS);
      res.json({ passwordRequired: true, unlocked: true });
    }),
  );

  /** Set or remove the password that other devices must type. Empty removes it. */
  app.put(
    '/api/access/password',
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.password !== 'string') {
        res.status(400).json({ error: 'Provide the password as a string.' });
        return;
      }

      const password = body.password.trim();
      // Spaces alone would silently turn the password off. Ask for a clear answer instead.
      if (password === '' && body.password !== '') {
        res.status(400).json({
          error: 'Use a password of 8 to 200 characters, or an empty string to remove it.',
        });
        return;
      }
      if (password !== '' && (password.length < 8 || password.length > 200)) {
        res.status(400).json({ error: 'Use a password of 8 to 200 characters.' });
        return;
      }

      await store.setAccessPassword(password);
      const settings = store.get();
      if (password === '') {
        res.clearCookie(ACCESS_COOKIE, { path: '/' });
      } else {
        res.cookie(ACCESS_COOKIE, accessToken(settings.sessionSecret), ACCESS_COOKIE_OPTIONS);
      }
      res.json({ passwordRequired: password !== '', unlocked: true });
    }),
  );

  /* ------------------------------- auth ---------------------------------- */

  const session = async (): Promise<{
    loggedIn: boolean;
    user: { id: number; name: string; picture: string | null; country: string | null } | null;
    reason?: string;
  }> => {
    const arl = store.get().arl;
    if (arl === '') return { loggedIn: false, user: null };
    try {
      return { loggedIn: true, user: await deezer.getAccount(arl) };
    } catch (error) {
      const reason =
        error instanceof DeezerError ? error.message : 'Cannot check the Deezer session.';
      return { loggedIn: false, user: null, reason };
    }
  };

  app.get(
    '/api/auth/session',
    asyncHandler(async (_req, res) => {
      res.json(await session());
    }),
  );

  /** Check the ARL with Deezer, then keep it on the server. */
  const completeLogin = async (arl: string, res: Response): Promise<void> => {
    let user;
    try {
      user = await deezer.getAccount(arl, true);
    } catch (error) {
      if (error instanceof DeezerError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      throw error;
    }

    await store.setArl(arl);
    res.json({ loggedIn: true, user });
  };

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawArl = body.arl;
      if (typeof rawArl !== 'string') {
        res.status(400).json({ error: 'Provide the ARL as a string.' });
        return;
      }
      const arl = rawArl.trim();
      if (arl.length < 20 || arl.length > 400 || /\s/.test(arl)) {
        res.status(400).json({ error: 'This does not look like a Deezer ARL token.' });
        return;
      }

      await completeLogin(arl, res);
    }),
  );

  app.post(
    '/api/auth/login-from-browser',
    asyncHandler(async (_req, res) => {
      let arl: string;
      try {
        arl = await findBrowserArl();
      } catch (error) {
        if (error instanceof BrowserArlError) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        throw error;
      }

      await completeLogin(arl, res);
    }),
  );

  app.post(
    '/api/auth/logout',
    asyncHandler(async (_req, res) => {
      const current = store.get().arl;
      if (current !== '') deezer.clearAccount(current);
      await store.clearArl();

      // Remove the copy we wrote for the CLI, but only when it is ours.
      if (current !== '') {
        const arlPath = path.join(store.get().deemixConfigDir, '.arl');
        try {
          const stored = (await fs.readFile(arlPath, 'utf8')).trim();
          if (stored === current) await fs.unlink(arlPath);
        } catch {
          // No ARL file to clean up.
        }
      }

      res.json({ loggedIn: false, user: null });
    }),
  );

  /* ------------------------------ browsing ------------------------------- */

  app.get(
    '/api/browse/charts',
    asyncHandler(async (_req, res) => {
      res.json(await deezer.charts());
    }),
  );

  app.get(
    '/api/browse/search',
    asyncHandler(async (req, res) => {
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const typeRaw = typeof req.query.type === 'string' ? req.query.type : 'all';
      const type = SEARCH_TYPES.find((candidate) => candidate === typeRaw) ?? 'all';
      const index = Number.parseInt(typeof req.query.index === 'string' ? req.query.index : '0', 10);
      res.json(await deezer.search(query, type, Number.isFinite(index) ? index : 0));
    }),
  );

  app.get(
    '/api/browse/album/:id',
    asyncHandler(async (req, res) => {
      res.json(await deezer.album(readId(req.params.id)));
    }),
  );

  app.get(
    '/api/browse/artist/:id',
    asyncHandler(async (req, res) => {
      res.json(await deezer.artist(readId(req.params.id)));
    }),
  );

  app.get(
    '/api/browse/playlist/:id',
    asyncHandler(async (req, res) => {
      res.json(await deezer.playlist(readId(req.params.id)));
    }),
  );

  app.get(
    '/api/browse/playlists',
    asyncHandler(async (_req, res) => {
      const arl = store.get().arl;
      if (arl === '') {
        res.status(401).json({ error: 'Log in with your Deezer ARL to see your playlists.' });
        return;
      }
      const account = await deezer.getAccount(arl);
      res.json({ playlists: await deezer.userPlaylists(account.id) });
    }),
  );

  /* ------------------------------ settings ------------------------------- */

  app.get('/api/settings', (_req, res) => {
    res.json(store.getPublic());
  });

  app.put(
    '/api/settings',
    asyncHandler(async (req, res) => {
      const { patch, errors } = parseSettingsPatch(req.body as unknown);
      if (errors.length > 0) {
        res.status(400).json({ error: 'Invalid settings.', details: errors });
        return;
      }
      await store.update(patch);
      if (patch.downloadDir !== undefined) void library.scan();
      res.json(store.getPublic());
    }),
  );

  /* ------------------------------- library ------------------------------- */

  app.get('/api/library', (_req, res) => {
    res.json(library.snapshot());
  });

  app.post(
    '/api/library/rescan',
    asyncHandler(async (_req, res) => {
      await library.scan();
      res.json(library.snapshot());
    }),
  );

  /** Send one saved song to the player. Express supports range requests, so seeking works. */
  app.get('/api/library/:id/stream', (req, res) => {
    const file = library.fileFor(req.params.id);
    if (file === undefined) {
      res.status(404).json({ error: 'This track is not in your library.' });
      return;
    }

    res.sendFile(
      file,
      { acceptRanges: true, cacheControl: true, maxAge: '1h' },
      (error) => {
        if (!error) return;
        if (!res.headersSent) {
          res.status(404).json({ error: 'The file is gone from the download folder. Scan again.' });
        } else {
          res.destroy();
        }
      },
    );
  });

  app.get(
    '/api/library/:id/cover',
    asyncHandler(async (req, res) => {
      const cover = await library.coverFor(req.params.id);
      if (cover === null) {
        res.status(404).json({ error: 'This track has no cover.' });
        return;
      }
      res.setHeader('Content-Type', cover.mime);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.end(cover.data);
    }),
  );

  /* -------------------------------- shares ------------------------------- */

  /** Read the untrusted share body. Only Deezer links and display text are kept. */
  const readShare = (body: unknown): { value: NewShare | null; errors: string[] } => {
    const errors: string[] = [];
    const payload =
      body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const title = readMeta(payload.title);
    if (!title) errors.push('The share needs a title.');

    const rawTracks = Array.isArray(payload.tracks) ? payload.tracks : [];
    if (rawTracks.length === 0) errors.push('The share needs at least one track.');
    if (rawTracks.length > SHARE_TRACK_LIMIT) {
      errors.push(`Share no more than ${SHARE_TRACK_LIMIT} tracks at a time.`);
    }

    const tracks: SharedTrack[] = [];
    const seen = new Set<string>();
    for (const entry of rawTracks.slice(0, SHARE_TRACK_LIMIT)) {
      const record =
        entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
      const url = typeof record?.url === 'string' ? record.url.trim() : '';
      if (url === '' || !isDeezerUrl(url) || seen.has(url)) continue;
      seen.add(url);
      const item: SharedTrack = {
        url,
        title: readMeta(record?.title, 300) ?? url,
        artist: readMeta(record?.artist, 300) ?? '',
        cover: readCover(record?.cover) ?? null,
      };
      tracks.push(item);
    }

    if (tracks.length === 0) errors.push('The share needs at least one Deezer link.');
    // 0 or missing keeps the link forever; 1 to 365 sets a last day.
    const rawDays = payload.expiresInDays ?? 0;
    let expiresAt: string | null = null;
    if (typeof rawDays !== 'number' || !Number.isInteger(rawDays) || rawDays < 0 || rawDays > 365) {
      errors.push('expiresInDays must be a whole number from 0 to 365.');
    } else if (rawDays > 0) {
      expiresAt = new Date(Date.now() + rawDays * 86_400_000).toISOString();
    }

    if (errors.length > 0 || !title) return { value: null, errors };

    const value: NewShare = { title, tracks, expiresAt };
    const creator = readMeta(payload.creator);
    const cover = readCover(payload.cover);
    if (creator) value.creator = creator;
    if (cover) value.cover = cover;
    return { value, errors };
  };

  /** The owner can see every link and remove the ones that should stop working. */
  app.get('/api/shares', (_req, res) => {
    res.json({
      shares: shares.list().map(({ tracks: _tracks, ...rest }) => rest),
    });
  });

  /** Create a link that holds only Deezer track links. No audio leaves the server. */
  app.post(
    '/api/shares',
    asyncHandler(async (req, res) => {
      if (store.get().arl === '') {
        res.status(401).json({ error: 'Log in before you share a playlist.' });
        return;
      }
      const { value, errors } = readShare(req.body);
      if (value === null) {
        res.status(400).json({ error: 'Invalid share.', details: errors });
        return;
      }
      res.status(201).json({ share: await shares.create(value) });
    }),
  );

  /** Anyone with the link can read the list, even without a session. */
  app.get('/api/shares/:id', (req, res) => {
    const share = shares.get(req.params.id);
    if (!share) {
      res.status(404).json({ error: 'This share link is not valid.' });
      return;
    }
    if (ShareStore.expired(share)) {
      res.status(410).json({ error: 'This share link has expired. Ask for a new one.' });
      return;
    }
    res.json({ share });
  });

  app.delete('/api/shares/:id', (req, res, next) => {
    void shares.remove(req.params.id).then((removed) => {
      if (!removed) {
        res.status(404).json({ error: 'This share link is not valid.' });
        return;
      }
      res.status(204).end();
    }, next);
  });

  /* -------------------------------- queue -------------------------------- */

  app.get('/api/queue', (_req, res) => {
    res.json(queue.snapshot());
  });

  app.post('/api/queue', (req, res, next) => {
    if (store.get().arl === '') {
      res.status(401).json({ error: 'Log in with your Deezer ARL before adding downloads.' });
      return;
    }
    const { items, errors } = readItems(req.body as unknown);
    if (errors.length > 0) {
      res.status(400).json({ error: 'Invalid download request.', details: errors });
      return;
    }

    fillMissingTitles(deezer, items).then(
      () => res.status(201).json({ items: queue.enqueue(items) }),
      next,
    );
  });

  app.post('/api/queue/pause', (_req, res) => {
    res.json(queue.pause());
  });

  app.post('/api/queue/resume', (_req, res) => {
    res.json(queue.resume());
  });

  app.post('/api/queue/clear-finished', (_req, res) => {
    res.json({ removed: queue.clearFinished(), queue: queue.snapshot() });
  });

  app.post('/api/queue/:id/retry', (req, res) => {
    res.json(queue.retry(req.params.id));
  });

  app.post('/api/queue/:id/cancel', (req, res) => {
    res.json(queue.cancel(req.params.id));
  });

  app.delete('/api/queue/:id', (req, res) => {
    queue.remove(req.params.id);
    res.status(204).end();
  });

  /** Saved files that stay inside the download folder. */
  const savedFiles = (id: string): { files: string[]; root: string } | null => {
    const root = path.resolve(store.get().downloadDir);
    const files = (queue.filesFor(id) ?? []).filter((file) => isInsideFolder(root, file));
    return files.length === 0 ? null : { files, root };
  };

  /** Send one saved file to the browser so the user can store it on their device. */
  app.get(
    '/api/queue/:id/file',
    asyncHandler(async (req, res) => {
      const saved = savedFiles(req.params.id);
      const file = saved?.files.length === 1 ? saved.files[0] : undefined;
      if (file === undefined) {
        res.status(404).json({ error: 'This item has no single saved file.' });
        return;
      }

      res.download(file, path.basename(file), (error) => {
        if (!error) return;
        if (!res.headersSent) {
          res.status(404).json({ error: 'The file is gone. Check the download folder in settings.' });
        }
      });
    }),
  );

  /** Send several saved files as one ZIP, so the user saves them with one tap. */
  app.get(
    '/api/queue/:id/archive',
    asyncHandler(async (req, res) => {
      const saved = savedFiles(req.params.id);
      if (saved === null) {
        res.status(404).json({ error: 'This item has no saved files yet.' });
        return;
      }

      const title = queue.itemFor(req.params.id)?.title ?? path.basename(path.dirname(saved.files[0] ?? ''));
      const base = title.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim();
      await sendZip(res, saved.root, saved.files, `${base || 'deemix'}.zip`);
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Unknown API endpoint.' });
  });

  const indexFile = path.join(webDistPath, 'index.html');
  if (existsSync(indexFile)) {
    app.use(express.static(webDistPath, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.sendFile(indexFile);
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .status(503)
        .type('text/plain')
        .send('Web frontend not built. Run "pnpm build" or start the Vite dev server.');
    });
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof QueueError || error instanceof ArchiveError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    if (error instanceof DeezerError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    if (error instanceof SyntaxError && 'body' in error) {
      res.status(400).json({ error: 'Request body is not valid JSON.' });
      return;
    }
    const message = error instanceof Error ? error.message : 'Unexpected server error.';
    console.error('[api]', error);
    res.status(500).json({ error: message });
  });

  return app;
}

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeemixCliAdapter } from './adapters/cliAdapter.js';
import { createApp } from './app.js';
import { ConfigStore } from './config/store.js';
import { DeezerApi } from './deezer/client.js';
import { deezerLinkTarget } from './deezer/links.js';
import { Library } from './library/library.js';
import { QueueManager } from './queue/queueManager.js';
import type { NewQueueItem } from './queue/types.js';
import { ShareStore } from './shares/store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDistPath = process.env.WEB_DIST?.trim() || path.resolve(here, '../../web/dist');

const port = Number(process.env.PORT ?? 6595);
const host = process.env.HOST?.trim() || '0.0.0.0';

const store = await ConfigStore.open();
await store.ensureSessionSecret();
const settings = store.get();

try {
  mkdirSync(settings.downloadDir, { recursive: true });
} catch (error) {
  console.warn(`[config] Cannot create download directory ${settings.downloadDir}:`, error);
}

const adapter = new DeemixCliAdapter(() => store.get());
const deezer = new DeezerApi();
const library = new Library(() => store.get().downloadDir);
const queue = new QueueManager({
  adapter,
  getSettings: () => store.get(),
  persistPath: path.join(path.dirname(store.file), 'queue.json'),
  expandPlaylist: async (url) => {
    const target = deezerLinkTarget(url);
    if (target === null || target.kind !== 'playlist') return [];

    const playlist = await deezer.playlist(target.id);
    const seen = new Set<string>();
    const items: NewQueueItem[] = [];
    for (const track of playlist.tracks) {
      if (seen.has(track.url)) continue;
      seen.add(track.url);
      const item: NewQueueItem = {
        url: track.url,
        title: track.artist === '' ? track.title : `${track.title} — ${track.artist}`,
      };
      if (track.cover) item.cover = track.cover;
      items.push(item);
    }
    return items;
  },
  onSaved: (files) => {
    void library.addFiles(files).catch((error: unknown) => {
      console.error('[library] Cannot index new files:', error);
    });
  },
});
const shares = await ShareStore.open(path.dirname(store.file));
const app = createApp({ store, queue, deezer, library, shares, webDistPath });
await queue.restore();

const indexed = await library.scan().catch((error: unknown) => {
  console.warn('[library] Cannot read the download folder:', error);
  return 0;
});
console.log(`library: ${indexed} saved track(s)`);

const server = app.listen(port, host, () => {
  console.log(`deemix-gui-web listening on http://${host}:${port}`);
  console.log(`config file: ${store.file}`);
  console.log(`download directory: ${settings.downloadDir}`);
  console.log(
    settings.accessPasswordHash === ''
      ? 'access: open to other devices on the network. Set an access password in Settings to lock it.'
      : 'access: password required from other devices.',
  );
  void adapter.isAvailable().then((ready) => {
    console.log(ready ? `deemix CLI ready: ${settings.deemixBin}` : `deemix CLI not found: ${settings.deemixBin}`);
  });
});

let closing = false;
const shutdown = (signal: string): void => {
  if (closing) return;
  closing = true;
  console.log(`[server] ${signal} received, shutting down`);
  void queue.shutdown().finally(() => server.close(() => process.exit(0)));
  const timer = setTimeout(() => process.exit(0), 5_000);
  timer.unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

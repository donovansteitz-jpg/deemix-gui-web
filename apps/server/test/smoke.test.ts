import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { CliAdapter, DownloadResult } from '../src/adapters/types.js';
import { createApp } from '../src/app.js';
import { ConfigStore } from '../src/config/store.js';
import { DeezerApi } from '../src/deezer/client.js';
import { Library } from '../src/library/library.js';
import { QueueManager } from '../src/queue/queueManager.js';
import { ShareStore } from '../src/shares/store.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

/** A downloader that answers at once, so no music and no deemix are needed. */
class FakeAdapter implements CliAdapter {
  async isAvailable(): Promise<boolean> {
    return true;
  }

  async download(): Promise<DownloadResult> {
    return { ok: true, message: 'Done.' };
  }
}

async function setup(t: TestContext): Promise<{
  base: string;
  dir: string;
  store: ConfigStore;
  queue: QueueManager;
}> {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  await store.setArl('not-a-real-arl-value');
  const shares = await ShareStore.open(dir);
  const library = new Library(() => store.get().downloadDir);
  const queue = new QueueManager({
    adapter: new FakeAdapter(),
    getSettings: () => store.get(),
    persistPath: path.join(dir, 'queue.json'),
  });
  await queue.restore();

  const app = createApp({
    store,
    queue,
    deezer: new DeezerApi(),
    library,
    shares,
    webDistPath: path.join(dir, 'no-web-build'),
  });
  // Listen on every address so a test can connect from a non-loopback one.
  const server = app.listen(0, '0.0.0.0');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;

  t.after(async () => {
    await queue.shutdown();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  return { base: `http://127.0.0.1:${port}`, dir, store, queue };
}

/** The same server, seen as another device: reach it over a network address. */
function remoteBase(base: string): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        return base.replace('127.0.0.1', entry.address);
      }
    }
  }
  return null;
}

function post(base: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

test('access state and settings hide the secrets', async (t) => {
  const { base } = await setup(t);

  const access = await fetch(`${base}/api/access`);
  assert.equal(access.status, 200);
  assert.deepEqual(await access.json(), { passwordRequired: false, unlocked: true });

  const settings = (await (await fetch(`${base}/api/settings`)).json()) as Record<string, unknown>;
  assert.equal(settings.accessPasswordSet, false);
  assert.equal('arl' in settings, false);
  assert.equal('accessPasswordHash' in settings, false);
  assert.equal('sessionSecret' in settings, false);

  const short = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: 'short' }),
  });
  assert.equal(short.status, 400);

  const saved = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: 'a-long-enough-password' }),
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { passwordRequired: true, unlocked: true });

  const after = (await (await fetch(`${base}/api/settings`)).json()) as Record<string, unknown>;
  assert.equal(after.accessPasswordSet, true);
});

test('a share link can be created, read and revoked', async (t) => {
  const { base, store } = await setup(t);
  const track = {
    url: 'https://www.deezer.com/track/3135556',
    title: 'Harder, Better, Faster, Stronger',
    artist: 'Daft Punk',
    cover: null,
  };

  const tooLong = await post(base, '/api/shares', {
    title: 'Bad expiry',
    tracks: [track],
    expiresInDays: 400,
  });
  assert.equal(tooLong.status, 400);

  const created = await post(base, '/api/shares', {
    title: 'Test list',
    tracks: [track],
    expiresInDays: 7,
  });
  assert.equal(created.status, 201);
  const { share } = (await created.json()) as {
    share: { id: string; expiresAt: string | null };
  };
  assert.match(share.id, /^[A-Za-z0-9_-]+$/);
  assert.ok(share.expiresAt !== null);

  const read = await fetch(`${base}/api/shares/${share.id}`);
  assert.equal(read.status, 200);

  const list = (await (await fetch(`${base}/api/shares`)).json()) as {
    shares: { id: string; tracks?: unknown }[];
  };
  assert.equal(list.shares.length, 1);
  assert.equal(list.shares[0]?.id, share.id);
  assert.equal('tracks' in (list.shares[0] ?? {}), false);

  // A share link stays readable from another device, even when the server is locked.
  const remote = remoteBase(base);
  if (remote !== null) {
    assert.equal((await fetch(`${remote}/api/shares/${share.id}`)).status, 200);
  }

  const removed = await fetch(`${base}/api/shares/${share.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  assert.equal((await fetch(`${base}/api/shares/${share.id}`)).status, 404);

  await store.setArl('');
  const refused = await post(base, '/api/shares', { title: 'No session', tracks: [track] });
  assert.equal(refused.status, 401);
});

test('another device needs the password', async (t) => {
  const { base } = await setup(t);
  const remote = remoteBase(base);
  if (remote === null) {
    t.skip('This machine has no network address.');
    return;
  }

  assert.equal((await fetch(`${remote}/api/settings`)).status, 401);
  assert.equal((await fetch(`${remote}/api/library`)).status, 401);
  assert.equal((await fetch(`${remote}/api/queue`)).status, 401);
  assert.deepEqual(await (await fetch(`${remote}/api/access`)).json(), {
    passwordRequired: false,
    unlocked: false,
  });

  // A remote client cannot make itself local with the proxy header.
  assert.equal(
    (await fetch(`${remote}/api/settings`, { headers: { 'x-deemix-peer': '127.0.0.1' } })).status,
    401,
  );
  // The dev proxy may claim another address, and then the request is not local either.
  assert.equal(
    (await fetch(`${base}/api/settings`, { headers: { 'x-deemix-peer': '10.9.9.9' } })).status,
    401,
  );

  const saved = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: 'a-secret-for-phones' }),
  });
  assert.equal(saved.status, 200);

  assert.equal((await post(remote, '/api/access/login', { password: 'wrong-one' })).status, 401);

  const login = await post(remote, '/api/access/login', { password: 'a-secret-for-phones' });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  assert.ok(cookie.startsWith('dmx_access='));

  assert.equal((await fetch(`${remote}/api/settings`, { headers: { cookie } })).status, 200);
  assert.equal(
    (await fetch(`${remote}/api/settings`, { headers: { cookie: 'dmx_access=wrong' } })).status,
    401,
  );
});

test('a running download goes back to the queue when the server stops', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  const persistPath = path.join(dir, 'queue.json');
  const adapter: CliAdapter = {
    isAvailable: async () => true,
    download: (_request, _handlers, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, message: 'Canceled' }));
      }),
  };
  const queue = new QueueManager({ adapter, getSettings: () => store.get(), persistPath });

  try {
    await queue.restore();
    queue.enqueue([{ url: 'https://www.deezer.com/track/9', title: 'Nine' }]);
    // Let the adapter start, then stop the server in the middle of the download.
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(queue.snapshot().items[0]?.status, 'running');

    await queue.shutdown();

    const saved = JSON.parse(await readFile(persistPath, 'utf8')) as {
      items: { status: string; message: string }[];
    };
    assert.equal(saved.items[0]?.status, 'queued');

    const restored = new QueueManager({ adapter, getSettings: () => store.get(), persistPath });
    await restored.restore();
    assert.equal(restored.snapshot().items[0]?.status, 'running');
    await restored.shutdown();
  } finally {
    await queue.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the queue survives a restart', async (t) => {
  const { dir, store, queue } = await setup(t);
  queue.pause();
  queue.enqueue([
    { url: 'https://www.deezer.com/track/1', title: 'One' },
    { url: 'https://www.deezer.com/track/2', title: 'Two' },
  ]);
  await queue.flush();

  const restored = new QueueManager({
    adapter: new FakeAdapter(),
    getSettings: () => store.get(),
    persistPath: path.join(dir, 'queue.json'),
  });
  await restored.restore();
  const snapshot = restored.snapshot();
  await restored.shutdown();

  assert.equal(snapshot.paused, true);
  assert.deepEqual(
    snapshot.items.map((item) => item.title),
    ['One', 'Two'],
  );
  assert.ok(snapshot.items.every((item) => item.status === 'queued'));
});

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DeemixCliAdapter } from '../src/adapters/cliAdapter.js';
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
  assert.deepEqual(await access.json(), {
    passwordRequired: false,
    unlocked: true,
    openToNetwork: false,
  });

  const settings = (await (await fetch(`${base}/api/settings`)).json()) as Record<string, unknown>;
  assert.equal(settings.accessPasswordSet, false);
  // A free Deezer account cannot download 320 kbps, so a new install starts at 128.
  assert.equal(settings.bitrate, '128');
  assert.equal('arl' in settings, false);
  assert.equal('accessPasswordHash' in settings, false);
  assert.equal('sessionSecret' in settings, false);

  const short = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: 'short' }),
  });
  assert.equal(short.status, 400);

  // Spaces alone must not turn the password off by accident.
  const spaces = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: '        ' }),
  });
  assert.equal(spaces.status, 400);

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

test('the password is off by default and turns other devices away', async (t) => {
  const { base } = await setup(t);
  const remote = remoteBase(base);
  if (remote === null) {
    t.skip('This machine has no network address.');
    return;
  }

  // Off by default: another device gets in.
  assert.equal((await fetch(`${remote}/api/settings`)).status, 200);
  assert.deepEqual(await (await fetch(`${remote}/api/access`)).json(), {
    passwordRequired: false,
    unlocked: true,
    openToNetwork: true,
  });

  // Turn the password on from this machine.
  const saved = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: 'a-secret-for-phones' }),
  });
  assert.equal(saved.status, 200);

  assert.equal((await fetch(`${remote}/api/settings`)).status, 401);
  assert.equal((await fetch(`${remote}/api/library`)).status, 401);
  assert.equal((await fetch(`${remote}/api/queue`)).status, 401);
  assert.deepEqual(await (await fetch(`${remote}/api/access`)).json(), {
    passwordRequired: true,
    unlocked: false,
    openToNetwork: false,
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

  // Removing the password opens the app again.
  const removed = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: '' }),
  });
  assert.equal(removed.status, 200);
  assert.equal((await fetch(`${remote}/api/settings`)).status, 200);
  assert.deepEqual(await (await fetch(`${remote}/api/access`)).json(), {
    passwordRequired: false,
    unlocked: true,
    openToNetwork: true,
  });
});

test('the account and download routes stay on this computer while the password is off', async (t) => {
  const { base } = await setup(t);
  const remote = remoteBase(base);
  if (remote === null) {
    t.skip('This machine has no network address.');
    return;
  }

  // Browsing and playing still work from another device.
  assert.equal((await fetch(`${remote}/api/settings`)).status, 200);
  assert.equal((await fetch(`${remote}/api/queue`)).status, 200);

  // These routes change the account, run another program, or start downloads.
  const strong: [string, unknown][] = [
    ['/api/auth/login', { arl: 'a'.repeat(30) }],
    ['/api/auth/login-from-browser', {}],
    ['/api/auth/logout', {}],
    ['/api/queue', { items: [{ url: 'https://www.deezer.com/track/1', title: 'One' }] }],
  ];
  for (const [route, body] of strong) {
    const refused = await post(remote, route, body);
    assert.equal(refused.status, 403, route);
    assert.equal(((await refused.json()) as { code?: string }).code, 'local-only', route);
  }

  const settings = await fetch(`${remote}/api/settings`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ deemixBin: '/tmp/another-program' }),
  });
  assert.equal(settings.status, 403);
  assert.equal(((await settings.json()) as { code?: string }).code, 'local-only');

  // The same call works on this computer.
  const local = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ maxConcurrency: 3 }),
  });
  assert.equal(local.status, 200);

  // A password lets another device use the strong routes again.
  const saved = await fetch(`${base}/api/access/password`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ password: 'a-password-for-the-phone' }),
  });
  assert.equal(saved.status, 200);

  const login = await post(remote, '/api/access/login', { password: 'a-password-for-the-phone' });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  const allowed = await fetch(`${remote}/api/settings`, {
    method: 'PUT',
    headers: { ...JSON_HEADERS, cookie },
    body: JSON.stringify({ maxConcurrency: 3 }),
  });
  assert.equal(allowed.status, 200);
});

test('deemix that saves no file is not reported as done', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  try {
    const store = await ConfigStore.open(dir);
    await store.setArl('not-a-real-arl-value');

    const downloadDir = path.join(dir, 'music');
    const deemixConfigDir = path.join(dir, 'deemix-config');
    const fixture = fileURLToPath(new URL('./fixtures/fake-deemix.cjs', import.meta.url));
    const bin = path.join(dir, 'fake-deemix');
    await writeFile(bin, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, {
      mode: 0o755,
    });

    const adapter = new DeemixCliAdapter(() => ({
      ...store.get(),
      downloadDir,
      deemixBin: bin,
      deemixConfigDir,
    }));
    const handlers = { onProgress: () => undefined };

    const empty = await adapter.download(
      { url: 'https://www.deezer.com/track/empty', bitrate: '320' },
      handlers,
      new AbortController().signal,
    );
    assert.equal(empty.ok, false);
    assert.match(empty.message, /saved no file/);

    const saved = await adapter.download(
      { url: 'https://www.deezer.com/track/2', bitrate: '320' },
      handlers,
      new AbortController().signal,
    );
    assert.equal(saved.ok, true);
    assert.equal(saved.files?.length, 1);
    assert.ok(saved.files?.[0]?.endsWith('Fake Song.mp3'));

    // A track deemix says it already has stays a success, as it was before.
    const already = await adapter.download(
      { url: 'https://www.deezer.com/track/already', bitrate: '320' },
      handlers,
      new AbortController().signal,
    );
    assert.equal(already.ok, true);
    assert.match(already.message, /already downloaded/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a failed playlist is queued again track by track', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  const persistPath = path.join(dir, 'queue.json');
  const calls: string[] = [];
  const adapter: CliAdapter = {
    isAvailable: async () => true,
    download: async (request) => {
      calls.push(request.url);
      if (request.url.includes('/playlist/')) {
        return { ok: false, message: 'Exited with code 1. IndexError: list index out of range' };
      }
      return { ok: true, message: 'Done.' };
    },
  };
  const queue = new QueueManager({
    adapter,
    getSettings: () => store.get(),
    persistPath,
    expandPlaylist: async () => [
      { url: 'https://www.deezer.com/track/1', title: 'One' },
      { url: 'https://www.deezer.com/track/2', title: 'Two' },
    ],
  });

  try {
    await queue.restore();
    queue.enqueue([
      { url: 'https://www.deezer.com/playlist/908622995', title: 'A real playlist' },
    ]);

    const deadline = Date.now() + 3000;
    while (queue.snapshot().counts.done < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const snapshot = queue.snapshot();
    assert.equal(calls[0], 'https://www.deezer.com/playlist/908622995');
    assert.deepEqual(calls.slice(1).sort(), [
      'https://www.deezer.com/track/1',
      'https://www.deezer.com/track/2',
    ]);
    assert.equal(snapshot.counts.done, 2);

    const parent = snapshot.items.find((item) => item.url.includes('/playlist/'));
    assert.equal(parent?.status, 'failed');
    assert.equal(parent?.split, true);
    // The reason stays visible next to the note about the split.
    assert.match(parent?.message ?? '', /IndexError/);
    assert.match(parent?.message ?? '', /Added its 2 tracks to the queue one by one/);
  } finally {
    await queue.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a failed playlist with a login problem is not split', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  let expanded = false;
  const adapter: CliAdapter = {
    isAvailable: async () => true,
    download: async () => ({ ok: false, message: 'Deezer refused the ARL token. Log out, then log in again.' }),
  };
  const queue = new QueueManager({
    adapter,
    getSettings: () => store.get(),
    persistPath: path.join(dir, 'queue.json'),
    expandPlaylist: async () => {
      expanded = true;
      return [];
    },
  });

  try {
    await queue.restore();
    queue.enqueue([{ url: 'https://www.deezer.com/playlist/908622995', title: 'A real playlist' }]);
    const deadline = Date.now() + 2000;
    while (queue.snapshot().counts.failed === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(queue.snapshot().items.length, 1);
    assert.equal(expanded, false);
  } finally {
    await queue.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a split playlist is not split twice after a restart', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  const persistPath = path.join(dir, 'queue.json');
  const adapter: CliAdapter = {
    isAvailable: async () => true,
    download: async (request) =>
      request.url.includes('/playlist/')
        ? { ok: false, message: 'IndexError: list index out of range' }
        : { ok: true, message: 'Done.' },
  };
  let expansions = 0;
  const expandPlaylist = async () => {
    expansions += 1;
    return [
      { url: 'https://www.deezer.com/track/1', title: 'One' },
      { url: 'https://www.deezer.com/track/2', title: 'Two' },
    ];
  };
  const options = { adapter, getSettings: () => store.get(), persistPath, expandPlaylist };

  const first = new QueueManager(options);
  await first.restore();
  first.enqueue([{ url: 'https://www.deezer.com/playlist/908622995', title: 'A playlist' }]);
  try {
    const deadline = Date.now() + 3000;
    while (first.snapshot().counts.done < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await first.flush();
  } finally {
    await first.shutdown();
  }

  const second = new QueueManager(options);
  await second.restore();
  try {
    const parent = second.snapshot().items.find((item) => item.url.includes('/playlist/'));
    assert.equal(parent?.split, true);

    // A retry after the restart fails again, but must not add the tracks a second time.
    second.retry(parent?.id ?? '');
    const deadline = Date.now() + 2000;
    while (second.snapshot().counts.failed < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const items = second.snapshot().items;
    assert.equal(items.filter((item) => item.url.includes('/playlist/')).length, 1);
    assert.equal(items.filter((item) => item.url.includes('/track/')).length, 2);
    assert.equal(expansions, 1);
  } finally {
    await second.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a playlist split retries when the track list failed to load', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  let attempts = 0;
  const adapter: CliAdapter = {
    isAvailable: async () => true,
    download: async (request) =>
      request.url.includes('/playlist/')
        ? { ok: false, message: 'IndexError: list index out of range' }
        : { ok: true, message: 'Done.' },
  };
  const queue = new QueueManager({
    adapter,
    getSettings: () => store.get(),
    persistPath: path.join(dir, 'queue.json'),
    expandPlaylist: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Deezer is offline.');
      return [{ url: 'https://www.deezer.com/track/1', title: 'One' }];
    },
  });

  try {
    await queue.restore();
    queue.enqueue([{ url: 'https://www.deezer.com/playlist/908622995', title: 'A playlist' }]);
    let deadline = Date.now() + 2000;
    while (queue.snapshot().counts.failed === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(queue.snapshot().items.length, 1);

    const parent = queue.snapshot().items[0];
    queue.retry(parent?.id ?? '');
    deadline = Date.now() + 3000;
    while (queue.snapshot().counts.done === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    assert.equal(queue.snapshot().counts.done, 1);
    assert.equal(queue.snapshot().items.length, 2);
    assert.equal(attempts, 2);
  } finally {
    await queue.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a long playlist is capped and the note says so', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  const adapter: CliAdapter = {
    isAvailable: async () => true,
    download: async (request) =>
      request.url.includes('/playlist/')
        ? { ok: false, message: 'IndexError: list index out of range' }
        : { ok: true, message: 'Done.' },
  };
  const tracks = Array.from({ length: 150 }, (_value, index) => ({
    url: `https://www.deezer.com/track/${index + 1}`,
    title: `Track ${index + 1}`,
  }));
  const queue = new QueueManager({
    adapter,
    getSettings: () => store.get(),
    persistPath: path.join(dir, 'queue.json'),
    expandPlaylist: async () => tracks,
  });

  try {
    await queue.restore();
    queue.enqueue([{ url: 'https://www.deezer.com/playlist/908622995', title: 'A playlist' }]);
    const deadline = Date.now() + 5000;
    while (queue.snapshot().counts.done < 100 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const items = queue.snapshot().items;
    assert.equal(items.filter((item) => item.url.includes('/track/')).length, 100);
    const parent = items.find((item) => item.url.includes('/playlist/'));
    assert.match(parent?.message ?? '', /first 100 of 150/);
  } finally {
    await queue.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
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

test('the saved file buttons come back after a restart', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'deemix-gui-web-test-'));
  const store = await ConfigStore.open(dir);
  const downloadDir = path.join(dir, 'music');
  await store.update({ downloadDir });
  const inside = path.join(downloadDir, 'Artist', 'Song.mp3');
  const outside = path.join(dir, 'not-in-the-folder.mp3');
  const adapter: CliAdapter = {
    isAvailable: async () => true,
    download: async () => ({ ok: true, message: 'Done.', files: [inside, outside] }),
  };
  const persistPath = path.join(dir, 'queue.json');
  const queue = new QueueManager({ adapter, getSettings: () => store.get(), persistPath });

  try {
    await queue.restore();
    const [item] = queue.enqueue([{ url: 'https://www.deezer.com/track/1', title: 'One' }]);
    const deadline = Date.now() + 2000;
    while (queue.snapshot().counts.done === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(queue.snapshot().counts.done, 1);
    await queue.flush();

    const saved = JSON.parse(await readFile(persistPath, 'utf8')) as {
      items: { files?: string[] }[];
    };
    assert.deepEqual(saved.items[0]?.files, [inside, outside]);

    const restored = new QueueManager({ adapter, getSettings: () => store.get(), persistPath });
    await restored.restore();
    const [again] = restored.snapshot().items;
    // A saved path outside the download folder is dropped.
    assert.deepEqual(restored.filesFor(item?.id ?? ''), [inside]);
    assert.equal(again?.fileName, 'Song.mp3');
    assert.equal(again?.fileCount, 1);
    assert.equal('files' in (again ?? {}), false);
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

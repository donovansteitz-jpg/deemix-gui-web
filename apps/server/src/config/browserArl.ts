import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const MIN_ARL_LENGTH = 20;
const MAX_ARL_LENGTH = 400;

/** Chrome on Linux encrypts cookies with this key when no system keyring is used. */
const CHROME_KEY = pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
const CHROME_IV = Buffer.alloc(16, 0x20);

export class BrowserArlError extends Error {
  constructor(
    message: string,
    readonly statusCode = 404,
  ) {
    super(message);
    this.name = 'BrowserArlError';
  }
}

interface SqliteStatement {
  all(): Record<string, unknown>[];
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteModule = { DatabaseSync: new (file: string) => SqliteDatabase };

let sqlite: SqliteModule | null = null;

function loadSqlite(): SqliteModule {
  if (sqlite) return sqlite;
  try {
    // Loaded at runtime so Node builds without SQLite give a clear message.
    sqlite = createRequire(import.meta.url)('node:sqlite') as SqliteModule;
  } catch {
    throw new BrowserArlError('This Node.js version cannot read browser cookies. Use Node 22.5 or newer.', 501);
  }
  return sqlite;
}

function isArl(value: string): boolean {
  return (
    value.length >= MIN_ARL_LENGTH &&
    value.length <= MAX_ARL_LENGTH &&
    !/\s/.test(value)
  );
}

function toBuffer(value: unknown): Buffer | null {
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string' && value !== '') return Buffer.from(value, 'latin1');
  return null;
}

/** Decrypt a Chrome/Edge/Brave cookie value. Returns null when the key does not match. */
function decryptChromium(blob: Buffer, hostKey: string): string | null {
  const version = blob.subarray(0, 3).toString('latin1');
  if (version !== 'v10' && version !== 'v11') return null;
  try {
    const decipher = createDecipheriv('aes-128-cbc', CHROME_KEY, CHROME_IV);
    let out = Buffer.concat([decipher.update(blob.subarray(3)), decipher.final()]);
    // Chrome puts SHA-256 of the cookie host in front of the value.
    const hostHash = createHash('sha256').update(hostKey).digest();
    if (out.length >= 32 && out.subarray(0, 32).equals(hostHash)) out = out.subarray(32);
    return out.toString('utf8');
  } catch {
    return null;
  }
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

function firefoxRoots(): string[] {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA;
    if (!appData) return [];
    return [path.join(appData, 'Mozilla', 'Firefox', 'Profiles'), path.join(appData, 'Mozilla', 'Firefox')];
  }
  if (process.platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support', 'Firefox');
    return [path.join(support, 'Profiles'), support];
  }
  return [
    path.join(home, '.mozilla', 'firefox'),
    path.join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox'),
    path.join(home, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox'),
  ];
}

function chromiumRoots(): string[] {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    if (!local) return [];
    return [
      'Google/Chrome',
      'Microsoft/Edge',
      'BraveSoftware/Brave-Browser',
      'Chromium',
      'Vivaldi',
    ].map((name) => path.join(local, name, 'User Data'));
  }
  if (process.platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support');
    return ['Google/Chrome', 'Microsoft Edge', 'BraveSoftware/Brave-Browser', 'Chromium', 'Vivaldi'].map(
      (name) => path.join(support, name),
    );
  }
  const config = process.env.XDG_CONFIG_HOME?.trim() || path.join(home, '.config');
  return [
    path.join(config, 'google-chrome'),
    path.join(config, 'google-chrome-beta'),
    path.join(config, 'chromium'),
    path.join(config, 'microsoft-edge'),
    path.join(config, 'BraveSoftware', 'Brave-Browser'),
    path.join(config, 'vivaldi'),
    path.join(home, '.var', 'app', 'com.google.Chrome', 'config', 'google-chrome'),
    path.join(home, '.var', 'app', 'org.chromium.Chromium', 'config', 'chromium'),
    path.join(home, '.var', 'app', 'com.brave.Browser', 'config', 'BraveSoftware', 'Brave-Browser'),
  ];
}

async function cookieFiles(roots: string[], fileNames: string[]): Promise<string[]> {
  const files: string[] = [];
  for (const root of roots) {
    for (const dir of [root, ...(await subdirs(root))]) {
      for (const name of fileNames) {
        const file = path.join(dir, name);
        if (await isFile(file)) files.push(file);
      }
    }
  }
  return files;
}

/** Copy a cookie database, then read it, because the browser keeps the file locked. */
async function withCopy<T>(file: string, read: (db: SqliteDatabase) => T): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deemix-arl-'));
  const copy = path.join(tempDir, 'cookies.db');
  try {
    await fs.copyFile(file, copy);
    for (const suffix of ['-wal', '-shm']) {
      await fs.copyFile(`${file}${suffix}`, `${copy}${suffix}`).catch(() => undefined);
    }
    const { DatabaseSync } = loadSqlite();
    const db = new DatabaseSync(copy);
    try {
      return read(db);
    } finally {
      db.close();
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function arlFromFirefox(file: string): Promise<string | null> {
  return withCopy(file, (db) => {
    const rows = db
      .prepare("SELECT value FROM moz_cookies WHERE name = 'arl' AND host LIKE '%deezer%'")
      .all();
    for (const row of rows) {
      const value = typeof row.value === 'string' ? row.value.trim() : '';
      if (isArl(value)) return value;
    }
    return null;
  });
}

async function arlFromChromium(file: string): Promise<string | null> {
  return withCopy(file, (db) => {
    const rows = db
      .prepare(
        "SELECT host_key, value, encrypted_value FROM cookies WHERE name = 'arl' AND host_key LIKE '%deezer%'",
      )
      .all();
    for (const row of rows) {
      const host = typeof row.host_key === 'string' ? row.host_key : '';
      const plain = typeof row.value === 'string' ? row.value.trim() : '';
      if (isArl(plain)) return plain;
      const blob = toBuffer(row.encrypted_value);
      if (!blob) continue;
      const decrypted = decryptChromium(blob, host)?.trim() ?? '';
      if (isArl(decrypted)) return decrypted;
    }
    return null;
  });
}

/**
 * Search the browser profiles on this machine for a Deezer ARL cookie.
 * Works only when the browser runs on the same computer as this server.
 */
export async function findBrowserArl(): Promise<string> {
  const firefoxFiles = await cookieFiles(firefoxRoots(), ['cookies.sqlite']);
  const chromiumFiles = await cookieFiles(chromiumRoots(), ['Cookies', path.join('Network', 'Cookies')]);

  for (const file of firefoxFiles) {
    const arl = await arlFromFirefox(file).catch(() => null);
    if (arl) return arl;
  }
  for (const file of chromiumFiles) {
    const arl = await arlFromChromium(file).catch(() => null);
    if (arl) return arl;
  }

  throw new BrowserArlError(
    'No readable Deezer "arl" cookie found. Log in to deezer.com in Firefox or Chrome on this computer, or paste the ARL by hand.',
  );
}

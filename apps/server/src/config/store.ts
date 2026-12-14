import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashPassword } from '../access.js';

const BITRATES = ['128', '320', 'flac'] as const;
export type Bitrate = (typeof BITRATES)[number];

export interface AppSettings {
  downloadDir: string;
  deemixBin: string;
  deemixConfigDir: string;
  bitrate: Bitrate;
  maxConcurrency: number;
  /** Deezer ARL token. Never sent to the browser. */
  arl: string;
  /** scrypt hash of the access password. Empty means the password is off. */
  accessPasswordHash: string;
  /** Key for the access cookie. A new password gets a new key. */
  sessionSecret: string;
}

export type PublicSettings = Omit<
  AppSettings,
  'arl' | 'accessPasswordHash' | 'sessionSecret'
> & {
  /** True when other devices must type a password. */
  accessPasswordSet: boolean;
};

function defaultDeezerConfigDir(): string {
  const fromEnv = process.env.DEEMIX_DATA_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.config');
  return path.join(base, 'deemix');
}

/** A desktop build passes the deemix it carries in this variable. */
function defaultDeemixBin(): string {
  const fromEnv = process.env.DEEMIX_BIN?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return 'deemix';
}

const DEFAULT_SETTINGS: AppSettings = {
  downloadDir: path.join(os.homedir(), 'Music', 'deemix'),
  deemixBin: defaultDeemixBin(),
  deemixConfigDir: defaultDeezerConfigDir(),
  // Free Deezer accounts cannot download 320 kbps, so start with 128.
  bitrate: '128',
  maxConcurrency: 2,
  arl: '',
  accessPasswordHash: '',
  sessionSecret: '',
};

export interface SettingsPatchResult {
  patch: Partial<PublicSettings>;
  errors: string[];
}

function isBitrate(value: unknown): value is Bitrate {
  return typeof value === 'string' && (BITRATES as readonly string[]).includes(value);
}

function expandHome(value: string): string {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

/** Validate an untrusted JSON body into a settings patch. The ARL is handled separately. */
export function parseSettingsPatch(input: unknown): SettingsPatchResult {
  const patch: Partial<PublicSettings> = {};
  const errors: string[] = [];

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { patch, errors: ['Request body must be a JSON object.'] };
  }

  const raw = input as Record<string, unknown>;

  if (raw.downloadDir !== undefined) {
    if (typeof raw.downloadDir !== 'string' || raw.downloadDir.trim() === '') {
      errors.push('downloadDir must be a non-empty string.');
    } else {
      patch.downloadDir = path.resolve(expandHome(raw.downloadDir.trim()));
    }
  }

  if (raw.deemixConfigDir !== undefined) {
    if (typeof raw.deemixConfigDir !== 'string' || raw.deemixConfigDir.trim() === '') {
      errors.push('deemixConfigDir must be a non-empty string.');
    } else {
      patch.deemixConfigDir = path.resolve(expandHome(raw.deemixConfigDir.trim()));
    }
  }

  if (raw.deemixBin !== undefined) {
    if (typeof raw.deemixBin !== 'string' || raw.deemixBin.trim() === '') {
      errors.push('deemixBin must be a non-empty string.');
    } else {
      const bin = expandHome(raw.deemixBin.trim());
      patch.deemixBin = bin.includes('/') ? path.resolve(bin) : bin;
    }
  }

  if (raw.bitrate !== undefined) {
    if (!isBitrate(raw.bitrate)) {
      errors.push(`bitrate must be one of: ${BITRATES.join(', ')}.`);
    } else {
      patch.bitrate = raw.bitrate;
    }
  }

  if (raw.maxConcurrency !== undefined) {
    const value = raw.maxConcurrency;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10) {
      errors.push('maxConcurrency must be a whole number from 1 to 10.');
    } else {
      patch.maxConcurrency = value;
    }
  }

  return { patch, errors };
}

function defaultDataDir(): string {
  const fromEnv = process.env.DEEMIX_GUI_DATA_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), '.deemix-gui-web');
}

export class ConfigStore {
  private settings: AppSettings = { ...DEFAULT_SETTINGS };
  private readonly filePath: string;
  private writeChain: Promise<void> = Promise.resolve();

  private constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'config.json');
  }

  static async open(dataDir: string = defaultDataDir()): Promise<ConfigStore> {
    const store = new ConfigStore(dataDir);
    await fs.mkdir(path.dirname(store.filePath), { recursive: true });
    await store.load();
    // The file holds the ARL, so keep it private even if it existed before.
    await fs.chmod(store.filePath, 0o600).catch(() => undefined);
    return store;
  }

  get(): AppSettings {
    return { ...this.settings };
  }

  /** Settings that are safe to send to the browser. */
  getPublic(): PublicSettings {
    const { arl: _arl, accessPasswordHash, sessionSecret: _secret, ...rest } = this.settings;
    return { ...rest, accessPasswordSet: accessPasswordHash !== '' };
  }

  get file(): string {
    return this.filePath;
  }

  async update(patch: Partial<AppSettings>): Promise<AppSettings> {
    this.settings = { ...this.settings, ...patch };
    await this.persist();
    return this.get();
  }

  /** Make sure the cookie key exists, so a password can be set later. */
  async ensureSessionSecret(): Promise<void> {
    if (this.settings.sessionSecret !== '') return;
    await this.update({ sessionSecret: randomBytes(32).toString('hex') });
  }

  /** Set or remove the access password. A new secret logs other devices out. */
  async setAccessPassword(password: string): Promise<void> {
    const text = password.trim();
    await this.update({
      accessPasswordHash: text === '' ? '' : hashPassword(text),
      sessionSecret: randomBytes(32).toString('hex'),
    });
  }

  async setArl(arl: string): Promise<void> {
    await this.update({ arl });
  }

  async clearArl(): Promise<void> {
    await this.update({ arl: '' });
  }

  private async load(): Promise<void> {
    let text: string;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }

    try {
      const parsed: unknown = JSON.parse(text);
      const { patch } = parseSettingsPatch(parsed);
      const stored = parsed as {
        arl?: unknown;
        accessPasswordHash?: unknown;
        sessionSecret?: unknown;
      };
      this.settings = {
        ...DEFAULT_SETTINGS,
        ...patch,
        // A config written before the app carried deemix holds the bare name, so
        // let the bundled program win over it.
        deemixBin:
          patch.deemixBin === undefined || patch.deemixBin === 'deemix'
            ? DEFAULT_SETTINGS.deemixBin
            : patch.deemixBin,
        arl: typeof stored.arl === 'string' ? stored.arl.trim() : '',
        accessPasswordHash:
          typeof stored.accessPasswordHash === 'string' ? stored.accessPasswordHash : '',
        sessionSecret: typeof stored.sessionSecret === 'string' ? stored.sessionSecret : '',
      };
    } catch {
      this.settings = { ...DEFAULT_SETTINGS };
    }
  }

  private persist(): Promise<void> {
    const payload = `${JSON.stringify(this.settings, null, 2)}\n`;
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
        await fs.chmod(tmpPath, 0o600);
        await fs.rename(tmpPath, this.filePath);
      });
    return this.writeChain;
  }
}

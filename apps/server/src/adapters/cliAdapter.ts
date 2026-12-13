import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { AppSettings } from '../config/store.js';
import type {
  CliAdapter,
  DownloadHandlers,
  DownloadRequest,
  DownloadResult,
} from './types.js';

const AVAILABILITY_TTL_MS = 10_000;
const PERCENT_PATTERN = /(\d{1,3}(?:[.,]\d+)?)\s*%/g;
/** deemix exits with code 0 even when it skipped tracks, so read its output too. */
const FAILURE_LINE =
  /:: (?:Track not|Your account can't|No space left|You need to login|Track['\u2019]s album)/;
const SUCCESS_LINE =
  /Completed download of|Track (?:already )?downloaded\.|Finished downloading|Finished converting/;
/** deemix says "Finished downloading" even when it saved no file, so require a saved file. */
const SAVED_LINE = /Completed download of|Track (?:already )?downloaded\.|Finished converting/;
/** deemix prints the saved name below the album folder, not below the download folder. */
const SAVED_PATH = /Completed download of (.+)$/;

/**
 * Find the saved files by name inside the download folder.
 * deemix drops the album folder from the printed path, so walk the folder instead.
 * The newest match wins, in case an older download has the same name.
 */
async function findSavedFiles(root: string, names: string[]): Promise<string[]> {
  const wanted = new Set(names);
  const found = new Map<string, { file: string; mtime: number }>();

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || found.size === wanted.size) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile() || !wanted.has(entry.name)) continue;
      const stats = await fs.stat(full).catch(() => null);
      const mtime = stats?.mtimeMs ?? 0;
      const current = found.get(entry.name);
      if (!current || current.mtime < mtime) found.set(entry.name, { file: full, mtime });
    }
  };

  await walk(root, 0);
  // deemix finishes tracks in parallel, so sort them into folder and track order.
  return names
    .map((name) => found.get(name)?.file)
    .filter((file): file is string => file !== undefined)
    .sort();
}

const ARL_PROMPT_LINE = /Paste here your arl|EOFError/;

function lastPercent(line: string): number | null {
  let match: RegExpExecArray | null;
  let value: number | null = null;
  PERCENT_PATTERN.lastIndex = 0;
  while ((match = PERCENT_PATTERN.exec(line)) !== null) {
    const parsed = Number(match[1]?.replace(',', '.'));
    if (Number.isFinite(parsed)) value = parsed;
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class DeemixCliAdapter implements CliAdapter {
  private availability: { value: boolean; at: number } | null = null;

  constructor(private readonly getSettings: () => AppSettings) {}

  async isAvailable(): Promise<boolean> {
    const now = Date.now();
    if (this.availability && now - this.availability.at < AVAILABILITY_TTL_MS) {
      return this.availability.value;
    }

    const bin = this.getSettings().deemixBin;
    const value = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (result: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      try {
        const child = spawn(bin, ['--help'], {
          stdio: ['ignore', 'ignore', 'ignore'],
        });
        child.once('error', () => done(false));
        child.once('close', (code) => done(code === 0 || code === null));
      } catch {
        done(false);
      }
    });

    this.availability = { value, at: now };
    return value;
  }

  /** deemix reads the ARL from "<config folder>/.arl" and prompts if it is missing. */
  private async syncArlFile(settings: AppSettings): Promise<void> {
    if (settings.arl === '') return;
    await fs.mkdir(settings.deemixConfigDir, { recursive: true });
    const arlPath = path.join(settings.deemixConfigDir, '.arl');
    let current = '';
    try {
      current = (await fs.readFile(arlPath, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (current !== settings.arl) {
      await fs.writeFile(arlPath, settings.arl, { encoding: 'utf8', mode: 0o600 });
      await fs.chmod(arlPath, 0o600);
    }
  }

  async download(
    request: DownloadRequest,
    handlers: DownloadHandlers,
    signal: AbortSignal,
  ): Promise<DownloadResult> {
    if (signal.aborted) return { ok: false, message: 'Canceled' };

    const settings = this.getSettings();
    if (settings.arl === '') {
      return { ok: false, message: 'Log in with your Deezer ARL before downloading.' };
    }

    try {
      await fs.mkdir(settings.downloadDir, { recursive: true });
      await this.syncArlFile(settings);
    } catch (error) {
      return { ok: false, message: `Cannot prepare the download folder: ${errorMessage(error)}` };
    }

    const args = [
      '--path',
      settings.downloadDir,
      '--bitrate',
      request.bitrate,
      request.url,
    ];

    return new Promise<DownloadResult>((resolve) => {
      let settled = false;
      let canceled = false;
      let lastLine = '';
      let lastErrorLine = '';
      let successLine = '';
      let savedLine = '';
      const savedNames: string[] = [];
      let failureLine = '';
      let arlRejected = false;

      const finish = (result: DownloadResult): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };

      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(settings.deemixBin, args, {
          cwd: settings.downloadDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          // deemix reads its config and the .arl file from this folder.
          env: { ...process.env, PYTHONUNBUFFERED: '1', DEEMIX_DATA_DIR: settings.deemixConfigDir },
        });
      } catch (error) {
        this.availability = { value: false, at: Date.now() };
        resolve({ ok: false, message: `Cannot start ${settings.deemixBin}: ${errorMessage(error)}` });
        return;
      }

      const killChild = (): void => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill('SIGTERM');
        const timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 5_000);
        timer.unref();
      };

      const onAbort = (): void => {
        canceled = true;
        killChild();
        finish({ ok: false, message: 'Canceled' });
      };
      signal.addEventListener('abort', onAbort, { once: true });

      const handleLine = (line: string): void => {
        const text = line.trim();
        if (text === '') return;
        lastLine = text;
        if (FAILURE_LINE.test(text)) failureLine = text;
        if (SUCCESS_LINE.test(text)) successLine = text;
        if (SAVED_LINE.test(text)) savedLine = text;
        const savedMatch = SAVED_PATH.exec(text);
        if (savedMatch?.[1]) {
          const name = path.basename(savedMatch[1].trim());
          if (name !== '' && !savedNames.includes(name)) savedNames.push(name);
        }
        if (ARL_PROMPT_LINE.test(text)) arlRejected = true;
        if (/error|failed|invalid/i.test(text)) lastErrorLine = text;
        const percent = lastPercent(text);
        handlers.onProgress(percent === null ? -1 : percent, text);
      };

      if (child.stdout) createInterface({ input: child.stdout }).on('line', handleLine);
      if (child.stderr) createInterface({ input: child.stderr }).on('line', handleLine);

      child.once('error', (error: NodeJS.ErrnoException) => {
        this.availability = { value: false, at: Date.now() };
        finish({
          ok: false,
          message:
            error.code === 'ENOENT'
              ? `Command not found: ${settings.deemixBin}. Set the deemix binary path in settings.`
              : `Cannot start ${settings.deemixBin}: ${error.message}`,
        });
      });

      child.once('close', (code, signalName) => {
        this.availability = { value: true, at: Date.now() };
        if (canceled || signal.aborted) {
          finish({ ok: false, message: 'Canceled' });
          return;
        }
        if (code === 0 && failureLine !== '' && savedLine === '') {
          finish({ ok: false, message: failureLine });
          return;
        }
        if (code === 0) {
          const message = successLine || lastLine || 'Download finished.';
          void findSavedFiles(settings.downloadDir, savedNames).then((files) => {
            if (files.length > 0) {
              finish({ ok: true, message, files });
              return;
            }
            // deemix prints "Finished downloading" even when it saved nothing, for example
            // for a track the account cannot stream. Say so instead of a false success.
            if (savedNames.length === 0 && /Finished downloading/i.test(message)) {
              finish({
                ok: false,
                message:
                  'deemix finished but saved no file. This track may not be available for your account.',
              });
              return;
            }
            finish({ ok: true, message });
          });
          return;
        }
        finish({
          ok: false,
          message: arlRejected
            ? 'Deezer refused the ARL token. Log out, then log in again.'
            : failureLine ||
              lastErrorLine ||
              (code === null
                ? `Process stopped${signalName ? ` by ${signalName}` : ''}.`
                : `Exited with code ${code}. ${lastLine}`.trim()),
        });
      });
    });
  }
}

import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, writeFileSync, type WriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';

app.setName('deemix-gui-web');

const here = path.dirname(fileURLToPath(import.meta.url));
const isMac = process.platform === 'darwin';
const smoke = process.env.DEEMIX_GUI_SMOKE === '1';
const parsedPort = Number.parseInt(process.env.DEEMIX_GUI_PORT ?? '6596', 10);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65_536 ? parsedPort : 6596;

let server: ChildProcess | null = null;
let serverLog: WriteStream | null = null;
let lastServerError = '';
let window: BrowserWindow | null = null;
let appUrl = '';
let stopping = false;

/** The server log, so a windowed app can still explain a failure. */
function serverLogPath(): string {
  return path.join(app.getPath('userData'), 'logs', 'server.log');
}

/** The built web page, inside the app bundle or the workspace. */
function webDistPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'web', 'dist');
  return path.join(here, '..', '..', 'web', 'dist');
}

/** The bundled server, inside the app bundle or the workspace. */
function serverEntry(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'server', 'index.mjs');
  return path.join(here, '..', 'server', 'index.mjs');
}

/** The bundled deemix, Python and ffmpeg, inside the app bundle or the workspace. */
function runtimeDir(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'runtime');
  return path.join(here, '..', 'runtime');
}

/**
 * Point the server at the deemix that the app carries, and put the bundled
 * ffmpeg on PATH so deemix and the app find it. A development checkout may
 * have no runtime yet: then the server uses the deemix on PATH as before.
 */
function bundledToolsEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const deemix = path.join(runtimeDir(), 'deemix', process.platform === 'win32' ? 'deemix.exe' : 'deemix');
  if (existsSync(deemix)) {
    env.DEEMIX_BIN = deemix;
  } else {
    console.warn(`[desktop] no bundled deemix at ${deemix}; using the deemix on PATH`);
  }
  const ffmpegDir = path.join(runtimeDir(), 'bin');
  if (existsSync(ffmpegDir)) {
    env.PATH = `${ffmpegDir}${path.delimiter}${process.env.PATH ?? ''}`;
  }
  return env;
}

/** Stop the server at once. Used when start-up fails. */
function hardExit(code: number): void {
  stopping = true;
  server?.kill('SIGKILL');
  server = null;
  serverLog?.end();
  serverLog = null;
  app.exit(code);
}

function fail(message: string): void {
  console.error(`[desktop] ${message}`);
  if (smoke) {
    hardExit(1);
    return;
  }
  dialog.showErrorBox('deemix-gui-web', message);
  app.quit();
}

function startServer(): Promise<string> {
  const entry = serverEntry();
  if (!existsSync(entry)) {
    throw new Error(`The server bundle is missing: ${entry}. Run "pnpm desktop" from the repo root first.`);
  }
  const web = webDistPath();
  if (!existsSync(path.join(web, 'index.html'))) {
    throw new Error(`The web page is missing: ${web}. Run "pnpm desktop" from the repo root first.`);
  }

  const dataDir = path.join(app.getPath('userData'), 'data');
  const deemixDir = path.join(app.getPath('userData'), 'deemix');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(deemixDir, { recursive: true });
  mkdirSync(path.dirname(serverLogPath()), { recursive: true });
  serverLog = createWriteStream(serverLogPath(), { flags: 'a' });
  serverLog.on('error', () => {
    serverLog = null;
  });
  serverLog.write(`\n[${new Date().toISOString()}] starting ${entry}\n`);

  const child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      ...bundledToolsEnv(),
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      HOST: '127.0.0.1',
      WEB_DIST: web,
      DEEMIX_GUI_DATA_DIR: dataDir,
      DEEMIX_DATA_DIR: deemixDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server = child;

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    process.stdout.write(`[server] ${text}`);
    serverLog?.write(text);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    process.stderr.write(`[server] ${text}`);
    serverLog?.write(text);
    const line = text
      .split('\n')
      .map((part) => part.trim())
      .find((part) => /Error:|EADDRINUSE|EACCES|EADDRNOTAVAIL/.test(part));
    if (line) lastServerError = line.slice(0, 300);
  });
  child.on('error', (error) => {
    if (!stopping) fail(`The server did not start: ${error.message}`);
  });
  child.on('exit', (code, signal) => {
    server = null;
    if (stopping) return;
    const why = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
    const detail = lastServerError === '' ? '' : ` ${lastServerError}`;
    fail(`The server stopped with ${why}.${detail} The log is at ${serverLogPath()}.`);
  });

  return waitForServer();
}

/** Wait until our API answers. The check also rejects a different program on the port. */
async function waitForServer(timeoutMs = 30_000): Promise<string> {
  const base = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + timeoutMs;
  let last = 'no answer';

  while (Date.now() < deadline) {
    if (server === null) throw new Error('The server stopped during start-up. Check the log above.');
    try {
      const response = await fetch(`${base}api/access`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        const body = (await response.json()) as { passwordRequired?: unknown };
        if (typeof body.passwordRequired === 'boolean') {
          console.log(`[desktop] server ready at ${base}`);
          return base;
        }
      }
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `The server did not answer on port ${port} in time (${last}). Another program may use that port.`,
  );
}

function createWindow(): void {
  if (window !== null) {
    window.focus();
    return;
  }

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0b0b0f',
    show: false,
    autoHideMenuBar: true,
    title: 'deemix-gui-web',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window = win;

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    window = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(appUrl)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
  win.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    fail(`The page did not load: ${description}.`);
  });

  if (smoke) runSmoke(win);
  void win.loadURL(appUrl);
}

function setMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    ...(isMac ? [] : [{ label: 'File', submenu: [{ role: 'quit' as const }] }]),
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Test hook: load the page, report what it sees, then quit. */
function runSmoke(win: BrowserWindow): void {
  const timer = setTimeout(() => {
    console.error('[smoke] timed out');
    hardExit(1);
  }, 20_000);

  win.webContents.once('did-finish-load', () => {
    void (async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 1_200));
        const title = await win.webContents.executeJavaScript('document.title');
        const hasRoot = await win.webContents.executeJavaScript(
          "Boolean(document.querySelector('#root'))",
        );
        const status = await fetch(`${appUrl}api/access`).then((response) => response.status);
        const shot = process.env.DEEMIX_GUI_SMOKE_SHOT ?? '';
        if (shot !== '') {
          const png = (await win.webContents.capturePage()).toPNG();
          writeFileSync(shot, png);
          console.log(`[smoke] screenshot=${shot} bytes=${png.length}`);
        }
        console.log(
          `[smoke] title=${JSON.stringify(title)} root=${hasRoot} api=${status} url=${appUrl}`,
        );
        clearTimeout(timer);
        app.quit();
      } catch (error) {
        console.error('[smoke] failed:', error);
        clearTimeout(timer);
        hardExit(1);
      }
    })();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window === null) {
      if (appUrl !== '') createWindow();
      return;
    }
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.on('before-quit', (event) => {
    if (server === null || stopping) return;
    stopping = true;
    event.preventDefault();
    const child = server;
    server = null;
    child.once('exit', () => app.quit());
    child.kill('SIGTERM');
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      app.quit();
    }, 3_000);
    force.unref();
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });

  app.on('will-quit', () => {
    serverLog?.end();
    serverLog = null;
  });

  app.on('activate', () => {
    if (appUrl !== '') createWindow();
  });

  void app.whenReady().then(async () => {
    setMenu();
    app.setAppUserModelId('com.deemixguiweb.desktop');
    try {
      appUrl = await startServer();
      createWindow();
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  });
}

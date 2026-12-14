/**
 * Build the bundle of tools that the desktop app carries: deemix with its own
 * Python interpreter, and a static ffmpeg.
 *
 * The result goes to apps/desktop/runtime and electron-builder copies it into
 * the app as resources/runtime. A user then installs the app and downloads
 * music with no Python, pip or ffmpeg on the machine.
 *
 * The build runs on the machine it targets, because PyInstaller cannot cross
 * compile. Build the Windows installer on Windows and the macOS image on macOS.
 *
 * Usage:
 *   node scripts/build-runtime.mjs
 *   node scripts/build-runtime.mjs --ffmpeg win32-x64 darwin-arm64
 *
 * `--ffmpeg` only downloads ffmpeg for the listed targets into .cache. It is a
 * way to check the download sources of the other systems.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(packageDir, '.cache');
const runtimeDir = path.join(packageDir, 'runtime');

/** Python that PyInstaller puts inside the deemix bundle. */
const PYTHON = { version: '3.12.16', tag: '20261211' };
const DEEMIX_VERSION = '3.6.6';
const PYINSTALLER_VERSION = '6.22.3';

/** Python-build-standalone names each system in its own way. */
const PYTHON_TRIPLES = {
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
};

/** Static ffmpeg builds, one row for each system the app ships on. */
const FFMPEG_SOURCES = {
  'win32-x64': {
    url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
    file: 'ffmpeg-release-essentials.zip',
    binary: 'ffmpeg.exe',
    source: 'gyan.dev',
  },
  'win32-arm64': {
    url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-winarm64-gpl.zip',
    file: 'ffmpeg-winarm64-gpl.zip',
    binary: 'ffmpeg.exe',
    source: 'BtbN FFmpeg-Builds',
  },
  'darwin-arm64': {
    url: 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/snapshot/ffmpeg.zip',
    file: 'ffmpeg-macos-arm64.zip',
    binary: 'ffmpeg',
    source: 'ffmpeg.martin-riedl.de',
  },
  'darwin-x64': {
    url: 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/snapshot/ffmpeg.zip',
    file: 'ffmpeg-macos-amd64.zip',
    binary: 'ffmpeg',
    source: 'ffmpeg.martin-riedl.de',
  },
  'linux-x64': {
    url: 'https://ffmpeg.martin-riedl.de/redirect/latest/linux/amd64/release/ffmpeg.zip',
    file: 'ffmpeg-linux-amd64.zip',
    binary: 'ffmpeg',
    source: 'ffmpeg.martin-riedl.de',
  },
  'linux-arm64': {
    url: 'https://ffmpeg.martin-riedl.de/redirect/latest/linux/arm64/release/ffmpeg.zip',
    file: 'ffmpeg-linux-arm64.zip',
    binary: 'ffmpeg',
    source: 'ffmpeg.martin-riedl.de',
  },
};

/** Runs deemix's own entry point, also after PyInstaller renames the program. */
const DEEMIX_ENTRY = `import sys

from deemix.__main__ import download

if __name__ == '__main__':
    sys.argv[0] = sys.argv[0].removesuffix('.exe')
    sys.exit(download())
`;

function targetKey(platform, arch) {
  return `${platform}-${arch}`;
}

function hostKey() {
  return targetKey(process.platform, process.arch);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw new Error(`Cannot run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} stopped with exit code ${result.status}`);
  }
  return result;
}

async function download(url, file) {
  if (existsSync(file) && statSync(file).size > 0) {
    console.log(`[runtime] cached ${path.basename(file)}`);
    return file;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  console.log(`[runtime] download ${url}`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || response.body === null) {
    throw new Error(`Cannot download ${url}: HTTP ${response.status}`);
  }
  const part = `${file}.part`;
  await pipeline(Readable.fromWeb(response.body), createWriteStream(part));
  renameSync(part, file);
  console.log(`[runtime] saved ${path.basename(file)} (${megabytes(file)} MB)`);
  return file;
}

/** Unpacks tar and zip archives. macOS and Windows tar read both. */
function unpack(archive, destDir) {
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  const attempts =
    process.platform === 'win32'
      ? [
          ['tar', ['-xf', archive, '-C', destDir]],
          [
            'powershell',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${destDir}' -Force`,
            ],
          ],
        ]
      : [
          ['tar', ['-xf', archive, '-C', destDir]],
          ['unzip', ['-q', '-o', archive, '-d', destDir]],
        ];
  for (const [command, args] of attempts) {
    try {
      run(command, args, { stdio: 'ignore' });
      return;
    } catch {
      // Try the next tool. A missing tool is not an error while one is left.
    }
  }
  throw new Error(`Cannot unpack ${archive}. Install tar or unzip and try again.`);
}

function findFile(root, name) {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name === name) {
      return path.join(entry.parentPath, entry.name);
    }
  }
  return null;
}

function megabytes(file) {
  return (statSync(file).size / (1024 * 1024)).toFixed(1);
}

/** Total size of a folder, so the summary tells the real cost in the installer. */
function folderMegabytes(dir) {
  let bytes = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) bytes += statSync(path.join(entry.parentPath, entry.name)).size;
  }
  return (bytes / (1024 * 1024)).toFixed(0);
}

async function downloadFfmpeg(key, destBinDir) {
  const source = FFMPEG_SOURCES[key];
  if (source === undefined) {
    throw new Error(`No ffmpeg build is set up for ${key}. Known: ${Object.keys(FFMPEG_SOURCES).join(', ')}`);
  }
  const archive = await download(source.url, path.join(cacheDir, 'downloads', source.file));
  const unpacked = path.join(cacheDir, 'unpacked', key);
  unpack(archive, unpacked);
  const found = findFile(unpacked, source.binary);
  if (found === null) throw new Error(`The ${key} ffmpeg archive has no ${source.binary}.`);
  mkdirSync(destBinDir, { recursive: true });
  const target = path.join(destBinDir, source.binary);
  copyFileSync(found, target);
  if (process.platform !== 'win32') chmodSync(target, 0o755);
  return { key, source: source.source, url: source.url, binary: source.binary, bytes: statSync(target).size };
}

/** The standalone Python that runs pip and PyInstaller on this machine. */
async function hostPython(key) {
  const triple = PYTHON_TRIPLES[key];
  if (triple === undefined) throw new Error(`This platform (${key}) is not supported.`);
  const name = `cpython-${PYTHON.version}+${PYTHON.tag}-${triple}-install_only.tar.gz`;
  const url = `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON.tag}/${name.replace('+', '%2B')}`;
  const archive = await download(url, path.join(cacheDir, 'downloads', name));
  const root = path.join(cacheDir, 'python', `${PYTHON.version}-${triple}`);
  const python =
    process.platform === 'win32' ? path.join(root, 'python', 'python.exe') : path.join(root, 'python', 'bin', 'python3');
  if (!existsSync(python)) unpack(archive, root);
  if (!existsSync(python)) throw new Error(`The Python archive has no interpreter at ${python}.`);
  return python;
}

function venvPath() {
  return process.platform === 'win32'
    ? path.join(cacheDir, 'venv', 'Scripts', 'python.exe')
    : path.join(cacheDir, 'venv', 'bin', 'python');
}

/** A venv from an older Python cannot be reused, so check that it still runs. */
function venvWorks(python) {
  if (!existsSync(python)) return false;
  const check = spawnSync(python, ['-m', 'pip', '--version'], { stdio: 'ignore' });
  return check.status === 0;
}

async function buildDeemix(key) {
  const python = await hostPython(key);
  const venv = venvPath();
  if (!venvWorks(venv)) {
    rmSync(path.join(cacheDir, 'venv'), { recursive: true, force: true });
    run(python, ['-m', 'venv', path.join(cacheDir, 'venv')]);
  }

  const stampFile = path.join(cacheDir, 'venv', '.runtime-versions');
  const stamp = `${DEEMIX_VERSION} ${PYINSTALLER_VERSION}`;
  const current = existsSync(stampFile) ? readFileSync(stampFile, 'utf8') : '';
  if (current.trim() !== stamp) {
    run(venv, [
      '-m',
      'pip',
      'install',
      '--disable-pip-version-check',
      '--no-input',
      `deemix==${DEEMIX_VERSION}`,
      `pyinstaller==${PYINSTALLER_VERSION}`,
    ]);
    writeFileSync(stampFile, `${stamp}\n`);
  }

  const work = path.join(cacheDir, 'pyinstaller');
  const entry = path.join(work, 'deemix-entry.py');
  mkdirSync(work, { recursive: true });
  writeFileSync(entry, DEEMIX_ENTRY);

  const dist = path.join(work, 'dist');
  rmSync(path.join(dist, 'deemix'), { recursive: true, force: true });
  run(venv, [
    '-m',
    'PyInstaller',
    '--noconfirm',
    '--onedir',
    '--console',
    '--name',
    'deemix',
    '--distpath',
    dist,
    '--workpath',
    path.join(work, 'build'),
    '--specpath',
    work,
    entry,
  ]);

  const built = path.join(dist, 'deemix');
  if (!existsSync(built)) throw new Error(`PyInstaller did not write ${built}.`);
  rmSync(path.join(runtimeDir, 'deemix'), { recursive: true, force: true });
  cpSync(built, path.join(runtimeDir, 'deemix'), { recursive: true });

  const exe = process.platform === 'win32' ? 'deemix.exe' : 'deemix';
  return path.join(runtimeDir, 'deemix', exe);
}

/** Asks a program for its first line of output, so a broken build fails here. */
function firstLine(program, args) {
  const result = spawnSync(program, args, { encoding: 'utf8' });
  if (result.error) throw new Error(`Cannot run ${program}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${program} ${args.join(' ')} stopped with exit code ${result.status}`);
  }
  return `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n')[0].trim();
}

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === '--ffmpeg') {
    if (args.length < 2) throw new Error('Name at least one target, for example win32-x64.');
    for (const key of args.slice(1)) {
      const info = await downloadFfmpeg(key, path.join(cacheDir, 'ffmpeg-check', key));
      console.log(`[runtime] ${key}: ${info.binary} ${(info.bytes / (1024 * 1024)).toFixed(1)} MB from ${info.source}`);
    }
    return;
  }

  const key = hostKey();
  if (PYTHON_TRIPLES[key] === undefined) {
    throw new Error(`This platform (${key}) is not supported. Build on Windows, macOS or Linux.`);
  }

  console.log(`[runtime] build the tools for ${key}`);
  const deemix = await buildDeemix(key);
  const ffmpeg = await downloadFfmpeg(key, path.join(runtimeDir, 'bin'));
  const ffmpegBin = path.join(runtimeDir, 'bin', ffmpeg.binary);

  const deemixLine = firstLine(deemix, ['--help']);
  const ffmpegLine = firstLine(ffmpegBin, ['-version']);

  writeFileSync(
    path.join(runtimeDir, 'runtime.json'),
    `${JSON.stringify(
      {
        platform: process.platform,
        arch: process.arch,
        python: `${PYTHON.version} (python-build-standalone ${PYTHON.tag})`,
        deemix: DEEMIX_VERSION,
        pyinstaller: PYINSTALLER_VERSION,
        ffmpeg: { version: ffmpegLine, source: ffmpeg.source, url: ffmpeg.url },
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );

  console.log(`[runtime] deemix: ${deemixLine}`);
  console.log(`[runtime] ffmpeg: ${ffmpegLine}`);
  console.log(`[runtime] ready in ${path.relative(packageDir, runtimeDir)} (${folderMegabytes(runtimeDir)} MB in all)`);
}

await main();

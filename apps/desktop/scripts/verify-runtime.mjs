/**
 * Check the bundled tools inside a built app: deemix must start with its own
 * Python, and ffmpeg must start, with no help from the system.
 *
 * The desktop installer workflow runs this on the files that it keeps as
 * artifacts, after the Windows install and from the mounted macOS image.
 *
 * Usage:
 *   node scripts/verify-runtime.mjs release/win-unpacked/resources/runtime
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const win = process.platform === 'win32';

/** An empty environment, so no system Python or ffmpeg can hide a broken bundle. */
function cleanEnv() {
  const env = win ? { ...process.env } : {};
  for (const key of Object.keys(env)) {
    if (['PATH', 'PYTHONHOME', 'PYTHONPATH'].includes(key.toUpperCase())) delete env[key];
  }
  return env;
}

function firstOutput(program, args) {
  if (!existsSync(program)) throw new Error(`there is no ${program}`);
  const result = spawnSync(program, args, { encoding: 'utf8', env: cleanEnv() });
  if (result.error) throw new Error(`cannot run ${program}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${path.basename(program)} stopped with exit code ${result.status}`);
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== '');
  return line ?? '';
}

const dir = process.argv[2];
if (dir === undefined) {
  console.error('Give the runtime folder, for example runtime.');
  process.exit(2);
}

try {
  const runtime = path.resolve(dir);
  const deemix = path.join(runtime, 'deemix', win ? 'deemix.exe' : 'deemix');
  const ffmpeg = path.join(runtime, 'bin', win ? 'ffmpeg.exe' : 'ffmpeg');

  console.log(`deemix: ${firstOutput(deemix, ['--help'])}`);
  console.log(`ffmpeg: ${firstOutput(ffmpeg, ['-version'])}`);

  const infoFile = path.join(runtime, 'runtime.json');
  if (existsSync(infoFile)) {
    const info = JSON.parse(readFileSync(infoFile, 'utf8'));
    if (info.platform !== process.platform || info.arch !== process.arch) {
      throw new Error(`the runtime is for ${info.platform}-${info.arch}, not for ${process.platform}-${process.arch}`);
    }
    console.log(`runtime: python ${info.python}, deemix ${info.deemix}, ${info.ffmpeg?.version ?? 'ffmpeg'}`);
  }

  console.log('The bundled tools run.');
} catch (error) {
  console.error(`[verify] ${error.message}`);
  process.exit(1);
}

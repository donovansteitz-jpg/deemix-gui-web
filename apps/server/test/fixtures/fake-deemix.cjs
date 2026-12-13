#!/usr/bin/env node
/* A stand-in for the deemix CLI. It prints the same lines and writes one fake song. */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const pathIndex = args.indexOf('--path');
const downloadDir = pathIndex === -1 ? process.cwd() : args[pathIndex + 1];
const url = args[args.length - 1] ?? '';

// This link makes deemix claim success without writing a file, like a track that is
// not available for the account.
if (url.endsWith('/empty')) {
  console.log('[track_1_1] Finished downloading');
  process.exit(0);
}

// A track deemix says it already has. This must stay a success, as before.
if (url.endsWith('/already')) {
  console.log('[track_1_1] Track already downloaded.');
  process.exit(0);
}

fs.mkdirSync(downloadDir, { recursive: true });
fs.writeFileSync(path.join(downloadDir, 'Fake Song.mp3'), 'not real audio');
console.log('[track_2_2] Completed download of Fake Song.mp3');
console.log('[track_2_2] Finished downloading');

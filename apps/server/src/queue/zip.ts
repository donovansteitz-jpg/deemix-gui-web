import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import type { Response } from 'express';

const LOCAL_SIGNATURE = 0x04034b50;
const DESCRIPTOR_SIGNATURE = 0x08074b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
/** Bit 3: the checksum and the sizes follow the file data. */
const DESCRIPTOR_FLAG = 0x0008;
const STORED = 0;
/** 1980-01-01, the first date the format can hold. */
const DOS_DATE = 0x21;
/** The size fields are 32-bit, so one archive must stay below 4 GiB. */
const MAX_BYTES = 0xffffffff;

interface Entry {
  file: string;
  name: Buffer;
  size: number;
}

interface DirectoryEntry {
  name: Buffer;
  crc: number;
  size: number;
  offset: number;
}

export class ArchiveError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'ArchiveError';
  }
}

function localHeader(name: Buffer): Buffer {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_SIGNATURE, 0);
  header.writeUInt16LE(20, 4); // Version needed.
  header.writeUInt16LE(DESCRIPTOR_FLAG, 6);
  header.writeUInt16LE(STORED, 8);
  header.writeUInt16LE(DOS_DATE, 12); // Date.
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name]);
}

function descriptor(crc: number, size: number): Buffer {
  const buffer = Buffer.alloc(16);
  buffer.writeUInt32LE(DESCRIPTOR_SIGNATURE, 0);
  buffer.writeUInt32LE(crc, 4);
  buffer.writeUInt32LE(size, 8);
  buffer.writeUInt32LE(size, 12);
  return buffer;
}

function centralHeader(entry: DirectoryEntry): Buffer {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_SIGNATURE, 0);
  header.writeUInt16LE(20, 4); // Version made by.
  header.writeUInt16LE(20, 6); // Version needed.
  header.writeUInt16LE(DESCRIPTOR_FLAG, 8);
  header.writeUInt16LE(STORED, 10);
  header.writeUInt16LE(DOS_DATE, 14); // Date.
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.size, 20);
  header.writeUInt32LE(entry.size, 24);
  header.writeUInt16LE(entry.name.length, 28);
  header.writeUInt32LE(entry.offset, 42);
  return Buffer.concat([header, entry.name]);
}

function endRecord(count: number, size: number, offset: number): Buffer {
  const record = Buffer.alloc(22);
  record.writeUInt32LE(END_SIGNATURE, 0);
  record.writeUInt16LE(count, 8);
  record.writeUInt16LE(count, 10);
  record.writeUInt32LE(size, 12);
  record.writeUInt32LE(offset, 16);
  return record;
}

/** Yield the archive as it is read from disk, so big albums do not fill memory. */
async function* archiveChunks(entries: Entry[]): AsyncGenerator<Buffer> {
  const directory: DirectoryEntry[] = [];
  let offset = 0;

  for (const entry of entries) {
    const header = localHeader(entry.name);
    const item: DirectoryEntry = { name: entry.name, crc: 0, size: 0, offset };
    directory.push(item);
    yield header;
    offset += header.length;

    let crc = 0;
    let size = 0;
    for await (const chunk of createReadStream(entry.file)) {
      const data = chunk as Buffer;
      crc = crc32(data, crc);
      size += data.length;
      offset += data.length;
      yield data;
    }

    const end = descriptor(crc, size);
    item.crc = crc;
    item.size = size;
    offset += end.length;
    yield end;
  }

  const directoryOffset = offset;
  for (const item of directory) {
    const header = centralHeader(item);
    offset += header.length;
    yield header;
  }
  yield endRecord(directory.length, offset - directoryOffset, directoryOffset);
}

/** Send the given files as one ZIP, so the browser saves them with one action. */
export async function sendZip(
  res: Response,
  root: string,
  files: string[],
  name: string,
): Promise<void> {
  const entries: Entry[] = [];
  let total = 0;
  for (const file of files) {
    const stats = await fs.stat(file).catch(() => null);
    if (stats === null || !stats.isFile()) continue;
    const relative = path.relative(root, file).split(path.sep).join('/');
    entries.push({ file, name: Buffer.from(relative, 'utf8'), size: stats.size });
    total += stats.size;
  }

  if (entries.length === 0) {
    throw new ArchiveError('The saved files are gone. Check the download folder in settings.', 404);
  }
  if (total > MAX_BYTES) {
    throw new ArchiveError(
      'The files are too big to send as one ZIP. Copy them from the download folder instead.',
      413,
    );
  }

  const length =
    entries.reduce((sum, entry) => sum + 30 + entry.name.length + entry.size + 16, 0) +
    entries.reduce((sum, entry) => sum + 46 + entry.name.length, 0) +
    22;

  res.attachment(name);
  res.setHeader('Content-Length', String(length));

  try {
    await pipeline(Readable.from(archiveChunks(entries)), res);
  } catch (error) {
    // The response has started, so the error handler cannot send a message.
    if ((error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.error('[zip]', error);
    }
    res.destroy();
  }
}

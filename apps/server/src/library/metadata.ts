import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

/** Tags we can read from MP3 (ID3v2) and FLAC files. Every field is optional. */
export interface AudioTags {
  title?: string;
  artist?: string;
  album?: string;
  trackNumber?: number;
  year?: string;
  /** Seconds. Zero when the file does not tell us. */
  duration: number;
}

export interface CoverPicture {
  mime: string;
  data: Buffer;
}

export interface ParsedAudio {
  tags: AudioTags;
  picture: CoverPicture | null;
}

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.flac', '.m4a', '.mp4', '.ogg', '.oga', '.opus', '.wav']);

/** Enough for the tags, the cover art and a few audio frames. */
const MAX_HEAD_BYTES = 16 * 1024 * 1024;

const MPEG1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

function syncsafe(buffer: Buffer, at: number): number {
  return (
    ((buffer[at] ?? 0) & 0x7f) * 0x200000 +
    ((buffer[at + 1] ?? 0) & 0x7f) * 0x4000 +
    ((buffer[at + 2] ?? 0) & 0x7f) * 0x80 +
    ((buffer[at + 3] ?? 0) & 0x7f)
  );
}

function decodeUtf16(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buffer.toString('utf16le');
}

/** Read one ID3 text frame body, which starts with an encoding byte. */
function decodeTextFrame(buffer: Buffer): string {
  if (buffer.length <= 1) return '';
  const encoding = buffer[0];
  const body = buffer.subarray(1);
  let text: string;
  switch (encoding) {
    case 1:
      text = decodeUtf16(body);
      break;
    case 2: {
      const swapped = Buffer.from(body);
      if (swapped.length % 2 === 1) return '';
      swapped.swap16();
      text = swapped.toString('utf16le');
      break;
    }
    case 3:
      text = body.toString('utf8');
      break;
    default:
      text = body.toString('latin1');
  }
  // Some tags hold a list separated by null bytes. Keep the first value.
  const cut = text.split('\u0000')[0] ?? text;
  return cut.trim();
}

function parseApic(data: Buffer): CoverPicture | null {
  if (data.length < 4) return null;
  const encoding = data[0] ?? 0;
  let position = 1;

  const mimeEnd = data.indexOf(0, position);
  if (mimeEnd < 0) return null;
  const mime = data.toString('latin1', position, mimeEnd).toLowerCase();
  position = mimeEnd + 1;

  position += 1; // Picture type.
  if (position >= data.length) return null;

  if (encoding === 1 || encoding === 2) {
    while (position + 1 < data.length && !(data[position] === 0 && data[position + 1] === 0)) {
      position += 2;
    }
    position += 2;
  } else {
    const end = data.indexOf(0, position);
    if (end < 0) return null;
    position = end + 1;
  }

  const image = data.subarray(position);
  if (image.length < 100) return null;
  const type = mime.includes('png')
    ? 'image/png'
    : mime.includes('webp')
      ? 'image/webp'
      : 'image/jpeg';
  return { mime: type, data: Buffer.from(image) };
}

function parseTrackNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const first = Number.parseInt(value.split('/')[0] ?? '', 10);
  return Number.isFinite(first) && first > 0 ? first : undefined;
}

/** Walk an ID3v2.3 or ID3v2.4 tag. Returns the byte offset where the audio starts. */
function readId3(
  buffer: Buffer,
  tags: AudioTags,
  picture: { value: CoverPicture | null },
): number {
  if (buffer.length < 10 || buffer.toString('latin1', 0, 3) !== 'ID3') return 0;
  const version = buffer[3] ?? 0;
  const flags = buffer[5] ?? 0;
  const tagSize = syncsafe(buffer, 6);
  let position = 10;

  if ((flags & 0x40) !== 0) {
    if (version === 4) position += syncsafe(buffer, position);
    else position += buffer.readUInt32BE(position) + 4;
  }

  const limit = Math.min(10 + tagSize, buffer.length);
  while (position + 10 <= limit) {
    const id = buffer.toString('latin1', position, position + 4);
    if (id === '\u0000\u0000\u0000\u0000' || !/^[A-Z0-9]{4}$/.test(id)) break;
    const size =
      version === 4 ? syncsafe(buffer, position + 4) : buffer.readUInt32BE(position + 4);
    const start = position + 10;
    if (size <= 0 || start + size > limit) break;
    const body = buffer.subarray(start, start + size);

    if (id === 'TIT2') tags.title = decodeTextFrame(body) || undefined;
    else if (id === 'TPE1') tags.artist = decodeTextFrame(body) || undefined;
    else if (id === 'TALB') tags.album = decodeTextFrame(body) || undefined;
    else if (id === 'TRCK') tags.trackNumber = parseTrackNumber(decodeTextFrame(body));
    else if (id === 'TYER' || id === 'TDRC') tags.year = decodeTextFrame(body).slice(0, 4) || undefined;
    else if ((id === 'APIC' || id === 'PIC') && picture.value === null) {
      picture.value = parseApic(body);
    }

    position = start + size;
  }

  return 10 + tagSize;
}

/** Estimate the length from the first MPEG audio frame. Good enough for CBR files. */
function mp3Duration(buffer: Buffer, audioStart: number, fileSize: number): number {
  for (let index = audioStart; index + 4 <= buffer.length; index += 1) {
    if (buffer[index] !== 0xff || ((buffer[index + 1] ?? 0) & 0xe0) !== 0xe0) continue;
    const second = buffer[index + 1] ?? 0;
    const third = buffer[index + 2] ?? 0;
    const version = (second >> 3) & 0x03;
    const layer = (second >> 1) & 0x03;
    const bitrateIndex = (third >> 4) & 0x0f;
    const sampleRateIndex = (third >> 2) & 0x03;
    if (layer !== 1 || sampleRateIndex === 3) continue;
    const table = version === 3 ? MPEG1_BITRATES : MPEG2_BITRATES;
    const bitrate = (table[bitrateIndex] ?? 0) * 1000;
    if (bitrate === 0) continue;
    const bytes = fileSize - audioStart;
    return bytes > 0 ? Math.round((bytes * 8) / bitrate) : 0;
  }
  return 0;
}

function parseVorbisComment(block: Buffer, tags: AudioTags): void {
  let position = 0;
  if (block.length < 8) return;
  const vendorLength = block.readUInt32LE(position);
  position += 4 + vendorLength;
  if (position + 4 > block.length) return;
  const count = block.readUInt32LE(position);
  position += 4;

  for (let index = 0; index < count && position + 4 <= block.length; index += 1) {
    const length = block.readUInt32LE(position);
    position += 4;
    if (length === 0 || position + length > block.length) break;
    const entry = block.toString('utf8', position, position + length);
    position += length;
    const split = entry.indexOf('=');
    if (split < 0) continue;
    const key = entry.slice(0, split).toUpperCase();
    const value = entry.slice(split + 1).trim();
    if (value === '') continue;
    if (key === 'TITLE') tags.title = value;
    else if (key === 'ARTIST') tags.artist = value;
    else if (key === 'ALBUM') tags.album = value;
    else if (key === 'TRACKNUMBER') tags.trackNumber = parseTrackNumber(value);
    else if (key === 'DATE' || key === 'YEAR') tags.year = value.slice(0, 4);
  }
}

function parseFlacPicture(block: Buffer): CoverPicture | null {
  try {
    let position = 0;
    position += 4; // Picture type.
    const mimeLength = block.readUInt32BE(position);
    position += 4;
    const mime = block.toString('latin1', position, position + mimeLength).toLowerCase();
    position += mimeLength;
    const descriptionLength = block.readUInt32BE(position);
    position += 4 + descriptionLength;
    position += 16; // Width, height, depth, colours.
    const dataLength = block.readUInt32BE(position);
    position += 4;
    if (position + dataLength > block.length || dataLength < 100) return null;
    const type = mime.includes('png')
      ? 'image/png'
      : mime.includes('webp')
        ? 'image/webp'
        : 'image/jpeg';
    return { mime: type, data: Buffer.from(block.subarray(position, position + dataLength)) };
  } catch {
    return null;
  }
}

function readFlac(buffer: Buffer, tags: AudioTags): CoverPicture | null {
  if (buffer.length < 4 || buffer.toString('latin1', 0, 4) !== 'fLaC') return null;
  let position = 4;
  let picture: CoverPicture | null = null;

  while (position + 4 <= buffer.length) {
    const header = buffer[position] ?? 0;
    const last = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const size = buffer.readUIntBE(position + 1, 3);
    const start = position + 4;
    if (size <= 0 || start + size > buffer.length) break;
    const block = buffer.subarray(start, start + size);

    if (type === 0 && block.length >= 18) {
      const packed = block.readBigUInt64BE(10);
      const sampleRate = Number(packed >> 44n);
      const totalSamples = Number(packed & 0xfffffffffn);
      if (sampleRate > 0 && totalSamples > 0) tags.duration = Math.round(totalSamples / sampleRate);
    } else if (type === 4) {
      parseVorbisComment(block, tags);
    } else if (type === 6 && picture === null) {
      picture = parseFlacPicture(block);
    }

    position = start + size;
    if (last) break;
  }

  return picture;
}

export function tagsFromPath(file: string): AudioTags {
  const base = path.basename(file, path.extname(file));
  const parent = path.basename(path.dirname(file));
  const tags: AudioTags = { duration: 0 };

  let rest = base;
  const numbered = /^(\d{1,3})\s*[-._ ]\s*(.+)$/.exec(base);
  if (numbered?.[1] && numbered[2]) {
    tags.trackNumber = Number.parseInt(numbered[1], 10);
    rest = numbered[2];
  }

  const split = rest.indexOf(' - ');
  if (split > 0) {
    tags.artist = rest.slice(0, split).trim();
    tags.title = rest.slice(split + 3).trim();
  } else {
    tags.title = rest.trim();
  }

  if (parent !== '' && parent !== '.' && parent !== path.sep) {
    const parentSplit = parent.indexOf(' - ');
    if (parentSplit > 0) {
      tags.album = parent.slice(parentSplit + 3).trim();
      tags.artist ??= parent.slice(0, parentSplit).trim();
    } else {
      tags.album = parent;
    }
  }

  return tags;
}

/** Read the tags and the first cover picture from one audio file. */
export async function readAudioFile(file: string, withPicture: boolean): Promise<ParsedAudio> {
  const tags: AudioTags = { duration: 0 };
  const picture = { value: null as CoverPicture | null };

  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(file, 'r');
    const stats = await handle.stat();
    const length = Math.min(stats.size, MAX_HEAD_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);

    if (buffer.subarray(0, 4).toString('latin1') === 'fLaC') {
      picture.value = readFlac(buffer, tags);
    } else {
      const audioStart = readId3(buffer, tags, picture);
      tags.duration = mp3Duration(buffer, audioStart, stats.size);
    }
  } catch {
    // An unreadable file still shows up, using the name from the path.
  } finally {
    await handle?.close().catch(() => undefined);
  }

  if (!withPicture) picture.value = null;
  return { tags, picture: picture.value };
}

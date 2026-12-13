import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { AppSettings } from './config/store.js';

/** Name of the cookie that proves the browser typed the access password. */
export const ACCESS_COOKIE = 'dmx_access';
/** The cookie lasts 30 days. */
export const ACCESS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Options for the access cookie. */
export const ACCESS_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax' as const,
  path: '/',
  maxAge: ACCESS_MAX_AGE_MS,
};

/** Hash a password with scrypt and a random salt. The stored text is `scrypt:salt:hash`. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

/** Check a password against a stored hash in constant time. */
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split(':');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length === 0 || expected.length === 0) return false;
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

/** Value of the access cookie. It is derived from the server secret, so it holds no password. */
export function accessToken(secret: string): string {
  return createHmac('sha256', secret).update('deemix-gui-web access').digest('base64url');
}

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

const IPV4_MAPPED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/;
const ADDRESS_TEXT = /^[0-9a-fA-F:.]+$/;

function cleanAddress(value: string): string {
  const text = value.trim();
  const mapped = IPV4_MAPPED.exec(text);
  return mapped?.[1] ?? text;
}

function isLoopbackAddress(address: string): boolean {
  return address === '127.0.0.1' || address === '::1';
}

/**
 * Address of the browser. The Vite dev server adds the real client address in
 * `x-deemix-peer`, because its own connection to the API always comes from this machine.
 * Only this machine may set that header; a request from elsewhere cannot use it.
 */
export function clientAddress(req: Request): string {
  const peer = cleanAddress(req.socket.remoteAddress ?? '');
  if (!isLoopbackAddress(peer)) return peer;

  const forwarded = req.headers['x-deemix-peer'];
  if (typeof forwarded !== 'string') return peer;

  const first = forwarded.split(',')[0]?.trim() ?? '';
  if (first === '' || !ADDRESS_TEXT.test(first)) return peer;
  return cleanAddress(first);
}

/** True for a browser on the same machine. That client never needs the password. */
export function isLoopback(req: Request): boolean {
  return isLoopbackAddress(clientAddress(req));
}

/**
 * The access password is off by default. While it is off, every device may use the app.
 * While it is on, this machine always gets in, and another device needs the cookie.
 */
export function isUnlocked(
  req: Request,
  settings: Pick<AppSettings, 'accessPasswordHash' | 'sessionSecret'>,
): boolean {
  if (settings.accessPasswordHash === '') return true;
  if (isLoopback(req)) return true;
  if (settings.sessionSecret === '') return false;
  const token = cookieValue(req, ACCESS_COOKIE);
  if (token === null) return false;
  const actual = Buffer.from(token);
  const expected = Buffer.from(accessToken(settings.sessionSecret));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

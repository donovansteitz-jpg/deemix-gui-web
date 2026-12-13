export type DeezerKind = 'track' | 'album' | 'playlist' | 'artist';

export interface DeezerLink {
  kind: DeezerKind;
  id: number;
}

const KINDS: DeezerKind[] = ['track', 'album', 'playlist', 'artist'];

/** Find the kind and id inside a Deezer link, for example .../track/3135556. */
export function deezerLinkTarget(value: string): DeezerLink | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.hostname !== 'deezer.com' && !parsed.hostname.endsWith('.deezer.com')) return null;

  const parts = parsed.pathname.split('/').filter((part) => part !== '');
  for (let i = 0; i < parts.length - 1; i += 1) {
    const kind = parts[i];
    const rawId = parts[i + 1];
    if (!kind || !rawId) continue;
    if (!(KINDS as string[]).includes(kind)) continue;
    if (!/^\d{1,20}$/.test(rawId)) continue;
    return { kind: kind as DeezerKind, id: Number(rawId) };
  }
  return null;
}

export interface Skin {
  id: string;
  name: string;
  note: string;
  /** Colours used for the preview swatch: background, accent, second accent. */
  swatch: [string, string, string];
}

export const SKINS: Skin[] = [
  {
    id: 'midnight',
    name: 'Midnight',
    note: 'Violet on near black',
    swatch: ['#0b0b0d', '#b06cf7', '#8b3ee0'],
  },
  {
    id: 'ocean',
    name: 'Ocean',
    note: 'Blue and teal',
    swatch: ['#071118', '#38bdf8', '#0ea5e9'],
  },
  {
    id: 'sunset',
    name: 'Sunset',
    note: 'Amber and rose',
    swatch: ['#120b0b', '#fb923c', '#f43f5e'],
  },
  {
    id: 'forest',
    name: 'Forest',
    note: 'Green and lime',
    swatch: ['#08110d', '#34d399', '#10b981'],
  },
];

export const DEFAULT_SKIN = 'midnight';
const STORAGE_KEY = 'deemix-gui.skin';

export function isKnownSkin(id: string | null): boolean {
  return id !== null && SKINS.some((skin) => skin.id === id);
}

export function readSkin(): string {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isKnownSkin(stored) ? (stored as string) : DEFAULT_SKIN;
  } catch {
    return DEFAULT_SKIN;
  }
}

/** Writes the choice on <html>, so one rule set drives the whole app. */
export function applySkin(id: string): void {
  document.documentElement.dataset.skin = isKnownSkin(id) ? id : DEFAULT_SKIN;
}

export function storeSkin(id: string): void {
  applySkin(id);
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // The skin still applies for this visit when storage is blocked.
  }
}

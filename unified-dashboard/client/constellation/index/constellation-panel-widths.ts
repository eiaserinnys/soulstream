export const CONSTELLATION_LEFT_WIDTH_KEY = "soulstream-constellation-left-width";
export const CONSTELLATION_RIGHT_WIDTH_KEY = "soulstream-constellation-right-width";

function readStoredWidth(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null || raw.trim() === "") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredWidth(key: string, width: number): void {
  try {
    window.localStorage.setItem(key, String(Math.round(width)));
  } catch {
    return;
  }
}

export function readConstellationLeftWidth(): number | null {
  return readStoredWidth(CONSTELLATION_LEFT_WIDTH_KEY);
}

export function writeConstellationLeftWidth(width: number): void {
  writeStoredWidth(CONSTELLATION_LEFT_WIDTH_KEY, width);
}

export function readConstellationRightWidth(): number | null {
  return readStoredWidth(CONSTELLATION_RIGHT_WIDTH_KEY);
}

export function writeConstellationRightWidth(width: number): void {
  writeStoredWidth(CONSTELLATION_RIGHT_WIDTH_KEY, width);
}

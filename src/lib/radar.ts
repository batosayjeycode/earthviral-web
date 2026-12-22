/**
 * "My Countries" radar (PLAN T4.1): up to MAX_PINS countries a visitor pins, kept only in their
 * own localStorage (no account, nothing sent anywhere). The homepage shows each pinned
 * country's top live story. Pure helpers here; the DOM wiring is in PinButton.astro,
 * CountryDrawer.tsx and Radar.astro.
 */

export const RADAR_KEY = 'ev-radar';
export const MAX_PINS = 5;
/** Fired on window after a pin changes, so every pin button on the page stays in step. */
export const RADAR_EVENT = 'ev-radar-change';

/** Pinned codes from storage: valid ISO codes only, no repeats, at most MAX_PINS. */
export function readPins(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const codes = v.filter((c): c is string => typeof c === 'string' && /^[A-Z]{2}$/.test(c));
    return [...new Set(codes)].slice(0, MAX_PINS);
  } catch {
    return [];
  }
}

/** Pin or unpin `code`. Pinning when MAX_PINS are pinned changes nothing (`full`). */
export function togglePin(
  pins: readonly string[],
  code: string,
): { pins: string[]; pinned: boolean; full: boolean } {
  if (pins.includes(code))
    return { pins: pins.filter((c) => c !== code), pinned: false, full: false };
  if (pins.length >= MAX_PINS) return { pins: [...pins], pinned: false, full: true };
  return { pins: [...pins, code], pinned: true, full: false };
}

export function loadPins(): string[] {
  try {
    return readPins(localStorage.getItem(RADAR_KEY));
  } catch {
    return [];
  }
}

/** Toggle and save; returns the outcome (storage blocked → nothing changes). */
export function savePinToggle(code: string): ReturnType<typeof togglePin> {
  const result = togglePin(loadPins(), code);
  try {
    if (!result.full) localStorage.setItem(RADAR_KEY, JSON.stringify(result.pins));
  } catch {
    return { pins: loadPins(), pinned: false, full: false };
  }
  window.dispatchEvent(new CustomEvent(RADAR_EVENT));
  return result;
}

export const pinLabel = (pinned: boolean, full: boolean) =>
  pinned
    ? 'Pinned to your radar'
    : full
      ? `Radar full (${MAX_PINS} countries)`
      : 'Pin to your radar';

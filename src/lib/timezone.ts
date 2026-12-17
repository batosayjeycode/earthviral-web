/**
 * Displayed times follow the reader's own clock (the browser's time zone). The static HTML is
 * rendered in Indonesia time (WIB, the launch market and what crawlers and no-JS readers get);
 * an inline script at the end of BaseLayout rewrites every `<time data-tz>` in the browser. Keep its
 * copy of these formatters in step with this file and lib/format.ts.
 */

export const DEFAULT_TIME_ZONE = 'Asia/Jakarta';

/**
 * Zones shown by their familiar local name instead of an offset: Indonesian readers know
 * WIB/WITA/WIT; "UTC+7" is less familiar there. Everyone else sees the UTC offset.
 */
export const ZONE_NAMES: Record<string, string> = {
  'Asia/Jakarta': 'WIB',
  'Asia/Pontianak': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Jayapura': 'WIT',
};

/** "WIB" for named zones, else the UTC offset at that instant ("UTC+9", "UTC-5"). */
export const zoneLabel = (isoString: string, timeZone: string): string =>
  ZONE_NAMES[timeZone] ?? utcOffsetLabel(isoString, timeZone);

/** "UTC+7", "UTC+5:30", "UTC-4", "UTC": the zone's offset at that instant. */
export function utcOffsetLabel(isoString: string, timeZone: string): string {
  const name =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(isoString))
      .find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /([+-])(\d{2}):(\d{2})/.exec(name);
  if (!m || (m[2] === '00' && m[3] === '00')) return 'UTC';
  return `UTC${m[1]}${Number(m[2])}${m[3] === '00' ? '' : `:${m[3]}`}`;
}

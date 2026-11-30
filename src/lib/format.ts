import { DEFAULT_TIME_ZONE, zoneLabel } from './timezone.ts';

/**
 * Times are rendered in Indonesia time (WIB). Wrap them in
 * `<time datetime={iso} data-tz="date|time|datetime|daytime">` so the browser re-renders them in the
 * reader's own time zone (see lib/timezone.ts).
 */

/** "Nov 6, 2026" in the given zone. */
export function formatDate(isoString: string, timeZone = DEFAULT_TIME_ZONE): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(isoString));
}

/** "00:00 WIB", "09:00 UTC+9" */
export function formatTime(isoString: string, timeZone = DEFAULT_TIME_ZONE): string {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(isoString));
  return `${time} ${zoneLabel(isoString, timeZone)}`;
}

/** "Nov 6, 2026 · 00:00 WIB" */
export function formatDateTime(isoString: string, timeZone = DEFAULT_TIME_ZONE): string {
  return `${formatDate(isoString, timeZone)} · ${formatTime(isoString, timeZone)}`;
}

/** Build-time relative label, e.g. "5h ago" relative to the batch timestamp. */
export function hoursBefore(isoString: string, referenceIso: string): string {
  const hours = Math.max(
    0,
    Math.round((Date.parse(referenceIso) - Date.parse(isoString)) / 3_600_000),
  );
  if (hours < 1) return 'just now';
  // "349h ago" is hard to read: from two days on, count days.
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

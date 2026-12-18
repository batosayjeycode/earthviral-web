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

/** "Dec 17, 18:18 WIB": day and time without the year, for recent timestamps. */
export function formatDayTime(isoString: string, timeZone = DEFAULT_TIME_ZONE): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(
    new Date(isoString),
  );
  return `${day}, ${formatTime(isoString, timeZone)}`;
}

/**
 * "just now", "12m ago", "7h ago", "3d ago" for an age in milliseconds.
 *
 * Only ever computed in the browser, against the reader's clock: a label computed at build time
 * stays frozen for the life of the deploy ("just now" hours later). Static HTML shows the
 * absolute time instead (`formatDayTime`), and the inline script at the end of BaseLayout
 * swaps in this label for every `<time data-relative>`. Keep that copy in step with this one.
 */
export function relativeAge(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  // "349h ago" is hard to read: from two days on, count days.
  return hours < 48 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/**
 * "3 viral topics", or "No stories in the last 48 h" for a country with nothing live: "0 topics"
 * next to a tracked country reads as a broken feed. Counts are live stories (VAS.activeWindowHours).
 */
export function liveTopicsLabel(count: number, adjective = ''): string {
  if (count === 0) return 'No stories in the last 48 h';
  return `${count} ${adjective ? `${adjective} ` : ''}${count === 1 ? 'topic' : 'topics'}`;
}

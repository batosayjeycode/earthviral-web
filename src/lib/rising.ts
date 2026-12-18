/**
 * "Rising now": stories that gained the most outlets since the previous batch.
 *
 * The batch stores `rising.newOutlets` (distinct outlets with new reports) and `rising.since`
 * (the previous batch time). It shows as a count, not a percentage: on real data most updates
 * are one new report, which made 1 → 2 sources "+100%" while a story going 16 → 30 showed
 * +88%. Counting from `since` keeps the label true however long after the batch it is read.
 */
import { formatTime } from './format.ts';
import { DEFAULT_TIME_ZONE } from './timezone.ts';
import { VAS } from './scoring.ts';
import { isFallbackSummary } from './summary.ts';
import type { ViralClusterStaticRecord } from './types.ts';
import { oneStoryPerEvent } from './globalTrending.ts';

/** Most stories in the homepage list (two rows on desktop); the telemetry bar counts the same list. */
export const RISING_LIMIT = 6;

export function isRising(c: ViralClusterStaticRecord): boolean {
  return (c.rising?.newOutlets ?? 0) >= VAS.risingMinOutlets && !isFallbackSummary(c);
}

/**
 * Rising stories, most new outlets first (then score), one per event (the same event rising in
 * several countries shows once; lib/globalTrending.ts), at most RISING_LIMIT. Cross-country
 * matches are computed on `all` (default: `clusters`).
 */
export function risingStories(
  clusters: ViralClusterStaticRecord[],
  all: readonly ViralClusterStaticRecord[] = clusters,
): ViralClusterStaticRecord[] {
  const ranked = clusters
    .filter(isRising)
    .sort(
      (a, b) =>
        b.rising!.newOutlets - a.rising!.newOutlets ||
        b.viralScore - a.viralScore ||
        a.id.localeCompare(b.id),
    );
  return oneStoryPerEvent(ranked, all).slice(0, RISING_LIMIT);
}

/**
 * The `data-tz` kind for the "since" time: "time" ("18:18 WIB"), or "daytime"
 * ("Nov 28, 18:18 WIB") when the previous batch was long before `referenceIso` (missed runs),
 * so the time can't be read as today's.
 */
export function risingSinceKind(since: string, referenceIso: string): 'time' | 'daytime' {
  return Date.parse(referenceIso) - Date.parse(since) < 20 * 3_600_000 ? 'time' : 'daytime';
}

/** The "since" label in WIB; render it as `<time data-tz={risingSinceKind(…)}>`. */
export function risingSinceLabel(since: string, referenceIso: string): string {
  const time = formatTime(since);
  if (risingSinceKind(since, referenceIso) === 'time') return time;
  const day = new Intl.DateTimeFormat('en-US', {
    timeZone: DEFAULT_TIME_ZONE,
    month: 'short',
    day: 'numeric',
  }).format(new Date(since));
  return `${day}, ${time}`;
}

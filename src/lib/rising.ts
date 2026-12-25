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
/**
 * Most stories from one country while others are rising: Indonesia has the most feeds, so its
 * updates gain outlets fastest (the list once read ID+4 US+4 GB+4 ID+3 RU+3 IN+3).
 */
export const RISING_MAX_PER_COUNTRY = 2;

export function isRising(c: ViralClusterStaticRecord): boolean {
  return (c.rising?.newOutlets ?? 0) >= VAS.risingMinOutlets && !isFallbackSummary(c);
}

/**
 * Rising stories, most new outlets first (then score), one per event (the same event rising in
 * several countries shows once; lib/globalTrending.ts), at most RISING_MAX_PER_COUNTRY per
 * country while others are rising, at most RISING_LIMIT. Cross-country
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
  const events = oneStoryPerEvent(ranked, all);
  const perCountry = new Map<string, number>();
  const picks = events.filter((c) => {
    const n = perCountry.get(c.countryCode) ?? 0;
    perCountry.set(c.countryCode, n + 1);
    return n < RISING_MAX_PER_COUNTRY;
  });
  // Too few other countries rising: the rest are filled in rank order rather than left empty.
  const fill = events.filter((c) => !picks.includes(c));
  return [...picks.slice(0, RISING_LIMIT), ...fill]
    .slice(0, RISING_LIMIT)
    .sort((a, b) => events.indexOf(a) - events.indexOf(b));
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

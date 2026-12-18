/**
 * Daily World Viral Digest — /digest/ and /digest/[yyyy-mm-dd]/.
 *
 * One page per WIB calendar day, built from the stories first detected that day and ranked by
 * Viral Activity Score. Days come and go with the story data: a day drops out once retention
 * has removed enough of its stories (see MIN_DIGEST_STORIES), and the 404 page points old
 * digest links back to /digest/.
 *
 * Pure helpers here; the cached loaders (getDigestDays, digestForStory) live in data.ts.
 */
import type { ViralClusterStaticRecord } from './types.ts';
import { countedSources } from './publisherPolicy.ts';
import { selectGlobalTrending } from './globalTrending.ts';

/** A day needs this many stories for a digest page; thinner days would be near-empty pages. */
export const MIN_DIGEST_STORIES = 10;
/** Stories in the ranked "Top viral stories" list. */
export const DIGEST_TOP = 10;
/**
 * From this day on, the Top 10 is balanced like the homepage's Trending (lib/globalTrending.ts:
 * at most 2 per country, one story per event); the rest of the day follows by score. Earlier
 * days keep their score ranking: their settled AI summaries (generateDigestSummaries.ts)
 * describe that Top 10. Later days are summarised from the balanced one, because the pipeline
 * ranks with this same function.
 */
export const BALANCED_DIGEST_FROM = '2026-12-19';

const WIB_OFFSET_MS = 7 * 3_600_000;

/** "2026-11-22": the WIB calendar day of an ISO timestamp. */
export const wibDay = (iso: string) =>
  new Date(Date.parse(iso) + WIB_OFFSET_MS).toISOString().slice(0, 10);

/** "November 22, 2026" for a "2026-11-22" day. */
export const formatDayLong = (day: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${day}T00:00:00Z`));

/** "Nov 22, 2026" for a "2026-11-22" day. */
export const formatDayShort = (day: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${day}T00:00:00Z`));

export const digestPath = (day: string) => `/digest/${day}/`;

export interface DigestDay {
  /** "2026-11-22" (WIB). */
  day: string;
  path: string;
  /** Stories first detected that day, highest score first. */
  stories: ViralClusterStaticRecord[];
  countryCount: number;
  /** Latest batch that updated any of the day's stories (sitemap lastmod). */
  lastmod: string;
}

export function buildDigestDays(clusters: ViralClusterStaticRecord[]): DigestDay[] {
  const byDay = new Map<string, ViralClusterStaticRecord[]>();
  for (const c of clusters) {
    const day = wibDay(c.firstDetectedAt);
    byDay.set(day, [...(byDay.get(day) ?? []), c]);
  }
  return [...byDay.entries()]
    .filter(([, stories]) => stories.length >= MIN_DIGEST_STORIES)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, stories]) => {
      const ranked = [...stories].sort(
        (a, b) =>
          b.viralScore - a.viralScore ||
          countedSources(b.sources).length - countedSources(a.sources).length ||
          a.id.localeCompare(b.id),
      );
      return {
        day,
        path: digestPath(day),
        stories: day >= BALANCED_DIGEST_FROM ? balancedTop(ranked, clusters) : ranked,
        countryCount: new Set(ranked.map((c) => c.countryCode)).size,
        lastmod: ranked
          .map((c) => c.lastUpdatedBatchAt)
          .sort()
          .at(-1)!,
      };
    });
}

/** The day's balanced Top DIGEST_TOP first, then its other stories in their ranked order. */
function balancedTop(
  ranked: ViralClusterStaticRecord[],
  all: readonly ViralClusterStaticRecord[],
): ViralClusterStaticRecord[] {
  const top = selectGlobalTrending(ranked, all, { size: DIGEST_TOP }).map((p) => p.story);
  const inTop = new Set(top);
  return [...top, ...ranked.filter((c) => !inTop.has(c))];
}

/** Days shown in full (top stories) on /digest/; older days are listed by month. */
export const DIGEST_RECENT_DAYS = 7;

export interface DigestMonth {
  /** "2026-11". */
  month: string;
  /** "November 2026". */
  label: string;
  days: DigestDay[];
  stories: number;
}

export interface DigestOverview {
  /** The newest DIGEST_RECENT_DAYS days, newest first. */
  recent: DigestDay[];
  /** Every older day, grouped by month, newest month first. */
  archive: DigestMonth[];
  /** Figures for the recent days, for the page's summary. */
  recentStats: {
    stories: number;
    countries: number;
    busiest: DigestDay;
    /** The highest-scoring story first detected in those days. */
    top: ViralClusterStaticRecord;
  } | null;
}

/**
 * /digest/ layout: the latest week in full, older days as a compact monthly archive. Every day
 * stays linked (each digest page remains one click from the index), but the page no longer
 * grows by a full card every day.
 */
export function digestOverview(
  days: DigestDay[],
  recentCount = DIGEST_RECENT_DAYS,
): DigestOverview {
  const recent = days.slice(0, recentCount);
  const archive: DigestMonth[] = [];
  for (const d of days.slice(recentCount)) {
    const month = d.day.slice(0, 7);
    let group = archive.at(-1);
    if (group?.month !== month) {
      group = {
        month,
        label: new Intl.DateTimeFormat('en-US', {
          timeZone: 'UTC',
          month: 'long',
          year: 'numeric',
        }).format(new Date(`${month}-01T00:00:00Z`)),
        days: [],
        stories: 0,
      };
      archive.push(group);
    }
    group.days.push(d);
    group.stories += d.stories.length;
  }
  const recentStats =
    recent.length === 0
      ? null
      : {
          stories: recent.reduce((n, d) => n + d.stories.length, 0),
          countries: new Set(recent.flatMap((d) => d.stories.map((c) => c.countryCode))).size,
          busiest: recent.reduce((a, b) => (b.stories.length > a.stories.length ? b : a)),
          top: recent
            .map((d) => d.stories[0]!)
            .reduce((a, b) => (b.viralScore > a.viralScore ? b : a)),
        };
  return { recent, archive, recentStats };
}

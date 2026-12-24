/**
 * How a story spread through the press, computed from its own source list: which outlet
 * reported it first, how many followed and how fast. This is EarthViral's own data (no other
 * site has the timeline of one event across outlets), so it is the original part of a story
 * page, and it replaces the model-written "why it is viral" line, which on most stories said
 * only "N independent outlets are covering this story".
 */
import type { ViralClusterStaticRecord } from './types.ts';
import { isFallbackSummary } from './summary.ts';
import { isEnglishStory } from './language.ts';
import { formatDate } from './format.ts';
import { countOutlets, countedSources, outletKey } from './publisherPolicy.ts';

type Story = Pick<
  ViralClusterStaticRecord,
  'sources' | 'signalBreakdown' | 'countryName' | 'firstDetectedAt'
>;

/**
 * Caps a story's source list (oldest first) at `max`, always keeping the earliest article so
 * "First reported by" stays true for long-running stories. Then each outlet keeps its newest
 * article (newest outlets first), so an outlet is never dropped from the list while it still
 * counts toward the story's coverage; the remaining places go to the newest articles.
 */
export function capSources<T>(oldestFirst: T[], max: number, outletOf?: (a: T) => string): T[] {
  if (oldestFirst.length <= max) return oldestFirst;
  const keep = new Set<number>([0]);
  const newestFirst = oldestFirst.map((_, i) => i).reverse();
  if (outletOf) {
    const seen = new Set<string>([outletOf(oldestFirst[0]!)]);
    for (const i of newestFirst) {
      if (keep.size >= max) break;
      const outlet = outletOf(oldestFirst[i]!);
      if (seen.has(outlet)) continue;
      seen.add(outlet);
      keep.add(i);
    }
  }
  for (const i of newestFirst) {
    if (keep.size >= max) break;
    keep.add(i);
  }
  return oldestFirst.filter((_, i) => keep.has(i));
}

/** The publication time of a story's earliest listed source (the coverage timeline's first). */
export function earliestSourceAt(sources: ReadonlyArray<{ publishedAt: string }>): string {
  return sources.reduce(
    (min, x) => (Date.parse(x.publishedAt) < Date.parse(min) ? x.publishedAt : min),
    sources[0]!.publishedAt,
  );
}

/**
 * Keeps a story's firstDetectedAt ("First detected", datePublished, digest day) on a report it
 * still lists. The date is set by the story's first article, but sources leave the list later:
 * an off-event first report pruned by the batch, a reviewed removal, a publisher hidden on
 * display, or (before 6 Dec 2026) the source cap. The date then pointed at a report no reader
 * could find. Returns the story itself when nothing changes.
 */
export function withListedFirstDetected<
  T extends { sources: ReadonlyArray<{ publishedAt: string }>; firstDetectedAt: string },
>(c: T): T {
  if (c.sources.length === 0) return c;
  const at = earliestSourceAt(c.sources);
  return Date.parse(at) === Date.parse(c.firstDetectedAt) ? c : { ...c, firstDetectedAt: at };
}

/**
 * A story's earliest stored source can be later than its first report: stories capped before
 * capSources kept the earliest article lost it. Past this gap the first outlet is unknown.
 */
const FIRST_REPORT_TOLERANCE_HOURS = 1;

/**
 * Outlets a story needs to be indexed. One outlet is a rewrite of one article; two-outlet stories
 * (about 44% of them) drew almost no search traffic and Google left many uncrawled, so the index
 * keeps stories with wider coverage (AdSense "low value content" review, December 2026).
 */
export const MIN_INDEXABLE_STORY_OUTLETS = 3;
/** "Early" coverage: outlets whose first article came within this many hours of the first. */
export const EARLY_WINDOW_HOURS = 6;

export interface Outlet {
  publisherName: string;
  /** The outlet's first article on this story. */
  publishedAt: string;
  articles: number;
}

export interface Spread {
  /** One entry per outlet, by its first article, oldest first. */
  outlets: Outlet[];
  articles: number;
  first: Outlet;
  latest: Outlet;
  /**
   * Hours from the first outlet's report to the last outlet's first report; for a truncated
   * story, from its earliest listed report (coveredSince) to its latest article.
   */
  spanHours: number;
  /** Outlets (including the first) that reported within EARLY_WINDOW_HOURS. */
  earlyOutlets: number;
  /** Matches a trending Google search in the story's country. */
  searchMatch: boolean;
  /**
   * The story's first report is no longer among its sources (see capSources), so `first` is
   * only the earliest *listed* outlet: say "covered since", not "first reported by".
   */
  truncated: boolean;
  /**
   * When the earliest report on the story's source list was published: the date the coverage
   * timeline starts on. A truncated story's firstDetectedAt is older, but the reports that set it
   * were pruned or capped off the list, so the page can't show them and never dates coverage by it.
   */
  coveredSince: string;
}

const hoursBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 3_600_000;

export function storySpread(c: Story): Spread {
  // Headline-only publishers are linked on the page but are not counted as outlets.
  const sorted = [...countedSources(c.sources)].sort(
    (a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt),
  );
  const byOutlet = new Map<string, Outlet>();
  for (const s of sorted) {
    const o = byOutlet.get(outletKey(s));
    if (o) {
      o.articles++;
      // A feed that gave only the domain as the name: show the outlet's real name.
      if (o.publisherName === s.publisherDomain) o.publisherName = s.publisherName;
    } else
      byOutlet.set(outletKey(s), {
        publisherName: s.publisherName,
        publishedAt: s.publishedAt,
        articles: 1,
      });
  }
  const outlets = [...byOutlet.values()];
  const first = outlets[0]!;
  const latest = outlets.at(-1)!;
  const truncated =
    hoursBetween(c.firstDetectedAt, first.publishedAt) > FIRST_REPORT_TOLERANCE_HOURS;
  // Every source, headline-only ones included, as on the coverage timeline.
  const coveredSince = earliestSourceAt(c.sources);
  // A truncated story's listed coverage runs from its earliest listed report to its latest.
  return {
    outlets,
    articles: sorted.length,
    first,
    latest,
    truncated,
    coveredSince,
    spanHours: Math.max(
      0,
      truncated
        ? hoursBetween(coveredSince, sorted.at(-1)!.publishedAt)
        : hoursBetween(first.publishedAt, latest.publishedAt),
    ),
    earlyOutlets: outlets.filter(
      (o) => hoursBetween(first.publishedAt, o.publishedAt) <= EARLY_WINDOW_HOURS,
    ).length,
    searchMatch: c.signalBreakdown.publicSearchSignalScore > 0,
  };
}

/** "under an hour", "5 hours", "3 days". */
export function formatSpan(hours: number): string {
  if (hours < 1) return 'under an hour';
  if (hours < 48) {
    const h = Math.round(hours);
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  return `${Math.round(hours / 24)} days`;
}

/** "within an hour", "within 5 hours". */
export const withinSpan = (hours: number) =>
  hours < 1 ? 'within an hour' : `within ${formatSpan(hours)}`;

const outletsWord = (n: number) => `${n} more outlet${n === 1 ? '' : 's'}`;
const outletCount = (n: number) => `${n === 1 ? 'one outlet' : `${n} outlets`}`;

/**
 * One-sentence summary of the spread, used as the story's standfirst and on story cards:
 * "First reported by Reuters; 4 more outlets followed within 6 hours."
 */
export function spreadSentence(c: Story): string {
  const s = storySpread(c);
  const n = s.outlets.length;
  const base = s.truncated
    ? `Covered since ${formatDate(s.coveredSince)}; its ${s.articles} most recent reports come from ${outletCount(n)}.`
    : n === 1
      ? `Reported by ${s.first.publisherName}; no other outlet has picked it up yet.`
      : `First reported by ${s.first.publisherName}; ${outletsWord(n - 1)} followed ${withinSpan(s.spanHours)}.`;
  return s.searchMatch
    ? `${base} It also matches a trending Google search in ${c.countryName}.`
    : base;
}

/**
 * The description under a story's title on cards (homepage, hubs, digests): what happened, in
 * the story's AI-written search snippet. A non-AI fallback story's snippet only repeats its
 * title, so it gets the spread sentence instead.
 */
export function cardSummary(
  c: Story & Pick<ViralClusterStaticRecord, 'metaDescription' | 'aiContextParagraph'>,
): string {
  return isFallbackSummary(c) ? spreadSentence(c) : c.metaDescription;
}

/** How coverage built up, or null when there is nothing beyond the bare counts to say. */
export function paceSentence(s: Spread): string | null {
  const n = s.outlets.length;
  if (n < 3) return null;
  if (s.spanHours >= 48)
    return `Coverage has continued for ${formatSpan(s.spanHours)}, a sign of a developing story rather than a one-day headline.`;
  // Early/late counts need the first report, which a truncated story no longer lists.
  if (s.truncated) return null;
  if (s.earlyOutlets === n && s.spanHours > 0)
    return `All of it came ${withinSpan(s.spanHours)} of the first report: a fast-breaking story.`;
  if (s.earlyOutlets >= Math.ceil(n * 0.7))
    return `Most of it came quickly: ${s.earlyOutlets} of the ${n} outlets reported it within ${EARLY_WINDOW_HOURS} hours of the first.`;
  return `Coverage built gradually: only ${s.earlyOutlets} of the ${n} outlets reported it within ${EARLY_WINDOW_HOURS} hours of the first.`;
}

/** 1-based position by viral score among the given stories (ties share the better rank). */
export function scoreRank(
  story: Pick<ViralClusterStaticRecord, 'viralScore'>,
  peers: Array<Pick<ViralClusterStaticRecord, 'viralScore'>>,
): number {
  return peers.filter((p) => p.viralScore > story.viralScore).length + 1;
}

/**
 * Story pages meant for the index: an AI-written summary in English (the fallback lists
 * untranslated source headlines; a model sometimes answers in the sources' language) of an
 * event that at least MIN_INDEXABLE_STORY_OUTLETS (3) outlets reported. Headline-only
 * publishers (src/lib/publisherPolicy.ts) don't count toward that.
 */
export function isIndexableStory(
  c: Pick<
    ViralClusterStaticRecord,
    'sources' | 'headline' | 'aiSummaryBullets' | 'aiContextParagraph'
  >,
): boolean {
  return (
    !isFallbackSummary(c) &&
    isEnglishStory(c) &&
    countOutlets(c.sources) >= MIN_INDEXABLE_STORY_OUTLETS
  );
}

import { withListedFirstDetected } from './spread.ts';
import { getCollection } from 'astro:content';
import batchMetaJson from '../data/generated/batch-meta.json';
import type { MonthStats } from '../../scripts/lib/builders/monthlyStats.ts';
import { monthlyReport, reportProblems, type MonthlyReport } from './monthlyReport.ts';
import { displayableSources, hasDerivableCoverage } from './publisherPolicy.ts';
import type {
  BatchMeta,
  CountryMasterRecord,
  DigestSummary,
  FramingNote,
  ViralClusterStaticRecord,
} from './types.ts';
import { formatDate } from './format.ts';
import { buildDigestDays, wibDay, type DigestDay } from './digest.ts';
import { buildTopics, type TopicRecord } from './hubs.ts';
import { articleProblems } from './weekly.ts';
import { weeklyMentions, type WeeklyMentions } from './weeklyMentions.ts';
import { isFallbackSummary } from './summary.ts';
import { isEnglishStory } from './language.ts';
import { risingStories } from './rising.ts';
import { useCrossCountryReviews, type CrossCountryReviews } from './crossCountry.ts';

// Cross-country matches count only with an AI "same" verdict (crossCountry.ts). Glob, not
// import: seed data and fresh checkouts have no verdicts yet, and then no match is shown.
const crossCountryReviewFiles = import.meta.glob<CrossCountryReviews>(
  '../data/generated/cross-country-reviews.json',
  { eager: true, import: 'default' },
);
useCrossCountryReviews(Object.values(crossCountryReviewFiles)[0] ?? {});

export const batchMeta = batchMetaJson as BatchMeta;

let clusterCache: ViralClusterStaticRecord[] | undefined;
let countryCache: CountryMasterRecord[] | undefined;

/**
 * All publishable clusters, highest viral score first. Publisher content policies apply here,
 * so every page, feed and sitemap sees the same data: sources a policy hides are dropped
 * (removed publishers; headline-only publishers without other coverage), and a story with no
 * publishable coverage left is not built at all.
 */
export async function getClusters(): Promise<ViralClusterStaticRecord[]> {
  clusterCache ??= (await getCollection('clusters'))
    .map((entry) => entry.data as ViralClusterStaticRecord)
    .filter((c) => hasDerivableCoverage(displayableSources(c.sources)))
    // After any source is hidden, so "First detected" is always a report the page lists.
    .map((c) => withListedFirstDetected({ ...c, sources: displayableSources(c.sources) }))
    .sort((a, b) => b.viralScore - a.viralScore);
  return clusterCache;
}

/**
 * Stories the homepage lists: English, AI-written. Fallback summaries show an untranslated
 * source headline, and a model sometimes writes in the sources' language; those stay on their
 * country, category and topic hubs until re-summarised.
 */
export async function getHomepageStories(): Promise<ViralClusterStaticRecord[]> {
  homepageCache ??= (await getClusters()).filter((c) => !isFallbackSummary(c) && isEnglishStory(c));
  return homepageCache;
}
let homepageCache: ViralClusterStaticRecord[] | undefined;

/**
 * The homepage's "Rising Now" list. The telemetry bar's "↑ N Rising Now" counts this same list,
 * so the two always agree (one story per event, matched across all stories).
 */
export async function getRisingNow(): Promise<ViralClusterStaticRecord[]> {
  risingCache ??= risingStories(await getHomepageStories(), await getClusters());
  return risingCache;
}
let risingCache: ViralClusterStaticRecord[] | undefined;

/** All countries with data this batch, highest viral score first. */
export async function getCountries(): Promise<CountryMasterRecord[]> {
  countryCache ??= (await getCollection('countries'))
    .map((entry) => ({ ...entry.data, id: entry.id }) as CountryMasterRecord)
    .sort((a, b) => b.viralScore - a.viralScore);
  return countryCache;
}

export async function getCategories() {
  return (await getCollection('categories')).map((entry) => ({ ...entry.data, id: entry.id }));
}

/**
 * Resolve related-story slugs from the link graph. Slugs are looked up within the
 * preferred country first, so a slug reused in another country never hijacks the link.
 */
export async function resolveClusters(
  slugs: string[],
  preferCountry?: string,
): Promise<ViralClusterStaticRecord[]> {
  const all = await getClusters();
  return slugs
    .map(
      (slug) =>
        (preferCountry && all.find((c) => c.slug === slug && c.countryCode === preferCountry)) ||
        all.find((c) => c.slug === slug),
    )
    .filter((c): c is ViralClusterStaticRecord => Boolean(c));
}

export {
  MIN_INDEXABLE_TOPIC_STORIES,
  MIN_TOPIC_STORIES,
  isIndexableTopic,
  type TopicRecord,
} from './hubs.ts';

let topicCache: TopicRecord[] | undefined;

/**
 * Entity-tag topics aggregated across every cluster, limited to tags with at least
 * MIN_TOPIC_STORIES stories (feeds /topic/[tagSlug]/).
 */
export async function getTopics(): Promise<TopicRecord[]> {
  topicCache ??= buildTopics(await getClusters());
  return topicCache;
}

let titleCache: Map<string, string> | undefined;

/**
 * A unique page title (without the " | EarthViral" suffix) for every story, by cluster id.
 * Normally the generated seoTitle. Stories can share one (the same event reported twice,
 * or in two countries): the earliest keeps it, the others use their headline, then
 * "seoTitle — Country, date", then a number, whichever is still free. Duplicate titles
 * would make search engines treat the pages as duplicates (and fail the dist tests).
 */
export async function getStoryTitles(): Promise<Map<string, string>> {
  if (titleCache) return titleCache;
  const key = (t: string) => t.trim().toLowerCase();
  // A seoTitle clipped with "…" (fallback text, or an over-long AI title) reads as broken in
  // results; the full headline is the better title.
  const seoTitle = (c: ViralClusterStaticRecord) =>
    c.seoTitle.trim().endsWith('…') ? c.headline.trim() : c.seoTitle.trim();
  const clusters = [...(await getClusters())].sort(
    (a, b) => a.firstDetectedAt.localeCompare(b.firstDetectedAt) || a.id.localeCompare(b.id),
  );
  const firstWithSeoTitle = new Map<string, ViralClusterStaticRecord>();
  for (const c of clusters)
    if (!firstWithSeoTitle.has(key(seoTitle(c)))) firstWithSeoTitle.set(key(seoTitle(c)), c);

  const titles = new Map<string, string>();
  const used = new Set<string>();
  for (const c of firstWithSeoTitle.values()) {
    titles.set(c.id, seoTitle(c));
    used.add(key(seoTitle(c)));
  }
  for (const c of clusters) {
    if (titles.has(c.id)) continue;
    const base = `${seoTitle(c)} — ${c.countryName}, ${formatDate(c.firstDetectedAt)}`;
    let title = [c.headline.trim(), base].find((t) => !used.has(key(t)));
    for (let n = 2; !title; n++) if (!used.has(key(`${base} (${n})`))) title = `${base} (${n})`;
    titles.set(c.id, title);
    used.add(key(title));
  }
  titleCache = titles;
  return titles;
}

let digestCache: DigestDay[] | undefined;

/** Every day with a daily digest page (/digest/[day]/), newest first. */
export async function getDigestDays(): Promise<DigestDay[]> {
  digestCache ??= buildDigestDays(await getClusters());
  return digestCache;
}

/** The digest page a story belongs to, if its day has one. */
export async function digestForStory(
  c: Pick<ViralClusterStaticRecord, 'firstDetectedAt'>,
): Promise<DigestDay | undefined> {
  const day = wibDay(c.firstDetectedAt);
  return (await getDigestDays()).find((d) => d.day === day);
}

// Glob, not import: seed data and fresh checkouts have no summaries file yet.
const digestSummaryFiles = import.meta.glob<DigestSummary[]>(
  '../data/generated/digest-summaries.json',
  { eager: true, import: 'default' },
);
const digestSummaries = new Map(
  Object.values(digestSummaryFiles)
    .flat()
    .map((s) => [s.day, s]),
);

// Glob, not import: seed data and fresh checkouts have no framing notes yet.
const framingNoteFiles = import.meta.glob<FramingNote[]>('../data/generated/framing-notes.json', {
  eager: true,
  import: 'default',
});
const framingNotes = new Map(
  Object.values(framingNoteFiles)
    .flat()
    .filter((n) => n.note)
    .map((n) => [n.storyId, n.note]),
);

/** The AI-written note on how a story's headlines cover its event (T2.1 step 2), if any. */
export function getFramingNote(storyId: string): string | undefined {
  return framingNotes.get(storyId);
}

/** The AI-written intro of a daily digest page, when the batch has written one. */
export function getDigestSummary(day: string): DigestSummary | undefined {
  return digestSummaries.get(day);
}

export interface WeeklyArticle {
  slug: string;
  path: string;
  title: string;
  description: string;
  published: Date;
  updated?: Date;
  aiAssisted: boolean;
  /** The ranked stories and region lines the article covers (src/lib/weeklyMentions.ts). */
  mentions: WeeklyMentions;
}

let weeklyCache: WeeklyArticle[] | undefined;

/**
 * Weekly articles ready to publish, newest first. Unfinished ones (see articleProblems) are
 * skipped with a build warning rather than failing the build.
 */
export async function getWeeklyArticles(): Promise<WeeklyArticle[]> {
  if (weeklyCache) return weeklyCache;
  const ready: WeeklyArticle[] = [];
  for (const entry of await getCollection('weekly')) {
    const problems = articleProblems({ ...entry.data, body: entry.body ?? '' });
    if (problems.length > 0) {
      if (!entry.data.draft)
        console.warn(`[weekly] not publishing ${entry.id}: ${problems.join('; ')}`);
      continue;
    }
    const { title, description, published, updated, aiAssisted } = entry.data;
    ready.push({
      slug: entry.id,
      path: `/weekly/${entry.id}/`,
      title,
      description,
      published,
      updated,
      aiAssisted,
      mentions: weeklyMentions(entry.body ?? ''),
    });
  }
  weeklyCache = ready.sort((a, b) => b.published.getTime() - a.published.getTime());
  return weeklyCache;
}

const statsFiles = import.meta.glob<MonthStats>('../data/generated/stats/*.json', {
  eager: true,
  import: 'default',
});

export interface PublishedReport {
  month: string;
  path: string;
  csvPath: string;
  title: string;
  description: string;
  published: Date;
  updated?: Date;
  aiAssisted: boolean;
  report: MonthlyReport;
}

let reportsCache: PublishedReport[] | undefined;

/**
 * Monthly reports ready to publish, newest first: a finished narrative
 * (src/content/reports/YYYY-MM.md, see reportProblems) and that month's stats archive.
 * Unfinished ones are skipped with a build warning rather than failing the build.
 */
export async function getReports(): Promise<PublishedReport[]> {
  if (reportsCache) return reportsCache;
  const stats = new Map(Object.values(statsFiles).map((m) => [m.month, m]));
  const ready: PublishedReport[] = [];
  for (const entry of await getCollection('reports')) {
    const problems = reportProblems({ ...entry.data, body: entry.body ?? '' });
    const month = stats.get(entry.id);
    if (!month) problems.push(`no stats archive for ${entry.id}`);
    if (problems.length > 0) {
      if (!entry.data.draft)
        console.warn(`[reports] not publishing ${entry.id}: ${problems.join('; ')}`);
      continue;
    }
    const { title, description, published, updated, aiAssisted } = entry.data;
    ready.push({
      month: entry.id,
      path: `/reports/${entry.id}/`,
      csvPath: `/reports/${entry.id}-countries.csv`,
      title,
      description,
      published,
      updated,
      aiAssisted,
      report: monthlyReport(month!),
    });
  }
  reportsCache = ready.sort((a, b) => b.month.localeCompare(a.month));
  return reportsCache;
}

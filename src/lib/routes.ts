/**
 * Inventory of indexable pages, mirroring each page template's generation and `noindex`
 * rules, so sitemaps list exactly the URLs that exist and are meant to be indexed.
 */
import { PRIVACY_UPDATED, STATIC_PAGES_UPDATED } from './legalDates.ts';
import { newsletterEnabled } from './site.ts';
import { CATEGORIES, REGIONS } from './taxonomy.ts';
import {
  batchMeta,
  getClusters,
  getCountries,
  getDigestDays,
  getTopics,
  getReports,
  getWeeklyArticles,
  isIndexableTopic,
} from './data.ts';
import { isIndexableStoryIn } from './coverageConfidence.ts';
import { countryArchive, isIndexableCountryCategory } from './hubs.ts';
import type { ViralClusterStaticRecord } from './types.ts';

export { ARCHIVE_PAGE_SIZE, countryArchive, type ArchivePage } from './hubs.ts';

export interface SitemapEntry {
  path: string;
  /**
   * When the page's content last really changed. Kept honest on purpose: a lastmod that moves
   * on every batch teaches Google to ignore it, and then it can't tell which URLs to recrawl.
   */
  lastmod: string;
}

/** Latest of a set of ISO-8601 UTC timestamps (same format, so they sort as strings). */
export const latest = (dates: Iterable<string>, fallback: string): string => {
  let max = '';
  for (const d of dates) if (d > max) max = d;
  return max || fallback;
};

/** A hub changes when one of its stories is added or gets new coverage. */
const storiesLastmod = (stories: ViralClusterStaticRecord[]) =>
  latest(
    stories.map((c) => c.lastUpdatedBatchAt),
    batchMeta.generatedAt,
  );

/** Homepage + hubs (plan §9.4 `sitemap-core.xml`). */
export async function coreEntries(): Promise<SitemapEntry[]> {
  const [clusters, countries, topics, digestDays] = await Promise.all([
    getClusters(),
    getCountries(),
    getTopics(),
    getDigestDays(),
  ]);
  const hub = (path: string, stories: ViralClusterStaticRecord[]): SitemapEntry => ({
    path,
    lastmod: storiesLastmod(stories),
  });

  const entries: SitemapEntry[] = [hub('/', clusters)];
  for (const r of REGIONS) {
    const own = clusters.filter((c) => c.region === r.name);
    if (own.length > 0) entries.push(hub(`/region/${r.slug}/`, own));
  }
  for (const cat of CATEGORIES) {
    const own = clusters.filter((c) => c.categorySlug === cat.slug);
    if (own.length > 0) entries.push(hub(`/category/${cat.slug}/`, own));
  }
  for (const country of countries) {
    const own = clusters.filter((c) => c.countryCode === country.code);
    if (own.length === 0) continue;
    entries.push(hub(`/country/${country.slug}/`, own));
    for (const cat of CATEGORIES) {
      const ownCat = own.filter((c) => c.categorySlug === cat.slug);
      if (isIndexableCountryCategory(ownCat))
        entries.push(hub(`/country/${country.slug}/${cat.slug}/`, ownCat));
    }
    // A new story shifts every archive page by one, so they all change with the country.
    for (const page of countryArchive(country, clusters)) entries.push(hub(page.path, own));
  }
  for (const t of topics)
    if (isIndexableTopic(t)) entries.push(hub(`/topic/${t.slug}/`, t.clusters));
  if (digestDays.length > 0)
    entries.push({
      path: '/digest/',
      lastmod: latest(
        digestDays.map((d) => d.lastmod),
        batchMeta.generatedAt,
      ),
    });
  for (const d of digestDays) entries.push({ path: d.path, lastmod: d.lastmod });
  const weekly = await getWeeklyArticles();
  const articleLastmod = (a: (typeof weekly)[number]) => (a.updated ?? a.published).toISOString();
  if (weekly.length > 0)
    entries.push({
      path: '/weekly/',
      lastmod: latest(weekly.map(articleLastmod), batchMeta.generatedAt),
    });
  for (const a of weekly) entries.push({ path: a.path, lastmod: articleLastmod(a) });
  const reports = await getReports();
  const reportLastmod = (r: (typeof reports)[number]) => (r.updated ?? r.published).toISOString();
  if (reports.length > 0)
    entries.push({
      path: '/reports/',
      lastmod: latest(reports.map(reportLastmod), batchMeta.generatedAt),
    });
  for (const r of reports) entries.push({ path: r.path, lastmod: reportLastmod(r) });
  for (const path of [
    '/about/',
    '/contact/',
    '/terms/',
    ...(newsletterEnabled ? ['/newsletter/'] : []),
  ])
    entries.push({ path, lastmod: STATIC_PAGES_UPDATED });
  entries.push({ path: '/privacy/', lastmod: `${PRIVACY_UPDATED}T00:00:00Z` });
  return entries;
}

export const storyMonth = (c: ViralClusterStaticRecord) => c.firstDetectedAt.slice(0, 7); // "2026-11"

/**
 * Story pages meant for the index (see isIndexableStory): not the non-AI fallback summary, and
 * reported by at least three outlets, coverage confidence not low. Other stories are `noindex` and left out of the sitemaps
 * until a later batch brings their AI summary or more outlets, which also brings them back.
 */
export async function indexableStories(): Promise<ViralClusterStaticRecord[]> {
  const clusters = await getClusters();
  return clusters.filter((c) => isIndexableStoryIn(c, clusters));
}

/** Story pages grouped by month of first detection (plan §9.4 `sitemap-stories-[yyyy-mm].xml`). */
export async function storiesByMonth(): Promise<Map<string, ViralClusterStaticRecord[]>> {
  const byMonth = new Map<string, ViralClusterStaticRecord[]>();
  for (const c of await indexableStories())
    byMonth.set(storyMonth(c), [...(byMonth.get(storyMonth(c)) ?? []), c]);
  return new Map([...byMonth.entries()].sort(([a], [b]) => b.localeCompare(a)));
}

/** Stories first detected within the last 48 h of the batch (Google News sitemap window). */
export async function newsWindowStories(): Promise<ViralClusterStaticRecord[]> {
  const cutoff = Date.parse(batchMeta.generatedAt) - 48 * 3_600_000;
  return (await indexableStories())
    .filter((c) => Date.parse(c.firstDetectedAt) >= cutoff)
    .sort((a, b) => Date.parse(b.firstDetectedAt) - Date.parse(a.firstDetectedAt));
}

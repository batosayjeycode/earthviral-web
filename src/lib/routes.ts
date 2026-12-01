/**
 * Inventory of indexable pages, mirroring each page template's generation and `noindex`
 * rules, so sitemaps list exactly the URLs that exist and are meant to be indexed.
 */
import { CATEGORIES, REGIONS } from './taxonomy.ts';
import {
  batchMeta,
  getClusters,
  getCountries,
  getDigestDays,
  getTopics,
  isIndexableTopic,
} from './data.ts';
import { isFallbackSummary } from './summary.ts';
import type { CountryMasterRecord, ViralClusterStaticRecord } from './types.ts';

/** Last edit of /about/, /contact/, /privacy/ and /terms/ — bump it when changing those pages. */
const STATIC_PAGES_LASTMOD = '2026-11-16T14:50:18Z';

/** Stories per country archive page. */
export const ARCHIVE_PAGE_SIZE = 48;

export interface ArchivePage {
  /** 1-based page number. */
  n: number;
  path: string;
  stories: ViralClusterStaticRecord[];
}

/**
 * A country's full story archive, newest first, split into pages:
 * /country/[slug]/archive/, /country/[slug]/archive/2/, … Hubs and the homepage show only
 * a selection, so these pages are what keeps every published story within three clicks of
 * the homepage (home → country → archive page → story) and never orphaned.
 */
export function countryArchive(
  country: Pick<CountryMasterRecord, 'code' | 'slug'>,
  clusters: ViralClusterStaticRecord[],
): ArchivePage[] {
  const own = clusters
    .filter((c) => c.countryCode === country.code)
    .sort(
      (a, b) =>
        Date.parse(b.firstDetectedAt) - Date.parse(a.firstDetectedAt) || a.id.localeCompare(b.id),
    );
  const pages: ArchivePage[] = [];
  for (let i = 0; i < own.length; i += ARCHIVE_PAGE_SIZE) {
    const n = pages.length + 1;
    pages.push({
      n,
      path: `/country/${country.slug}/archive/${n === 1 ? '' : `${n}/`}`,
      stories: own.slice(i, i + ARCHIVE_PAGE_SIZE),
    });
  }
  return pages;
}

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
      if (ownCat.length > 0) entries.push(hub(`/country/${country.slug}/${cat.slug}/`, ownCat));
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
  for (const path of ['/about/', '/contact/', '/privacy/', '/terms/'])
    entries.push({ path, lastmod: STATIC_PAGES_LASTMOD });
  return entries;
}

export const storyMonth = (c: ViralClusterStaticRecord) => c.firstDetectedAt.slice(0, 7); // "2026-11"

/**
 * Story pages meant for the index. A story that still has the non-AI fallback summary (a
 * list of source headlines, often untranslated) is a thin page: it's `noindex` and left out
 * of the sitemaps until a later batch writes its AI summary, which also brings it back here.
 */
export async function indexableStories(): Promise<ViralClusterStaticRecord[]> {
  return (await getClusters()).filter((c) => !isFallbackSummary(c));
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

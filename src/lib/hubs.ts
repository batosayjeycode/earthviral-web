/**
 * Which data-driven hub pages exist for a set of stories. Pure (no `astro:content`), so the
 * site build and the batch pipeline agree on it: the pipeline compares the hubs before and
 * after a batch and 301-redirects the ones that dropped out, instead of leaving them to 404.
 *
 * Region and category hubs are built for every region / category, so they never disappear.
 */
import type { ViralClusterStaticRecord } from './types.ts';

/**
 * A topic page is built only once this many stories share the tag. Single-story topics
 * would be near-duplicates of the story itself — hundreds of thin pages that dilute how
 * search engines rate the site and waste crawl budget. Tags below the threshold render as
 * plain text instead of links.
 */
export const MIN_TOPIC_STORIES = 3;

/**
 * A topic page is indexable only once this many stories share the tag. Smaller topic pages
 * still render (so tag links keep working) but are `noindex, follow` and left out of the
 * sitemaps: a page listing three or four story cards adds little beyond the stories
 * themselves, and every such URL competes for the crawl budget a young domain gets.
 */
export const MIN_INDEXABLE_TOPIC_STORIES = 5;

export interface TopicRecord {
  slug: string;
  name: string;
  clusters: ViralClusterStaticRecord[];
  /** Highest viral score among the topic's clusters. */
  peakScore: number;
}

export const isIndexableTopic = (topic: Pick<TopicRecord, 'clusters'>) =>
  topic.clusters.length >= MIN_INDEXABLE_TOPIC_STORIES;

/**
 * A country × category hub (/country/[x]/[category]/) is indexable only with this many
 * stories. It is built from one story up (so category links keep working), but with one or
 * two cards it is a near-duplicate of those stories: `noindex, follow` and out of the
 * sitemaps, for the same crawl-budget reason as small topic pages.
 */
export const MIN_INDEXABLE_COUNTRY_CATEGORY_STORIES = 3;

export const isIndexableCountryCategory = (stories: readonly unknown[]) =>
  stories.length >= MIN_INDEXABLE_COUNTRY_CATEGORY_STORIES;

/**
 * Entity-tag topics aggregated across every cluster, limited to tags with at least
 * MIN_TOPIC_STORIES stories (feeds /topic/[tagSlug]/). Clusters keep the input order.
 */
export function buildTopics(clusters: ViralClusterStaticRecord[]): TopicRecord[] {
  const bySlug = new Map<string, TopicRecord>();
  for (const cluster of clusters) {
    for (const tag of cluster.entityTags) {
      const topic = bySlug.get(tag.slug) ?? {
        slug: tag.slug,
        name: tag.name,
        clusters: [],
        peakScore: 0,
      };
      topic.clusters.push(cluster);
      topic.peakScore = Math.max(topic.peakScore, cluster.viralScore);
      bySlug.set(tag.slug, topic);
    }
  }
  return [...bySlug.values()]
    .filter((t) => t.clusters.length >= MIN_TOPIC_STORIES)
    .sort((a, b) => b.peakScore - a.peakScore || a.name.localeCompare(b.name));
}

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
  country: { code: string; slug: string },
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

/**
 * Every hub page whose existence depends on the stories: country hubs, country × category
 * hubs, country archive pages and topic pages, mapped to where each should redirect if it
 * disappears (resolved against the hubs still live — see `hubRedirectTarget`).
 */
export function dynamicHubs(clusters: ViralClusterStaticRecord[]): Map<string, string> {
  const hubs = new Map<string, string>();
  const countries = new Map<string, { code: string; slug: string }>();
  for (const c of clusters)
    countries.set(c.countryCode, { code: c.countryCode, slug: c.countrySlug });

  for (const country of countries.values()) {
    const hub = `/country/${country.slug}/`;
    hubs.set(hub, '/');
    for (const c of clusters)
      if (c.countryCode === country.code) hubs.set(`${hub}${c.categorySlug}/`, hub);
    for (const page of countryArchive(country, clusters))
      hubs.set(page.path, page.n === 1 ? hub : `${hub}archive/`);
  }
  for (const topic of buildTopics(clusters)) {
    // A topic that dropped out goes to the country covering its most recent story.
    const latest = topic.clusters.reduce((a, b) =>
      b.lastUpdatedBatchAt > a.lastUpdatedBatchAt ? b : a,
    );
    hubs.set(`/topic/${topic.slug}/`, `/country/${latest.countrySlug}/`);
  }
  return hubs;
}

/**
 * Where a removed page should point, given the hubs live now: its preferred target if that
 * page is live, else the country hub it sits under, else the homepage.
 */
export function hubRedirectTarget(preferred: string, liveHubs: Set<string>): string {
  if (!/^\/(country|topic)\//.test(preferred) || liveHubs.has(preferred)) return preferred;
  const country = /^\/country\/[^/]+\//.exec(preferred)?.[0];
  return country && liveHubs.has(country) ? country : '/';
}

/**
 * Coverage confidence: how sure EarthViral is that a story's sources all report the event its
 * page is about. Each source is checked for keywords of the story's URL slug and seed article
 * (like the evidence the batch uses to keep reports of other incidents out, see TIMELINE in
 * scripts/lib/intelligence/deduplicateAndCluster.ts), with generic words ignored.
 *
 *   high:   at least 3 outlets and at least 80% of sources carry evidence
 *   medium: at least half of the sources carry evidence
 *   low:    fewer — the source list may mix events; the page says so
 *
 * Keyword overlap means nothing across languages: a slug in the sources' language, or sources
 * mostly in the feeds' other languages, give an unknown confidence (null) rather than low.
 */
import {
  keywordStems,
  stemStatsOf,
  type StemStats,
} from '../../scripts/lib/intelligence/deduplicateAndCluster.ts';
import { looksForeign } from './language.ts';
import { isIndexableStory } from './spread.ts';
import { countedSources } from './publisherPolicy.ts';
import type { ViralClusterStaticRecord } from './types.ts';

type Story = ViralClusterStaticRecord;

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface CoverageConfidence {
  level: ConfidenceLevel;
  /** Sources carrying evidence of the story's event, and all sources. */
  onEvent: number;
  sources: number;
}

const slugText = (slug: string) => slug.replace(/-\d+$/, '').replace(/-/g, ' ');

/** Stem statistics per country, computed once per build from the stories passed in. */
const statsCache = new WeakMap<readonly Story[], (countryCode: string) => StemStats>();
function statsFor(stories: readonly Story[]) {
  let stats = statsCache.get(stories);
  if (!stats) {
    stats = stemStatsOf(
      stories.flatMap((c) =>
        c.sources.map((s) => ({ countryCode: c.countryCode, title: s.articleTitle })),
      ),
    );
    statsCache.set(stories, stats);
  }
  return stats;
}

/**
 * `all`: every story, whose titles give the word statistics. Pass the same array each time so
 * they are computed once per build.
 */
export function coverageConfidence(story: Story, all: readonly Story[]): CoverageConfidence | null {
  // Judged on the counted outlets only: headline-only publishers are links, not coverage.
  const c = { ...story, sources: countedSources(story.sources) };
  if (c.sources.length === 0 || looksForeign(slugText(c.slug))) return null;
  const stats = statsFor(all)(c.countryCode);
  const slug = keywordStems(slugText(c.slug), c.countryCode);
  // Keyword overlap only works between texts in one language: compare the English-language
  // titles, and say nothing when most titles are in the feeds' other languages.
  const english = c.sources.filter((s) => !looksForeign(s.articleTitle));
  if (english.length < Math.max(2, c.sources.length / 2)) return null;
  const keywords = english.map((s) => keywordStems(s.articleTitle, c.countryCode));
  const slugOverlap = (k: Set<string>) =>
    [...k].filter((t) => slug.has(t) && !stats.isGeneric(t)).length;
  const seed = keywords.reduce((best, k) => (slugOverlap(k) > slugOverlap(best) ? k : best));
  // A source is on the event when it shares a specific word (generic ones like "crash" or
  // "protest" can't tell events apart) with the slug or seed article, or with at least a third
  // of the other sources: coverage of one event shifts wording ("Feijóo wins" → "Sánchez
  // concedes") but stays connected, while a list that mixes events falls apart.
  const anchor = new Set([...slug, ...seed]);
  const specific = keywords.map((k) => new Set([...k].filter((t) => !stats.isGeneric(t))));
  const onEvent = specific.filter((k, i) => {
    if ([...k].some((t) => anchor.has(t))) return true;
    const linked = specific.filter((o, j) => j !== i && [...k].some((t) => o.has(t))).length;
    return linked >= (specific.length - 1) / 3;
  }).length;
  const outlets = new Set(c.sources.map((s) => s.publisherName)).size;
  const share = onEvent / english.length;
  const level: ConfidenceLevel =
    outlets >= 3 && share >= 0.8 ? 'high' : share >= 0.5 ? 'medium' : 'low';
  return { level, onEvent, sources: english.length };
}

/**
 * Indexable story pages (isIndexableStory) whose coverage confidence isn't low: a source list
 * that mixes events would make the page's summary, score and timeline misleading.
 */
export function isIndexableStoryIn(c: Story, all: readonly Story[]): boolean {
  return isIndexableStory(c) && coverageConfidence(c, all)?.level !== 'low';
}

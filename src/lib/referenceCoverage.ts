/**
 * US and UK headlines that never became a story (Global Blindspots, PLAN.md T2.6).
 *
 * A story is a Blindspot only when the US and UK coverage EarthViral tracks has nothing on it.
 * Comparing against US and UK *stories* misses most of that coverage: a BBC or Sky headline
 * that didn't make the cut, or sat in a cluster under another country, was invisible. So each
 * batch keeps every headline from a US or UK outlet for POOL_HOURS, and a story that one of
 * them matches records it (`usUkCoverage`). The record is kept for the story's lifetime, so a
 * story never turns into a Blindspot once the headline has aged out of the pool.
 *
 * Matching errs towards "covered": a missed match would make the Blindspot claim false, while
 * an extra match only hides a Blindspot. A headline matches when it shares MIN_EVIDENCE pieces
 * of specific evidence with the story: an entity tag few stories use whose name it contains, or
 * a headline word few pool headlines use (country names aside), within WINDOW_HOURS of the
 * story's first report.
 */
import { COUNTRIES } from '../../scripts/lib/countries.ts';
import { tokenize } from '../../scripts/lib/intelligence/text.ts';
import { MAX_TAG_STORIES } from './crossCountry.ts';
import type { ReferenceHeadline, ViralClusterStaticRecord } from './types.ts';

type Story = ViralClusterStaticRecord;

/** Long enough to cover WINDOW_HOURS either side of a story checked over its first 72 hours. */
export const POOL_HOURS = 96;
/** The Blindspot claim's window ("within three days"). */
export const WINDOW_HOURS = 72;
export const MIN_EVIDENCE = 3;
/**
 * Words in more pool headlines, or more story headlines, than this are too common ("police",
 * "dies"). Story headlines keep the test stable while the pool is still small.
 */
export const MAX_WORD_HEADLINES = 12;
export const MAX_WORD_STORIES = 30;

const HOUR = 3_600_000;
const COUNTRY_WORDS = new Set(
  COUNTRIES.flatMap((c) => [c.name, ...(c.aliases ?? [])].flatMap((a) => tokenize(a))),
);
const stem = (t: string) => t.slice(0, 5);
const words = (text: string) =>
  new Set(
    tokenize(text)
      .filter((t) => !COUNTRY_WORDS.has(t))
      .map(stem),
  );

/** The pool after this batch: previous headlines plus new ones, deduplicated, recent only. */
export function updatePool(
  previous: readonly ReferenceHeadline[],
  fresh: readonly ReferenceHeadline[],
  nowIso: string,
): ReferenceHeadline[] {
  const cutoff = Date.parse(nowIso) - POOL_HOURS * HOUR;
  const byUrl = new Map<string, ReferenceHeadline>();
  for (const h of [...previous, ...fresh])
    if (Date.parse(h.publishedAt) >= cutoff && !byUrl.has(h.url)) byUrl.set(h.url, h);
  return [...byUrl.values()].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}

export interface PoolIndex {
  headlines: Array<{ h: ReferenceHeadline; stems: Set<string> }>;
  wordCounts: Map<string, number>;
  storyWordCounts: Map<string, number>;
  tagCounts: Map<string, number>;
}

export function indexPool(pool: readonly ReferenceHeadline[], all: readonly Story[]): PoolIndex {
  const headlines = pool.map((h) => ({ h, stems: words(h.title) }));
  const wordCounts = new Map<string, number>();
  for (const { stems } of headlines)
    for (const w of stems) wordCounts.set(w, (wordCounts.get(w) ?? 0) + 1);
  const storyWordCounts = new Map<string, number>();
  for (const s of all)
    for (const w of words(s.headline)) storyWordCounts.set(w, (storyWordCounts.get(w) ?? 0) + 1);
  const tagCounts = new Map<string, number>();
  for (const s of all)
    for (const t of s.entityTags) tagCounts.set(t.slug, (tagCounts.get(t.slug) ?? 0) + 1);
  return { headlines, wordCounts, storyWordCounts, tagCounts };
}

/** The pool headline that best matches the story, if any. */
export function findUsUkCoverage(story: Story, index: PoolIndex): ReferenceHeadline | undefined {
  const first = Date.parse(story.firstDetectedAt);
  // The story's words: its headline's, and the names of entity tags few stories use. Each word
  // counts once, and only when few pool headlines use it ("Christmas", "traffic" don't count).
  const tagWords = story.entityTags
    .filter((t) => (index.tagCounts.get(t.slug) ?? 0) <= MAX_TAG_STORIES)
    .map((t) => t.name);
  const own = [...words([story.headline, ...tagWords].join(' '))].filter(
    (w) =>
      (index.wordCounts.get(w) ?? 0) <= MAX_WORD_HEADLINES &&
      (index.storyWordCounts.get(w) ?? 0) <= MAX_WORD_STORIES,
  );
  let best: { h: ReferenceHeadline; evidence: number } | undefined;
  for (const { h, stems } of index.headlines) {
    if (Math.abs(Date.parse(h.publishedAt) - first) > WINDOW_HOURS * HOUR) continue;
    const evidence = own.filter((w) => stems.has(w)).length;
    if (evidence >= MIN_EVIDENCE && (!best || evidence > best.evidence)) best = { h, evidence };
  }
  return best?.h;
}

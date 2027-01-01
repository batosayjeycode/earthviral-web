/**
 * Related coverage in other countries: stories EarthViral tracks under different countries
 * that are likely about the same event (Warren Buffett's death in the Australian, Indonesian
 * and Kenyan feeds; the ICJ Myanmar ruling in Malaysia, the Netherlands and the US).
 *
 * Stories are clustered per country, so the same event becomes one story per country. Two
 * stories match when they share at least MIN_EVIDENCE pieces of specific evidence: entity tags
 * used by few stories, or English headline words that few headlines use (country names aside).
 * A shared name alone ("Kim Jong-un", "OpenAI") is one piece, so the same person in two
 * different events doesn't match. Stories that share no specific tag need WORDS_ONLY_MIN headline
 * words: the AI tags one event differently from feed to feed ("jeffrey-epstein", "epstein",
 * "epstein-case"), while the headlines still agree ("vetoes", "legislation", "Epstein").
 * Stories that share tags but no headline word must also share a category: tags of one company
 * ("meta", "facebook", "instagram") are several pieces of evidence for any two stories about it,
 * and matched the Meta outage with France's fine on Meta's advertising the next day. Of 121
 * matches this removed those 3 only; same-event pairs filed under different categories (John
 * Bolton's sentencing: politics vs crime) still share headline words.
 *
 * Stories that started within MATCH_DAYS of each other need nothing more. A long-running story
 * (the Epstein files, first seen in the US two weeks before the veto override reached Brazil)
 * matches a later one only on stronger evidence: LONG_MIN_EVIDENCE pieces, LONG_MIN_WORDS of them
 * headline words, and the later story must start while the earlier one is still being reported
 * (within a day of its latest source). Without these, a wider window matched different F1 races,
 * separate Manchester United stories and unrelated earthquakes.
 * Headlines and tags are AI-written in English, so this works across the feeds' languages.
 *
 * These rules only PROPOSE matches. Word and tag overlap also matched different events: of the
 * 71 December 2026 "events", about a third joined different stories (the RBA's rate hold with the
 * Fed's hike, Man City v Newcastle with Man United v Forest, three cities' New Year fireworks).
 * So two AI judges decide each proposed pair (scripts/lib/intelligence/crossCountryReview.ts)
 * and a pair counts only with a "same" verdict: unjudged pairs stay hidden until judged.
 * The build and the batch register the stored verdicts with `useCrossCountryReviews`; without
 * a registration (unit tests) the proposed matches are used as they are.
 */
import { COUNTRIES } from '../../scripts/lib/countries.ts';
import { tokenize } from '../../scripts/lib/intelligence/text.ts';
import type { ViralClusterStaticRecord } from './types.ts';

type Story = ViralClusterStaticRecord;

/** Entity tags used by more stories than this are too broad ("china", "artificial-intelligence"). */
export const MAX_TAG_STORIES = 15;
/** Headline words used by more headlines than this are too common ("rate", "profit", "dies"). */
export const MAX_WORD_HEADLINES = 12;
export const MATCH_DAYS = 4;
export const MIN_EVIDENCE = 2;
/** First reports further apart than MATCH_DAYS: stronger evidence, and still being reported. */
export const LONG_MIN_EVIDENCE = 3;
/** Stories that share no specific tag match on this many shared headline words. */
export const WORDS_ONLY_MIN = 4;
export const LONG_MIN_WORDS = 2;
export const STILL_REPORTED_HOURS = 24;
/** At most this many related stories are listed. */
export const MAX_RELATED = 5;

export interface RelatedCoverage {
  story: Story;
  /** Shared tags and headline words. */
  evidence: number;
  /** Hours this story's first report came before (−) or after (+) the page's story. */
  hoursApart: number;
}

const COUNTRY_WORDS = new Set(
  COUNTRIES.flatMap((c) => [c.name, ...(c.aliases ?? [])].flatMap((a) => tokenize(a))),
);
const stem = (t: string) => t.slice(0, 5);
const headlineWords = (c: Story) =>
  new Set(
    tokenize(c.headline)
      .filter((t) => !COUNTRY_WORDS.has(t))
      .map(stem),
  );

/** A pair's AI verdict: the same event (both judges), not, or judges disagree (not shown). */
export type CrossCountryVerdict = 'same' | 'different' | 'disputed';
/** Stored verdicts, keyed by `crossCountryPairKey`. */
export type CrossCountryReviews = Record<string, { verdict: CrossCountryVerdict; at: string }>;

/** Order-independent key of a pair of stories. */
export const crossCountryPairKey = (a: Story, b: Story): string =>
  [a.canonicalPath, b.canonicalPath].sort().join(' | ');

/** Proposed matches (every one, unsorted) per story, computed once per story list. */
const proposedCache = new WeakMap<readonly Story[], Map<Story, RelatedCoverage[]>>();
/** Confirmed matches, as listed (sorted, capped), per story list. */
let cache = new WeakMap<readonly Story[], Map<Story, RelatedCoverage[]>>();
let reviews: CrossCountryReviews | null = null;

/**
 * Count a proposed pair only when its stored verdict is "same". Pass null to use the
 * proposed matches unjudged (unit tests of the rules themselves).
 */
export function useCrossCountryReviews(r: CrossCountryReviews | null): void {
  reviews = r;
  cache = new WeakMap();
}

/** Proposed pairs, each once, for the AI judge. */
export function proposedCrossCountryPairs(all: readonly Story[]): Array<[Story, Story]> {
  const pairs: Array<[Story, Story]> = [];
  for (const [a, list] of proposedMatches(all))
    for (const { story: b } of list) if (a.canonicalPath < b.canonicalPath) pairs.push([a, b]);
  return pairs;
}

export function crossCountryMatches(all: readonly Story[]): Map<Story, RelatedCoverage[]> {
  const cached = cache.get(all);
  if (cached) return cached;
  const result = new Map<Story, RelatedCoverage[]>();
  for (const [story, list] of proposedMatches(all)) {
    const kept = list
      .filter((r) => !reviews || reviews[crossCountryPairKey(story, r.story)]?.verdict === 'same')
      .sort((x, y) => y.evidence - x.evidence || y.story.viralScore - x.story.viralScore)
      .slice(0, MAX_RELATED);
    if (kept.length) result.set(story, kept);
  }
  cache.set(all, result);
  return result;
}

function proposedMatches(all: readonly Story[]): Map<Story, RelatedCoverage[]> {
  const cached = proposedCache.get(all);
  if (cached) return cached;

  const tagStories = new Map<string, number>();
  for (const c of all)
    for (const t of c.entityTags) tagStories.set(t.slug, (tagStories.get(t.slug) ?? 0) + 1);
  const words = all.map(headlineWords);
  const wordHeadlines = new Map<string, number>();
  for (const w of words) for (const s of w) wordHeadlines.set(s, (wordHeadlines.get(s) ?? 0) + 1);

  // Candidate pairs share a specific tag or headline word; their evidence decides the match.
  const byKey = new Map<string, number[]>();
  const index = (key: string, i: number) => byKey.set(key, [...(byKey.get(key) ?? []), i]);
  all.forEach((c, i) => {
    for (const t of c.entityTags)
      if ((tagStories.get(t.slug) ?? 0) <= MAX_TAG_STORIES) index(`t:${t.slug}`, i);
    for (const w of words[i]!)
      if ((wordHeadlines.get(w) ?? 0) <= MAX_WORD_HEADLINES) index(`w:${w}`, i);
  });

  const latestSource = all.map((c) =>
    Math.max(Date.parse(c.firstDetectedAt), ...c.sources.map((s) => Date.parse(s.publishedAt))),
  );

  const result = new Map<Story, RelatedCoverage[]>();
  const seen = new Set<string>();
  const add = (a: Story, b: Story, evidence: number) => {
    const hoursApart = (Date.parse(b.firstDetectedAt) - Date.parse(a.firstDetectedAt)) / 3_600_000;
    result.set(a, [...(result.get(a) ?? []), { story: b, evidence, hoursApart }]);
  };
  for (const idx of byKey.values())
    for (const i of idx)
      for (const j of idx) {
        if (i >= j || seen.has(`${i}:${j}`)) continue;
        seen.add(`${i}:${j}`);
        const a = all[i]!;
        const b = all[j]!;
        if (a.countryCode === b.countryCode) continue;
        const startA = Date.parse(a.firstDetectedAt);
        const startB = Date.parse(b.firstDetectedAt);
        const long = Math.abs(startA - startB) > MATCH_DAYS * 86_400_000;
        // A later story must start while the earlier one is still being reported.
        if (long) {
          const [early, lateStart] = startA <= startB ? [i, startB] : [j, startA];
          if (lateStart > latestSource[early]! + STILL_REPORTED_HOURS * 3_600_000) continue;
        }
        const tagsOfA = new Set(a.entityTags.map((t) => t.slug));
        const sharedTags = b.entityTags.filter(
          (t) => tagsOfA.has(t.slug) && (tagStories.get(t.slug) ?? 0) <= MAX_TAG_STORIES,
        );
        // A shared tag's own words don't count again: "Warren Buffett" is one piece of evidence.
        const tagWords = new Set(sharedTags.flatMap((t) => tokenize(t.name).map(stem)));
        const sharedWords = [...words[i]!].filter(
          (s) =>
            words[j]!.has(s) &&
            !tagWords.has(s) &&
            (wordHeadlines.get(s) ?? 0) <= MAX_WORD_HEADLINES,
        );
        const evidence = sharedTags.length + sharedWords.length;
        if (long && sharedWords.length < LONG_MIN_WORDS) continue;
        if (sharedTags.length === 0 && sharedWords.length < WORDS_ONLY_MIN) continue;
        if (sharedWords.length === 0 && a.categorySlug !== b.categorySlug) continue;
        if (evidence < (long ? LONG_MIN_EVIDENCE : MIN_EVIDENCE)) continue;
        add(a, b, evidence);
        add(b, a, evidence);
      }

  proposedCache.set(all, result);
  return result;
}

export const relatedCoverage = (c: Story, all: readonly Story[]): RelatedCoverage[] =>
  crossCountryMatches(all).get(c) ?? [];

/**
 * Related coverage in other countries: stories EarthViral tracks under different countries
 * that are likely about the same event (Warren Buffett's death in the Australian, Indonesian
 * and Kenyan feeds; the ICJ Myanmar ruling in Malaysia, the Netherlands and the US).
 *
 * Stories are clustered per country, so the same event becomes one story per country. Two
 * stories match when they started within MATCH_DAYS of each other and share at least
 * MIN_EVIDENCE pieces of specific evidence: entity tags used by few stories, or English
 * headline words that few headlines use (country names aside). A shared name alone ("Kim
 * Jong-un", "OpenAI") is one piece, so the same person in two different events doesn't match.
 * Headlines and tags are AI-written in English, so this works across the feeds' languages.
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

/** Matches for every story, computed once per build (stories without matches are absent). */
const cache = new WeakMap<readonly Story[], Map<Story, RelatedCoverage[]>>();

export function crossCountryMatches(all: readonly Story[]): Map<Story, RelatedCoverage[]> {
  const cached = cache.get(all);
  if (cached) return cached;

  const tagStories = new Map<string, number>();
  for (const c of all)
    for (const t of c.entityTags) tagStories.set(t.slug, (tagStories.get(t.slug) ?? 0) + 1);
  const words = all.map(headlineWords);
  const wordHeadlines = new Map<string, number>();
  for (const w of words) for (const s of w) wordHeadlines.set(s, (wordHeadlines.get(s) ?? 0) + 1);

  // Candidate pairs share a specific tag; their evidence decides whether they match.
  const byTag = new Map<string, number[]>();
  all.forEach((c, i) => {
    for (const t of c.entityTags)
      if ((tagStories.get(t.slug) ?? 0) <= MAX_TAG_STORIES)
        byTag.set(t.slug, [...(byTag.get(t.slug) ?? []), i]);
  });

  const result = new Map<Story, RelatedCoverage[]>();
  const seen = new Set<string>();
  const add = (a: Story, b: Story, evidence: number) => {
    const hoursApart = (Date.parse(b.firstDetectedAt) - Date.parse(a.firstDetectedAt)) / 3_600_000;
    result.set(a, [...(result.get(a) ?? []), { story: b, evidence, hoursApart }]);
  };
  for (const idx of byTag.values())
    for (const i of idx)
      for (const j of idx) {
        if (i >= j || seen.has(`${i}:${j}`)) continue;
        seen.add(`${i}:${j}`);
        const a = all[i]!;
        const b = all[j]!;
        if (a.countryCode === b.countryCode) continue;
        if (
          Math.abs(Date.parse(a.firstDetectedAt) - Date.parse(b.firstDetectedAt)) >
          MATCH_DAYS * 86_400_000
        )
          continue;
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
        if (evidence < MIN_EVIDENCE) continue;
        add(a, b, evidence);
        add(b, a, evidence);
      }

  for (const [story, list] of result)
    result.set(
      story,
      list
        .sort((x, y) => y.evidence - x.evidence || y.story.viralScore - x.story.viralScore)
        .slice(0, MAX_RELATED),
    );
  cache.set(all, result);
  return result;
}

export const relatedCoverage = (c: Story, all: readonly Story[]): RelatedCoverage[] =>
  crossCountryMatches(all).get(c) ?? [];

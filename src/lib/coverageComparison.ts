/**
 * "How the world covers it": one event as each country's press reported it. Built from the
 * cross-country matches (crossCountry.ts) of the page's story, one row per country, in the order
 * the countries first reported it. Each row quotes one outlet's own headline, in the language it
 * was published in, next to EarthViral's English headline.
 *
 * The quoted headline is the country's most representative one: the counted headline sharing the
 * most words with the country's other headlines (all in one language, so words compare). The
 * first report is not quoted: a cluster can hold a stray article (an Indonesian obituary of
 * someone else in the Warren Buffett story) or a side angle that started the coverage.
 */
import { tokenize } from '../../scripts/lib/intelligence/text.ts';
import { relatedCoverage } from './crossCountry.ts';
import { countedSources } from './publisherPolicy.ts';
import type { ViralClusterStaticRecord } from './types.ts';

type Story = ViralClusterStaticRecord;

/** The comparison is shown for events EarthViral tracks in at least this many countries. */
export const MIN_COUNTRIES = 3;
/** Framing notes are shown only when at least this many rows of a comparison have one. */
export const MIN_FRAMING_NOTES = 2;

export interface ComparisonRow {
  story: Story;
  /** The page's own story. */
  current: boolean;
  /** Distinct counted outlets. */
  outlets: number;
  /** The country's most representative headline, quoted as published. */
  headline?: { publisherName: string; articleTitle: string; articleUrl: string };
  /** Hours after the earliest country's first report (0 for the earliest). */
  hoursAfterOrigin: number;
}

type Source = Story['sources'][number];

/** The headline sharing the most words with the others (Jaccard); the earliest on a tie. */
export function representativeSource(sources: readonly Source[]): Source | undefined {
  const sorted = [...sources].sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  const words = sorted.map((s) => new Set(tokenize(s.articleTitle)));
  let best: Source | undefined;
  let bestScore = -1;
  sorted.forEach((s, i) => {
    let score = 0;
    words.forEach((w, j) => {
      if (i === j) return;
      const shared = [...w].filter((t) => words[i]!.has(t)).length;
      const union = words[i]!.size + w.size - shared;
      score += union ? shared / union : 0;
    });
    if (score > bestScore) [best, bestScore] = [s, score];
  });
  return best;
}

export function coverageComparison(c: Story, all: readonly Story[]): ComparisonRow[] {
  // Related stories come strongest match first: keep one per country, never the page's own.
  const byCountry = new Map<string, Story>([[c.countryCode, c]]);
  for (const r of relatedCoverage(c, all))
    if (!byCountry.has(r.story.countryCode)) byCountry.set(r.story.countryCode, r.story);
  if (byCountry.size < MIN_COUNTRIES) return [];

  const stories = [...byCountry.values()].sort(
    (a, b) => Date.parse(a.firstDetectedAt) - Date.parse(b.firstDetectedAt),
  );
  const origin = Date.parse(stories[0]!.firstDetectedAt);
  return stories.map((s) => {
    const counted = countedSources(s.sources);
    const pick = representativeSource(counted);
    return {
      story: s,
      current: s === c,
      outlets: new Set(counted.map((x) => x.publisherName)).size,
      headline: pick && {
        publisherName: pick.publisherName,
        articleTitle: pick.articleTitle,
        articleUrl: pick.articleUrl,
      },
      hoursAfterOrigin: (Date.parse(s.firstDetectedAt) - origin) / 3_600_000,
    };
  });
}

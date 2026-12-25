/**
 * The homepage's "Global Trending Topics": the highest-scoring stories, balanced so the list
 * reads as global (PLAN.md T1.4).
 *
 *  - At most `maxPerCountry` stories from one country. Ranked purely by score, the list was
 *    often a third Indonesian, Indian or US stories.
 *  - One card per event. Stories are clustered per country, so the same event (the Epstein
 *    veto override in US, Brazilian, French and Australian feeds) is one story per country;
 *    `crossCountry.ts` matches them. Only the highest-scoring one is shown, labelled with the
 *    other countries covering it.
 *
 *  - A story labelled as about another country (T2.4, storyCountry.ts) gives way to that
 *    country's own story on the same event.
 *
 * When the rules leave the list short (a quiet day with few countries), the country cap is
 * relaxed before an event is ever shown twice.
 */
import { splitLive } from './liveness.ts';
import { relatedCoverage } from './crossCountry.ts';
import type { ViralClusterStaticRecord } from './types.ts';

type Story = ViralClusterStaticRecord;

export const TRENDING_SIZE = 9;
export const MAX_PER_COUNTRY = 2;

export interface TrendingPick {
  story: Story;
  /** Other countries whose stories cover the same event, highest score first (country codes). */
  alsoIn: string[];
  /**
   * Added past the country cap: the list ran short (too few countries with stories left), so it
   * was filled by score. A hub may show a third story from one country only like this.
   */
  relaxed?: true;
}

/** Country codes of the other stories covering this story's event, highest score first. */
export function alsoCoveredIn(story: Story, all: readonly Story[]): string[] {
  const codes = relatedCoverage(story, all)
    .map((r) => r.story)
    .sort((a, b) => b.viralScore - a.viralScore)
    .map((s) => s.countryCode)
    .filter((code) => code !== story.countryCode);
  return [...new Set(codes)];
}

/**
 * Pick the trending list from `candidates` (any order; ranked here by score).
 * `all` is the full story set the cross-country matches are computed on (pass the same
 * array every page uses, so the matches are computed once per build).
 */
export function selectGlobalTrending(
  candidates: readonly Story[],
  all: readonly Story[],
  { size = TRENDING_SIZE, maxPerCountry = MAX_PER_COUNTRY } = {},
): TrendingPick[] {
  // Stable sort: equal scores keep the caller's order (the digest breaks ties by outlets).
  const ranked = [...candidates].sort((a, b) => b.viralScore - a.viralScore);
  const picked: Story[] = [];
  const relaxed = new Set<Story>();
  const perCountry = new Map<string, number>();
  // Stories already shown, or covering the same event as one already shown.
  const covered = new Set<string>();

  const take = (s: Story) => {
    picked.push(s);
    perCountry.set(s.countryCode, (perCountry.get(s.countryCode) ?? 0) + 1);
    covered.add(s.id);
    for (const r of relatedCoverage(s, all)) covered.add(r.story.id);
  };

  // A foreign story (T2.4) gives way to the matching story from the country it is about.
  const givesWay = (s: Story) =>
    !!s.aboutCountry && relatedCoverage(s, all).some((r) => r.story.countryCode === s.aboutCountry);
  const eligible = ranked.filter((s) => !givesWay(s));
  for (const s of eligible) {
    if (picked.length >= size) break;
    if (covered.has(s.id)) continue;
    if ((perCountry.get(s.countryCode) ?? 0) >= maxPerCountry) continue;
    take(s);
  }
  // Short list: fill by score without the country cap, still one card per event.
  for (const s of eligible) {
    if (picked.length >= size) break;
    if (covered.has(s.id)) continue;
    take(s);
    relaxed.add(s);
  }

  // Shown in score order, including stories added when the cap was relaxed.
  return picked
    .sort((a, b) => b.viralScore - a.viralScore)
    .map((story) => ({
      story,
      alsoIn: alsoCoveredIn(story, all),
      ...(relaxed.has(story) ? { relaxed: true as const } : {}),
    }));
}

/**
 * Drop stories covering the same event as a story earlier in the list (order kept), using the
 * cross-country matches computed on `all`.
 */
export function oneStoryPerEvent(list: readonly Story[], all: readonly Story[]): Story[] {
  const covered = new Set<string>();
  const kept: Story[] = [];
  for (const s of list) {
    if (covered.has(s.id)) continue;
    kept.push(s);
    covered.add(s.id);
    for (const r of relatedCoverage(s, all)) covered.add(r.story.id);
  }
  return kept;
}

/** Cards at the top of a multi-country list that follow the homepage rule (T1.4). */
export const DIVERSE_TOP = 12;

/**
 * A multi-country list (category and region hubs) ordered for a global reader: the first
 * DIVERSE_TOP follow the homepage rule (by score, at most MAX_PER_COUNTRY per country, one card
 * per event), then the rest by score. Ranking by score alone let the country with the most
 * feeds fill the top: Indonesia had 5–8 of the first 12 Crime, Disasters, Economy and Politics
 * stories while holding 9% of all stories.
 */
export function diverseByCountry(
  list: readonly Story[],
  all: readonly Story[],
  { size = DIVERSE_TOP, maxPerCountry = MAX_PER_COUNTRY } = {},
): Story[] {
  const top = selectGlobalTrending(list, all, { size, maxPerCountry }).map((p) => p.story);
  const shown = new Set(top);
  return [
    ...top,
    ...[...list].sort((a, b) => b.viralScore - a.viralScore).filter((s) => !shown.has(s)),
  ];
}

/**
 * A hub's "today" list: the live stories (liveness.ts) ordered by diverseByCountry, then the
 * stories that went quiet, by score. Capping before splitting would let a quiet story's slot
 * go to a third story from the same country once StoryGrid moves it to "Earlier this month".
 */
export function liveDiverseByCountry(
  list: readonly Story[],
  all: readonly Story[],
  referenceIso: string,
): Story[] {
  const { live, earlier } = splitLive(list, referenceIso);
  return [
    ...diverseByCountry(live, all),
    ...[...earlier].sort((a, b) => b.viralScore - a.viralScore),
  ];
}

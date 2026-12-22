/**
 * The top of a country hub (T3.2): "Top 5 right now", a data-derived intro sentence and the
 * stories that crossed borders. No AI text and no filler: every clause comes from the stored
 * stories, so the block is as fresh as the latest batch.
 */
import type { ViralClusterStaticRecord } from './types.ts';
import { alsoCoveredIn, oneStoryPerEvent } from './globalTrending.ts';
import { countOutlets } from './publisherPolicy.ts';
import { CATEGORIES } from './taxonomy.ts';
import { isFallbackSummary } from './summary.ts';
import { isEnglishStory } from './language.ts';

type Story = ViralClusterStaticRecord;

export const TOP_NOW_SIZE = 5;
/** Stories named in the "vs. the world" line. */
export const CROSSED_SHOWN = 3;
const DAY = 86_400_000;
/** "Right now": stories with new coverage within this many hours of the batch. */
export const TOP_NOW_HOURS = 48;

/**
 * The country's top stories right now: new coverage in the last TOP_NOW_HOURS, English AI text
 * (as on the homepage), ranked like the homepage (T1.4) by score with one card per event.
 * `home` is the country's own stories (not "watching abroad"); `all` every story. Empty when
 * nothing is current: a thin country's two-week-old stories are not "right now".
 */
export function topNow(
  home: readonly Story[],
  all: readonly Story[],
  nowIso: string,
  size = TOP_NOW_SIZE,
): Story[] {
  const from = Date.parse(nowIso) - TOP_NOW_HOURS * 3_600_000;
  const ranked = home
    .filter(
      (s) => Date.parse(s.lastUpdatedBatchAt) >= from && !isFallbackSummary(s) && isEnglishStory(s),
    )
    .sort((a, b) => b.viralScore - a.viralScore);
  return oneStoryPerEvent(ranked, all).slice(0, size);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One sentence about the country's news right now: new stories in the last 24 hours against
 * the 24 hours before, then the leading category and the most-covered story among stories with
 * coverage in the last TOP_NOW_HOURS. Null without stories.
 */
export function countryIntro(
  countryName: string,
  home: readonly Story[],
  nowIso: string,
): string | null {
  if (home.length === 0) return null;
  const now = Date.parse(nowIso);
  const age = (s: Story) => now - Date.parse(s.firstDetectedAt);
  const today = home.filter((s) => age(s) < DAY).length;
  const before = home.filter((s) => age(s) >= DAY && age(s) < 2 * DAY).length;

  // Topic and most-covered story among current stories (the Top 5 window), else all stories.
  const current = home.filter(
    (s) => now - Date.parse(s.lastUpdatedBatchAt) < TOP_NOW_HOURS * 3_600_000,
  );
  const pool = current.length ? current : home;
  const byCategory = new Map<string, number>();
  for (const s of pool) byCategory.set(s.categorySlug, (byCategory.get(s.categorySlug) ?? 0) + 1);
  const [topSlug, topCount] = [...byCategory].sort((a, b) => b[1] - a[1])[0]!;
  const category = CATEGORIES.find((c) => c.slug === topSlug)?.name;

  const widest = [...pool].sort(
    (a, b) => countOutlets(b.sources) - countOutlets(a.sources) || b.viralScore - a.viralScore,
  )[0]!;
  const outlets = countOutlets(widest.sources);

  const fresh =
    today > 0
      ? `${plural(today, 'new story', 'new stories')} surfaced in ${countryName} in the last 24 hours (${before} the day before)`
      : `No new stories surfaced in ${countryName} in the last 24 hours; these are still drawing coverage`;
  const lead =
    category && topCount > 1 && byCategory.size > 1 ? `; the leading topic is ${category}` : '';
  return `${fresh}${lead}. The most widely reported story: “${widest.headline}”, from ${plural(outlets, 'outlet')}.`;
}

export interface CrossedStory {
  story: Story;
  /** Names of the other countries covering the same event, highest score first. */
  countries: string[];
}

/**
 * The country's current stories (new coverage in the last TOP_NOW_HOURS) that other tracked
 * countries also covered, most countries first. Shown as "Today in X vs. the world", so a story
 * that went quiet days ago doesn't qualify however widely it spread.
 */
export function crossedBorders(
  home: readonly Story[],
  all: readonly Story[],
  nameOf: (code: string) => string,
  nowIso: string,
): CrossedStory[] {
  const from = Date.parse(nowIso) - TOP_NOW_HOURS * 3_600_000;
  return oneStoryPerEvent(
    home
      .filter((s) => Date.parse(s.lastUpdatedBatchAt) >= from)
      .sort((a, b) => b.viralScore - a.viralScore),
    all,
  )
    .map((story) => ({ story, countries: alsoCoveredIn(story, all).map(nameOf) }))
    .filter((x) => x.countries.length > 0)
    .sort(
      (a, b) => b.countries.length - a.countries.length || b.story.viralScore - a.story.viralScore,
    );
}

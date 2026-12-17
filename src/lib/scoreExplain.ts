/**
 * Why a story has its Viral Activity Score: the score's three parts in points, and the
 * signals behind them (outlets, how fast new outlets joined, which countries' outlets report
 * it, how quickly it spread), each set against every story EarthViral is tracking. Computed at
 * build time from the stored record, with the same constants as the batch (src/lib/scoring.ts).
 */
import { COUNTRY_BY_CODE } from '../../scripts/lib/countries.ts';
import { RSS_SOURCES } from '../../scripts/lib/fetchers/rssSources.ts';
import { VAS, coverageScore } from './scoring.ts';
import { storySpread } from './spread.ts';
import type { ViralClusterStaticRecord } from './types.ts';

type Story = ViralClusterStaticRecord;

export interface ScorePart {
  key: 'coverage' | 'velocity' | 'search';
  label: string;
  /** The part's own 0–100 value. */
  value: number;
  /** Points it adds to the score (value × weight). */
  points: number;
  /** Most points the part can add. */
  max: number;
}

export interface ScoreExplanation {
  score: number;
  parts: ScorePart[];
  /** Percent of tracked stories with a lower score. */
  percentile: number;
  tracked: number;
  outlets: number;
  /** Outlets whose first report came in the 24 hours before the latest batch. */
  newOutlets24h: number;
  /** Cumulative outlets over time, oldest first: [ISO time, count]. */
  growth: Array<[string, number]>;
  /** Home countries of the outlets (names), and outlets with no single home (wires). */
  countries: string[];
  international: number;
  /** Hours from the first report to the third outlet; null below three outlets or unknown. */
  hoursToThird: number | null;
  /** Percent of stories that reached three outlets more slowly. */
  speedPercentile: number | null;
}

/**
 * Each outlet's home country, from its feeds. An outlet with a national feed counts as that
 * country even when it also has a world feed (BBC → United Kingdom); outlets with only global
 * feeds (Al Jazeera, France 24, DW, The Guardian's world feed) are international (null).
 */
const HOME = new Map<string, string | null>();
for (const s of RSS_SOURCES)
  if (!HOME.get(s.publisherName)) HOME.set(s.publisherName, s.homeCountry);

function hoursToThird(c: Story): number | null {
  const s = storySpread(c);
  const third = s.outlets[2];
  if (s.truncated || !third) return null;
  return (Date.parse(third.publishedAt) - Date.parse(s.first.publishedAt)) / 3_600_000;
}

/** Scores and spread speeds of every tracked story, computed once per build. */
const peerCache = new WeakMap<readonly Story[], { scores: number[]; speeds: number[] }>();
function peerStats(all: readonly Story[]) {
  let stats = peerCache.get(all);
  if (!stats) {
    stats = {
      scores: all.map((c) => c.viralScore),
      speeds: all.map(hoursToThird).filter((h): h is number => h !== null),
    };
    peerCache.set(all, stats);
  }
  return stats;
}

// Rounded down, so the top story is "higher than 99%", never 100% of a list it belongs to.
const pctBelow = (values: number[], x: number) =>
  values.length === 0 ? 0 : Math.floor((100 * values.filter((v) => v < x).length) / values.length);

export function explainScore(c: Story, all: readonly Story[]): ScoreExplanation {
  const s = c.signalBreakdown;
  const w = VAS.weights;
  const coverage = coverageScore(s.verifiedPublisherCount);
  const parts: ScorePart[] = [
    {
      key: 'coverage',
      label: 'Coverage',
      value: Math.round(coverage),
      points: w.coverage * coverage,
      max: Math.round(100 * w.coverage),
    },
    {
      key: 'velocity',
      label: 'Velocity',
      value: s.coverageVelocityScore,
      points: w.velocity * s.coverageVelocityScore,
      max: Math.round(100 * w.velocity),
    },
    {
      key: 'search',
      label: 'Search bonus',
      value: s.publicSearchSignalScore,
      points: w.searchBonus * s.publicSearchSignalScore,
      max: Math.round(100 * w.searchBonus),
    },
  ];

  const spread = storySpread(c);
  const batch = Date.parse(c.lastUpdatedBatchAt);
  const growth = spread.outlets.map((o, i): [string, number] => [o.publishedAt, i + 1]);
  const homes = spread.outlets.map((o) => HOME.get(o.publisherName));
  const countries = [...new Set(homes.filter((h): h is string => Boolean(h)))]
    .map((code) => COUNTRY_BY_CODE.get(code)?.name ?? code)
    .sort();

  const { scores, speeds } = peerStats(all);
  const third = hoursToThird(c);
  return {
    score: c.viralScore,
    parts,
    percentile: pctBelow(scores, c.viralScore),
    tracked: all.length,
    outlets: spread.outlets.length,
    newOutlets24h: spread.outlets.filter((o) => batch - Date.parse(o.publishedAt) <= 24 * 3_600_000)
      .length,
    growth,
    countries,
    international: homes.filter((h) => h === null).length,
    hoursToThird: third,
    // Faster than the stories that took longer to reach a third outlet.
    speedPercentile:
      third === null
        ? null
        : Math.floor((100 * speeds.filter((h) => h > third).length) / speeds.length),
  };
}

/**
 * Where the missing points are: "It is 54 points short of 100: 25 from coverage (more
 * outlets) and 29 from velocity (fresher reports)." Null for a score of 100.
 */
export function scoreGap(x: ScoreExplanation): string | null {
  if (x.score >= 100) return null;
  const [coverage, velocity] = x.parts as [ScorePart, ScorePart];
  const gaps = [
    { pts: Math.round(coverage.max - coverage.points), why: 'coverage (more outlets)' },
    { pts: Math.round(velocity.max - velocity.points), why: 'velocity (fresher reports)' },
  ].filter((g) => g.pts > 0);
  if (!gaps.length) return null;
  const list = gaps.map((g) => `${g.pts} from ${g.why}`).join(' and ');
  return `It is ${100 - x.score} points short of 100: ${list}${x.parts[2]!.points === 0 ? ', or a matching Google search can add up to 15' : ''}.`;
}

/** One sentence on what drives the score most, for the explainer's lead. */
export function scoreLead(x: ScoreExplanation): string {
  const [coverage, velocity, search] = x.parts as [ScorePart, ScorePart, ScorePart];
  const share = (p: ScorePart) => p.points / p.max;
  const strengths: string[] = [];
  if (share(coverage) >= 0.75) strengths.push(`wide coverage (${x.outlets} outlets)`);
  if (share(velocity) >= 0.6) strengths.push('a burst of recent reports');
  if (search.points > 0) strengths.push('a matching Google search trend');
  const weak: string[] = [];
  if (share(coverage) < 0.6)
    weak.push(`only ${x.outlets === 1 ? 'one outlet' : `${x.outlets} outlets`} so far`);
  if (share(velocity) < 0.3) weak.push('little new coverage in the last few hours');
  const rank = `higher than ${x.percentile}% of the ${x.tracked.toLocaleString('en-US')} stories EarthViral is tracking`;
  if (strengths.length && weak.length)
    return `It scores ${x.score}, ${rank}: ${strengths.join(' and ')} lift it, while ${weak.join(' and ')} hold${weak.length === 1 ? 's' : ''} it back.`;
  if (strengths.length)
    return `It scores ${x.score}, ${rank}, driven by ${strengths.join(' and ')}.`;
  if (weak.length)
    return `It scores ${x.score}, ${rank}: ${weak.join(' and ')} keep${weak.length === 1 ? 's' : ''} it low.`;
  return `It scores ${x.score}, ${rank}, with moderate coverage and pace.`;
}

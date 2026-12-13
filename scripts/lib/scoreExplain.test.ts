/** "Why it scores N" (src/lib/scoreExplain.ts): points per part, peers, growth and the lead. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { explainScore, scoreGap, scoreLead } from '../../src/lib/scoreExplain.ts';
import { VAS, coverageScore } from '../../src/lib/scoring.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const BATCH = Date.parse('2026-12-13T08:19:00Z');

/** A story whose outlets first reported at the given hours before the batch. */
function story(
  score: number,
  outletHoursAgo: number[],
  opts: { velocity?: number; search?: number; publishers?: string[] } = {},
): ViralClusterStaticRecord {
  const names = opts.publishers ?? outletHoursAgo.map((_, i) => `Outlet ${i}`);
  const first = Math.max(...outletHoursAgo);
  return {
    viralScore: score,
    countryName: 'Indonesia',
    firstDetectedAt: new Date(BATCH - first * 3_600_000).toISOString(),
    lastUpdatedBatchAt: new Date(BATCH).toISOString(),
    signalBreakdown: {
      verifiedPublisherCount: outletHoursAgo.length,
      coverageVelocityScore: opts.velocity ?? 50,
      publicSearchSignalScore: opts.search ?? 0,
      confidenceLabel: 'Verified Multi-Source',
    },
    sources: outletHoursAgo.map((h, i) => ({
      publisherName: names[i]!,
      publishedAt: new Date(BATCH - h * 3_600_000).toISOString(),
    })),
  } as unknown as ViralClusterStaticRecord;
}

describe('score explainer', () => {
  test('parts add up to the score from the same constants as the batch', () => {
    const c = story(80, [30, 20, 10, 2], { velocity: 60, search: 52 });
    const x = explainScore(c, [c]);
    const [coverage, velocity, search] = x.parts;
    assert.equal(coverage!.points, VAS.weights.coverage * coverageScore(4));
    assert.equal(velocity!.points, VAS.weights.velocity * 60);
    assert.equal(search!.points, VAS.weights.searchBonus * 52);
    assert.deepEqual(
      x.parts.map((p) => p.max),
      [55, 45, 15],
    );
  });

  test('peers, growth, countries and speed', () => {
    const a = story(90, [10, 9, 8, 1], {
      publishers: ['Antara', 'Detik', 'Al Jazeera', 'Antara 2'],
    });
    const b = story(40, [50, 30, 20]); // third outlet after 30 h
    const c = story(20, [5]);
    const x = explainScore(a, [a, b, c]);
    assert.equal(x.percentile, 66); // 2 of 3 lower, rounded down
    assert.equal(x.outlets, 4);
    assert.equal(x.newOutlets24h, 4);
    assert.deepEqual(
      x.growth.map(([, n]) => n),
      [1, 2, 3, 4],
    );
    assert.deepEqual(x.countries, ['Indonesia']); // Antara and Detik; Al Jazeera is international
    assert.equal(x.international, 1);
    assert.equal(x.hoursToThird, 2);
    assert.equal(x.speedPercentile, 50); // b reached three outlets more slowly
    assert.equal(explainScore(c, [a, b, c]).hoursToThird, null);
  });

  test('the lead names what lifts and holds back a score, and where the points are', () => {
    const hot = story(97, [6, 5, 4, 3, 2, 1, 1, 0], { velocity: 95 });
    assert.match(scoreLead(explainScore(hot, [hot])), /wide coverage \(8 outlets\)/);
    const cold = story(35, [40, 30], { velocity: 10 });
    const x = explainScore(cold, [cold, hot]);
    assert.match(scoreLead(x), /only 2 outlets so far and little new coverage/);
    assert.match(
      scoreGap(x)!,
      /^It is 65 points short of 100: 25 from coverage .* and 41 from velocity/,
    );
  });
});

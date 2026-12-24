import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ABOUT_RULES_VERSION,
  aboutBackfillCandidates,
  couldBeForeign,
  recordSummaryInput,
} from './intelligence/aboutBackfill.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const NOW = '2026-12-24T00:00:00Z';
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

function story(
  slug: string,
  countryCode: string,
  titles: string[],
  extra: Partial<ViralClusterStaticRecord> = {},
): ViralClusterStaticRecord {
  return {
    slug,
    countryCode,
    headline: titles[0],
    viralScore: 50,
    lastUpdatedBatchAt: hoursAgo(3),
    signalBreakdown: {
      verifiedPublisherCount: titles.length,
      coverageVelocityScore: 10,
      publicSearchSignalScore: 0,
      confidenceLabel: 'Emerging Coverage',
    },
    sources: titles.map((t, i) => ({
      publisherName: `Outlet ${i}`,
      publisherDomain: `outlet${i}.example`,
      articleTitle: t,
      articleUrl: `https://outlet${i}.example/${slug}`,
      publishedAt: hoursAgo(4 + i),
      snippet: '',
    })),
    ...extra,
  } as ViralClusterStaticRecord;
}

const cricket = story('nz-v-india', 'SG', [
  'New Zealand crush India in fourth ODI',
  'India lose to New Zealand by 7 wickets',
]);
const local = story('sg-budget', 'SG', [
  'Singapore unveils budget measures',
  'Singapore budget: what you need to know',
]);

describe('story country backfill (T2.4)', () => {
  test('asks only about stories whose coverage could support a label', () => {
    assert.equal(couldBeForeign(cricket), true);
    assert.equal(couldBeForeign(local), false);
  });

  test('live, unlabelled, never asked; most viral first; capped per batch', () => {
    const labelled = story(
      'a',
      'SG',
      cricket.sources.map((s) => s.articleTitle),
      {
        aboutCountry: 'world',
      },
    );
    const asked = story(
      'b',
      'SG',
      cricket.sources.map((s) => s.articleTitle),
      {
        aboutCheckedAt: hoursAgo(6),
        aboutCheckedRules: ABOUT_RULES_VERSION,
      },
    );
    // Asked under older rules (no version stored): asked once more.
    const askedBefore = story(
      'e',
      'SG',
      cricket.sources.map((s) => s.articleTitle),
      {
        aboutCheckedAt: hoursAgo(6),
      },
    );
    const old = story(
      'c',
      'SG',
      cricket.sources.map((s) => s.articleTitle),
      {
        lastUpdatedBatchAt: hoursAgo(49),
      },
    );
    const hot = story(
      'd',
      'SG',
      cricket.sources.map((s) => s.articleTitle),
      { viralScore: 90 },
    );
    const picked = aboutBackfillCandidates(
      [cricket, askedBefore, local, labelled, asked, old, hot],
      NOW,
    );
    assert.deepEqual(
      picked.map((r) => r.slug),
      ['d', 'nz-v-india', 'e'],
    );
    assert.equal(aboutBackfillCandidates([cricket, hot], NOW, 1).length, 1);
  });

  test('the AI input keeps the publisher policy and the stored headline', () => {
    const input = recordSummaryInput(cricket)!;
    assert.equal(input.countryCode, 'SG');
    assert.equal(input.articles.length, 2);
    assert.equal(input.previousHeadline, cricket.headline);
    // Newest first.
    assert.equal(input.articles[0]!.title, 'New Zealand crush India in fourth ODI');
  });
});

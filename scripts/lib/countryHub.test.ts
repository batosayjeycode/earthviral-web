/** Country hub top block (T3.2): Top 5, intro sentence, stories that crossed borders. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { countryIntro, crossedBorders, topNow } from '../../src/lib/countryHub.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const NOW = '2026-12-21T12:00:00Z';
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
const source = (domain: string) => ({
  publisherName: domain,
  publisherDomain: domain,
  articleTitle: 't',
  articleUrl: `https://${domain}/a`,
  publishedAt: NOW,
});
let n = 0;
const story = (o: Partial<ViralClusterStaticRecord> & { outlets?: number }) =>
  ({
    id: `s${++n}`,
    countryCode: 'BR',
    countryName: 'Brazil',
    headline: `Story ${n}`,
    slug: `story-${n}`,
    canonicalPath: `/news/br/story-${n}/`,
    categorySlug: 'politics-government',
    viralScore: 50,
    firstDetectedAt: hoursAgo(2),
    lastUpdatedBatchAt: hoursAgo(1),
    metaDescription: 'm',
    aiSummaryBullets: ['The government said the plan would be debated in the coming weeks.'],
    aiContextParagraph:
      'Lawmakers from several parties said they would review the proposal and that the vote is expected before the end of the year, according to the reports.',
    entityTags: [],
    sources: Array.from({ length: o.outlets ?? 3 }, (_, i) => source(`o${i}.example`)),
    ...o,
  }) as unknown as ViralClusterStaticRecord;

describe('country hub top', () => {
  test('top 5 by score, current stories only', () => {
    const home = [10, 90, 40, 70, 20, 60, 80].map((viralScore) => story({ viralScore }));
    assert.deepEqual(
      topNow(home, home, NOW).map((s) => s.viralScore),
      [90, 80, 70, 60, 40],
    );
    // Stories without new coverage in 48 hours are not "right now", whatever their score.
    const stale = story({ viralScore: 99, lastUpdatedBatchAt: hoursAgo(49) });
    assert.equal(topNow([stale, ...home], home, NOW)[0]!.viralScore, 90);
    assert.deepEqual(topNow([stale], [stale], NOW), []);
  });

  test('intro: last 24 h vs the day before, leading topic, most-covered story', () => {
    const home = [
      story({ firstDetectedAt: hoursAgo(3), outlets: 12, headline: 'Senate Votes On Budget' }),
      story({ firstDetectedAt: hoursAgo(5) }),
      story({ firstDetectedAt: hoursAgo(30), categorySlug: 'sports' }),
      // Wider, but without coverage for two weeks: not "most widely reported" now.
      story({ firstDetectedAt: hoursAgo(400), lastUpdatedBatchAt: hoursAgo(300), outlets: 20 }),
    ];
    assert.equal(
      countryIntro('Brazil', home, NOW),
      '2 new stories surfaced in Brazil in the last 24 hours (1 the day before); the leading topic is Politics & Government. The most widely reported story: “Senate Votes On Budget”, from 12 outlets.',
    );
    const old = [story({ firstDetectedAt: hoursAgo(60), outlets: 1 })];
    assert.match(countryIntro('Brazil', old, NOW)!, /^No new stories surfaced .*from 1 outlet\.$/);
    assert.equal(countryIntro('Brazil', [], NOW), null);
  });

  test('crossed borders: only stories other countries cover, named', () => {
    const br = story({ headline: 'Lula Meets Milei In Buenos Aires', entityTags: [] });
    const lone = story({});
    // No cross-country match without shared names: nothing crossed.
    assert.deepEqual(
      crossedBorders([br, lone], [br, lone], (c) => c, NOW),
      [],
    );
  });

  test('crossed borders: a story that went quiet days ago is not "today"', () => {
    const tags = [
      { name: 'Warren Buffett', slug: 'warren-buffett' },
      { name: 'Berkshire Hathaway', slug: 'berkshire-hathaway' },
    ];
    const headline = 'Warren Buffett Dies At 96';
    const abroad = story({ countryCode: 'US', headline, entityTags: tags });
    const live = story({ headline, entityTags: tags });
    const quiet = { ...live, lastUpdatedBatchAt: hoursAgo(24 * 6) };
    assert.equal(crossedBorders([live], [live, abroad], (c) => c, NOW).length, 1);
    assert.deepEqual(
      crossedBorders([quiet], [quiet, abroad], (c) => c, NOW),
      [],
    );
  });
});

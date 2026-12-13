/** Country hub figures (src/lib/countryInsights.ts): shares, medians, outlets and names. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { countryInsights, median, MIN_INSIGHT_STORIES } from '../../src/lib/countryInsights.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-01T00:00:00Z');

/** A story with outlets reporting at the given hours after its first report. */
function story(
  code: string,
  i: number,
  outletHours: number[],
  opts: { category?: string; search?: number; tags?: string[] } = {},
): ViralClusterStaticRecord {
  const start = T0 + i * 3_600_000;
  return {
    countryCode: code,
    canonicalPath: `/news/${code}/story-${i}/`,
    headline: `Story ${i}`,
    viralScore: 50,
    categorySlug: opts.category ?? 'politics-government',
    firstDetectedAt: new Date(start).toISOString(),
    signalBreakdown: { publicSearchSignalScore: opts.search ?? 0 },
    entityTags: (opts.tags ?? []).map((t) => ({ name: t, slug: t.toLowerCase() })),
    sources: outletHours.map((h, j) => ({
      publisherName: `Outlet ${j}`,
      publishedAt: new Date(start + h * 3_600_000).toISOString(),
    })),
  } as unknown as ViralClusterStaticRecord;
}

describe('country insights', () => {
  test('median of odd and even lists; null when empty', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
    assert.equal(median([]), null);
  });

  test('hidden below the minimum number of stories', () => {
    const few = Array.from({ length: MIN_INSIGHT_STORIES - 1 }, (_, i) => story('id', i, [0, 1]));
    assert.equal(countryInsights(few, few), null);
  });

  test('shares, medians and lists compare the country with all stories', () => {
    // Indonesia: 10 stories, half with three outlets (third after 2 h), 4 sports, 3 search matches.
    const id = Array.from({ length: 10 }, (_, i) =>
      story('id', i, i < 5 ? [0, 1, 2] : [0, 1], {
        category: i < 4 ? 'sports' : 'politics-government',
        search: i < 3 ? 40 : 0,
        tags: i < 3 ? ['Prabowo'] : [],
      }),
    );
    // Elsewhere: 10 two-outlet politics stories, no search matches; one reaches a third at 10 h.
    const other = Array.from({ length: 10 }, (_, i) =>
      story('gb', 100 + i, i === 0 ? [0, 1, 10] : [0, 1]),
    );
    const x = countryInsights(id, [...id, ...other])!;
    assert.equal(x.stories, 10);
    assert.equal(x.wideShare, 50);
    assert.equal(x.globalWideShare, 30); // 6 of 20
    assert.equal(x.medianOutlets, 2.5);
    assert.equal(x.hoursToThird, 2);
    assert.equal(x.globalHoursToThird, 2); // five at 2 h, one at 10 h
    assert.equal(x.searchShare, 30);
    assert.equal(x.globalSearchShare, 15);
    assert.deepEqual(
      x.categories.map((c) => [c.slug, c.share, c.globalShare]),
      [
        ['politics-government', 60, 80],
        ['sports', 40, 20],
      ],
    );
    assert.equal(x.standout?.slug, 'sports');
    assert.deepEqual(x.outlets[0], { publisherName: 'Outlet 0', stories: 10, first: 10 });
    assert.deepEqual(x.names, [{ name: 'Prabowo', slug: 'prabowo', stories: 3 }]);
    assert.equal(x.widest.length, 3);
    assert.ok(x.widest.every((c) => c.sources.length === 3));
  });
});

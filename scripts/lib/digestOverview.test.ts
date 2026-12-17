/** /digest/ layout (src/lib/digest.ts digestOverview): latest week in full, older days by month. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { digestOverview, type DigestDay } from '../../src/lib/digest.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const story = (countryCode: string, viralScore: number) =>
  ({
    countryCode,
    viralScore,
    headline: `${countryCode} ${viralScore}`,
  }) as ViralClusterStaticRecord;
const day = (d: string, stories: ViralClusterStaticRecord[]): DigestDay => ({
  day: d,
  path: `/digest/${d}/`,
  stories,
  countryCount: new Set(stories.map((s) => s.countryCode)).size,
  lastmod: `${d}T00:00:00Z`,
});

// Newest first, as getDigestDays returns them.
const days = [
  day('2026-12-03', [story('ID', 80), story('US', 40)]),
  day('2026-12-02', [story('GB', 95), story('ID', 50), story('JP', 30)]),
  day('2026-12-01', [story('US', 60)]),
  day('2026-11-30', [story('BR', 70)]),
  day('2026-11-29', [story('KE', 20)]),
];

describe('digest overview', () => {
  const o = digestOverview(days, 2);

  test('the newest days are shown in full; every other day is in the archive', () => {
    assert.deepEqual(
      o.recent.map((d) => d.day),
      ['2026-12-03', '2026-12-02'],
    );
    const archived = o.archive.flatMap((m) => m.days.map((d) => d.day));
    assert.deepEqual(archived, ['2026-12-01', '2026-11-30', '2026-11-29']);
    assert.equal(o.recent.length + archived.length, days.length, 'no day is dropped');
  });

  test('the archive is grouped by month, newest first, with totals', () => {
    assert.deepEqual(
      o.archive.map((m) => [m.month, m.label, m.days.length, m.stories]),
      [
        ['2026-12', 'December 2026', 1, 1],
        ['2026-11', 'November 2026', 2, 2],
      ],
    );
  });

  test('the summary covers the recent days only', () => {
    assert.equal(o.recentStats?.stories, 5);
    assert.equal(o.recentStats?.countries, 4);
    assert.equal(o.recentStats?.busiest.day, '2026-12-02');
    assert.equal(o.recentStats?.top.headline, 'GB 95');
  });

  test('no days: nothing to show', () => {
    assert.deepEqual(digestOverview([]), { recent: [], archive: [], recentStats: null });
  });
});

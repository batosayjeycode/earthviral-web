/** Daily digest grouping: WIB day boundaries, the minimum-size rule and ranking. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  BALANCED_DIGEST_FROM,
  DIGEST_TOP,
  MIN_DIGEST_STORIES,
  buildDigestDays,
  formatDayLong,
  wibDay,
} from '../../src/lib/digest.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

let seq = 0;
const story = (firstDetectedAt: string, viralScore: number, countryCode = 'ID') =>
  ({
    id: `s${++seq}`,
    countryCode,
    headline: `Unrelated story ${seq}`,
    entityTags: [],
    viralScore,
    firstDetectedAt,
    lastUpdatedBatchAt: firstDetectedAt,
    sources: [],
  }) as unknown as ViralClusterStaticRecord;

describe('balanced Top 10 (from BALANCED_DIGEST_FROM)', () => {
  // 6 Indonesian stories outscore 6 from other countries; ranked by score alone, the Top 10
  // would be 6 ID + 4 others.
  const day = (date: string) => [
    ...Array.from({ length: 6 }, (_, i) => story(`${date}T03:00:00Z`, 90 - i, 'ID')),
    ...['MY', 'SG', 'IN', 'AU', 'GB', 'US'].map((cc, i) => story(`${date}T03:00:00Z`, 60 - i, cc)),
  ];
  const perCountry = (stories: ViralClusterStaticRecord[]) =>
    stories.slice(0, DIGEST_TOP).filter((c) => c.countryCode === 'ID').length;

  test('days before it keep the score ranking their summaries describe', () => {
    const [d] = buildDigestDays(day('2026-12-17'));
    assert.ok('2026-12-17' < BALANCED_DIGEST_FROM);
    assert.equal(perCountry(d!.stories), 6);
  });

  test('from it on, at most 2 per country in the Top 10, every story still listed', () => {
    const stories = day(BALANCED_DIGEST_FROM);
    const [d] = buildDigestDays(stories);
    // 2 ID + the 6 others = 8: the cap is relaxed to fill 10 before the list runs short.
    assert.equal(perCountry(d!.stories), 4);
    assert.equal(d!.stories.length, stories.length);
    // Top 10 in score order, the relaxed-cap fillers (88, 87) included.
    assert.deepEqual(
      d!.stories.slice(0, DIGEST_TOP).map((c) => c.viralScore),
      [90, 89, 88, 87, 60, 59, 58, 57, 56, 55],
    );
  });
});

describe('daily digest', () => {
  test('days follow WIB (UTC+7)', () => {
    assert.equal(wibDay('2026-11-22T16:59:59Z'), '2026-11-22');
    assert.equal(wibDay('2026-11-22T17:00:00Z'), '2026-11-23');
    assert.equal(formatDayLong('2026-11-03'), 'November 3, 2026');
  });

  test('groups by day, newest first, skips thin days and ranks by score', () => {
    const full = Array.from({ length: MIN_DIGEST_STORIES }, (_, i) =>
      story('2026-11-21T03:00:00Z', 40 + i, i % 2 ? 'ID' : 'MY'),
    );
    const newer = Array.from({ length: MIN_DIGEST_STORIES }, () =>
      story('2026-11-22T03:00:00Z', 50),
    );
    const thin = [story('2026-11-20T03:00:00Z', 99)];
    const days = buildDigestDays([...full, ...thin, ...newer]);

    assert.deepEqual(
      days.map((d) => d.day),
      ['2026-11-22', '2026-11-21'],
    );
    const [, older] = days;
    assert.ok(older);
    assert.equal(older.path, '/digest/2026-11-21/');
    assert.equal(older.stories[0]?.viralScore, 40 + MIN_DIGEST_STORIES - 1);
    assert.equal(older.countryCount, 2);
  });

  test('a day that drops out redirects to /digest/ until it comes back', async () => {
    const { mergeRetired, retiredDigestDays } = await import('./builders/writeStaticJson.ts');
    const day = (iso: string) => Array.from({ length: MIN_DIGEST_STORIES }, () => story(iso, 50));
    const kept = day('2026-11-22T03:00:00Z');
    const dropping = day('2026-11-21T03:00:00Z');
    const at = '2026-11-24T00:00:00Z';

    // One story fewer leaves the 21st under the minimum; the 22nd stays live.
    const retired = retiredDigestDays([...kept, ...dropping], [...kept, ...dropping.slice(1)], at);
    assert.deepEqual(retired, [
      { path: '/digest/2026-11-21/', redirectTo: '/digest/', retiredAt: at },
    ]);

    const now = new Date(at);
    assert.equal(mergeRetired([], retired, new Set(), now).length, 1);
    // Live again (e.g. a merge moved stories back): the redirect must not shadow the page.
    assert.equal(mergeRetired(retired, [], new Set(['/digest/2026-11-21/']), now).length, 0);
  });
});

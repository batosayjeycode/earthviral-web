/** "Rising now": outlet counting in the batch and the site's list rules. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  RISING_LIMIT,
  RISING_MAX_PER_COUNTRY,
  isRising,
  risingSinceKind,
  risingSinceLabel,
  risingStories,
} from '../../src/lib/rising.ts';
import { FALLBACK_MARKER } from '../../src/lib/summary.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';
import { newOutletCount, type WorkingCluster } from './intelligence/deduplicateAndCluster.ts';

let seq = 0;
const story = (newOutlets: number | null, viralScore = 50, fallback = false) =>
  ({
    id: `s${String(++seq).padStart(3, '0')}`,
    countryCode: 'ID',
    headline: `Unrelated story ${seq}`,
    firstDetectedAt: '2026-11-29T08:00:00Z',
    entityTags: [],
    sources: [],
    viralScore,
    whyItIsViral: fallback ? FALLBACK_MARKER : 'Written by AI.',
    aiContextParagraph: fallback ? FALLBACK_MARKER : 'Written by AI.',
    ...(newOutlets === null ? {} : { rising: { newOutlets, since: '2026-11-29T11:18:00Z' } }),
  }) as unknown as ViralClusterStaticRecord;

describe('newOutletCount', () => {
  test('counts distinct outlets among new articles only', () => {
    const article = (publisherDomain: string, isNew: boolean) => ({ publisherDomain, isNew });
    const cluster = {
      articles: [
        article('a.com', false),
        article('b.com', true),
        article('b.com', true), // same outlet twice → once
        article('c.com', true),
        article('a.com', true), // already covered it, reported again → counts
      ],
    } as unknown as WorkingCluster;
    assert.equal(newOutletCount(cluster), 3);
  });
});

describe('rising stories', () => {
  test('need at least 2 new outlets and AI-written text', () => {
    assert.equal(isRising(story(null)), false);
    assert.equal(isRising(story(1)), false);
    assert.equal(isRising(story(2)), true);
    assert.equal(isRising(story(9, 80, true)), false);
  });

  test('sorted by new outlets, then score, capped at RISING_LIMIT', () => {
    const a = story(3, 40);
    const b = story(5, 30);
    const c = story(3, 90);
    assert.deepEqual(risingStories([a, story(1), b, c]), [b, c, a]);
    const many = Array.from({ length: RISING_LIMIT + 5 }, () => story(2));
    assert.equal(risingStories(many).length, RISING_LIMIT);
  });

  test('at most RISING_MAX_PER_COUNTRY per country while other countries are rising', () => {
    const from = (countryCode: string, newOutlets: number) =>
      ({ ...story(newOutlets), countryCode }) as ViralClusterStaticRecord;
    // The list that read ID+4 US+4 GB+4 ID+3 RU+3 IN+3, with a third Indonesian story.
    const id = [from('ID', 4), from('ID', 3), from('ID', 3)];
    const others = [from('US', 4), from('GB', 4), from('RU', 3), from('IN', 3)];
    const list = risingStories([...id, ...others]);
    assert.equal(list.length, RISING_LIMIT);
    assert.equal(list.filter((c) => c.countryCode === 'ID').length, RISING_MAX_PER_COUNTRY);
    assert.deepEqual(
      list.map((c) => c.rising!.newOutlets),
      [4, 4, 4, 3, 3, 3],
      'still ranked by new outlets',
    );
    // Only one country rising: the list is filled rather than left short.
    const onlyId = Array.from({ length: 4 }, () => from('ID', 2));
    assert.equal(risingStories(onlyId).length, 4);
  });

  test('one story per event: the same event rising in several countries shows once', () => {
    const event = (countryCode: string, newOutlets: number) =>
      ({
        ...story(newOutlets, 70),
        countryCode,
        headline: 'Warren Buffett Dies At 96 As Berkshire Hathaway Pays Tribute',
        entityTags: [
          { name: 'Warren Buffett', slug: 'warren-buffett' },
          { name: 'Berkshire Hathaway', slug: 'berkshire-hathaway' },
        ],
      }) as ViralClusterStaticRecord;
    const us = event('US', 6);
    const au = event('AU', 4);
    const other = story(3);
    assert.deepEqual(risingStories([au, us, other]), [us, other]);
    // Matches can come from a larger set than the candidates (the site passes every story).
    assert.deepEqual(risingStories([au, other], [au, us, other]), [au, other]);
  });

  test('the "since" time names the day once the previous batch is long ago', () => {
    assert.equal(risingSinceLabel('2026-11-29T11:18:00Z', '2026-11-29T14:18:00Z'), '18:18 WIB');
    assert.equal(
      risingSinceLabel('2026-11-28T11:18:00Z', '2026-11-29T14:18:00Z'),
      'Nov 28, 18:18 WIB',
    );
    // The browser re-renders the same shape in the reader's zone.
    assert.equal(risingSinceKind('2026-11-29T11:18:00Z', '2026-11-29T14:18:00Z'), 'time');
    assert.equal(risingSinceKind('2026-11-28T11:18:00Z', '2026-11-29T14:18:00Z'), 'daytime');
  });
});

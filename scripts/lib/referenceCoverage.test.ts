import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  POOL_HOURS,
  findUsUkCoverage,
  indexPool,
  updatePool,
} from '../../src/lib/referenceCoverage.ts';
import type { ReferenceHeadline, ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-25T12:00:00Z');
const at = (h: number) => new Date(T0 + h * 3_600_000).toISOString().replace('.000Z', 'Z');
let n = 0;
const headline = (title: string, hours = 0, domain = 'bbc.com'): ReferenceHeadline => ({
  title,
  url: `https://${domain}/${++n}`,
  publisherDomain: domain,
  publishedAt: at(hours),
});
const story = (cc: string, title: string, tags: string[] = [], hours = 0) =>
  ({
    countryCode: cc,
    headline: title,
    firstDetectedAt: at(hours),
    entityTags: tags.map((name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, '-') })),
  }) as unknown as ViralClusterStaticRecord;

// Filler so that seasonal words are common in the pool, as in a real December pool.
const filler = Array.from({ length: 14 }, (_, i) =>
  headline(`Christmas traffic warning number ${i} as roads fill`, -i),
);

describe('US/UK headline pool', () => {
  test('keeps POOL_HOURS of headlines, once each, oldest first', () => {
    const old = headline('Old news', -POOL_HOURS - 1);
    const a = headline('A', -2);
    const pool = updatePool([old, a], [a, headline('B', -1)], at(0));
    assert.deepEqual(
      pool.map((h) => h.title),
      ['A', 'B'],
    );
  });

  test('a story matches a headline sharing three uncommon words (names, events)', () => {
    const bbc = headline('Ousted Bangladesh PM Sheikh Hasina plans to return home on Saturday', 2);
    const all = [
      story('BD', 'Sheikh Hasina Says She Plans to Return Home to Bangladesh', ['Sheikh Hasina']),
    ];
    const index = indexPool([...filler, bbc], all);
    assert.equal(findUsUkCoverage(all[0]!, index)?.url, bbc.url);
  });

  test('common seasonal words are not evidence (Indonesian Christmas traffic ≠ UK roads)', () => {
    const all = [
      story('ID', 'Polri Monitors Christmas Traffic Flow Across Indonesia Roads', ['Polri']),
    ];
    const index = indexPool(filler, all);
    assert.equal(findUsUkCoverage(all[0]!, index), undefined);
  });

  test('only within three days of the story', () => {
    const late = headline('Ousted Bangladesh PM Sheikh Hasina plans to return home', 80);
    const all = [story('BD', 'Sheikh Hasina Says She Plans to Return Home', ['Sheikh Hasina'])];
    assert.equal(findUsUkCoverage(all[0]!, indexPool([late], all)), undefined);
  });
});

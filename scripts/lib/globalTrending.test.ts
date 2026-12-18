/** Homepage "Global Trending Topics" selection (src/lib/globalTrending.ts, PLAN.md T1.4). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { alsoCoveredIn, selectGlobalTrending } from '../../src/lib/globalTrending.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-17T00:00:00Z');
let n = 0;

function story(
  countryCode: string,
  viralScore: number,
  headline = `Unrelated local story number ${++n} about topic${n}`,
  tags: string[] = [`tag-${n}`],
): ViralClusterStaticRecord {
  n++;
  return {
    id: `${countryCode.toLowerCase()}-${n}`,
    countryCode,
    countryName: countryCode,
    canonicalPath: `/news/${countryCode.toLowerCase()}/story-${n}/`,
    headline,
    viralScore,
    firstDetectedAt: new Date(T0).toISOString(),
    entityTags: tags.map((name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, '-') })),
    sources: [],
  } as unknown as ViralClusterStaticRecord;
}

const codes = (picks: ReturnType<typeof selectGlobalTrending>) =>
  picks.map((p) => p.story.countryCode);

describe('global trending selection', () => {
  test('at most two stories per country, filled from the next countries by score', () => {
    const all = [
      story('ID', 100),
      story('ID', 90),
      story('ID', 85),
      story('US', 99),
      story('US', 95),
      story('US', 84),
      story('IN', 97),
      story('IN', 92),
      story('IN', 80),
      story('BR', 83),
      story('GB', 70),
      story('KE', 60),
    ];
    const picks = selectGlobalTrending(all, all, { size: 9 });
    assert.equal(picks.length, 9);
    for (const code of ['ID', 'US', 'IN'])
      assert.equal(codes(picks).filter((c) => c === code).length, 2, code);
    assert.deepEqual(
      picks.map((p) => p.story.viralScore),
      [100, 99, 97, 95, 92, 90, 83, 70, 60],
      'ranked by score',
    );
  });

  test('one card per event: the top story stands for the others, which are listed', () => {
    const tags = ['Epstein Files', 'Congress Veto Override'];
    const us = story(
      'US',
      99,
      'US Congress Overrides Trump Veto To Enact Epstein Files Bill',
      tags,
    );
    const br = story(
      'BR',
      88,
      'US Congress Overrides Trump Veto On Disclosure Of Epstein Files',
      tags,
    );
    const fr = story('FR', 80, 'US House Votes To Override Trump Veto On Epstein Files', tags);
    const other = story('JP', 50);
    const all = [us, br, fr, other];
    const picks = selectGlobalTrending(all, all, { size: 9 });
    assert.deepEqual(
      picks.map((p) => p.story),
      [us, other],
    );
    assert.deepEqual(picks[0]!.alsoIn, ['BR', 'FR'], 'other countries, highest score first');
    assert.deepEqual(picks[1]!.alsoIn, []);
  });

  test('a short list relaxes the country cap, but never repeats an event', () => {
    const tags = ['Raoni Metuktire', 'Kayapo'];
    const a = story('BR', 90, 'Indigenous Leader Raoni Metuktire Dies At 94', tags);
    const b = story('AU', 85, 'Brazil Indigenous Leader Raoni Metuktire Dies Aged 94', tags);
    const all = [a, b, story('BR', 80), story('BR', 70), story('BR', 60)];
    const picks = selectGlobalTrending(all, all, { size: 9, maxPerCountry: 2 });
    assert.equal(picks.length, 4, 'every BR story, but not the AU copy of the same event');
    assert.deepEqual(
      picks.map((p) => p.story.viralScore),
      [90, 80, 70, 60],
      'score order, the stories added past the cap included',
    );
    assert.ok(!picks.some((p) => p.story === b));
  });

  test('candidates can be a subset of the stories matches are computed on', () => {
    const tags = ['Bank Of England', 'Base Rate'];
    const gb = story('GB', 70, 'Bank Of England Holds Base Rate At Four Percent', tags);
    const au = story('AU', 60, 'Bank Of England Holds Base Rate In Surprise Decision', tags);
    // The AU story isn't a homepage candidate (e.g. a fallback summary), yet is still listed.
    assert.deepEqual(selectGlobalTrending([gb], [gb, au])[0]!.alsoIn, ['AU']);
    assert.deepEqual(alsoCoveredIn(gb, [gb, au]), ['AU']);
  });
});

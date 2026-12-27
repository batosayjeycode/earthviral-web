/** Homepage "Global Trending Topics" selection (src/lib/globalTrending.ts, PLAN.md T1.4). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  alsoCoveredIn,
  diverseByCountry,
  hubOrder,
  selectGlobalTrending,
} from '../../src/lib/globalTrending.ts';
import { buildInternalLinks } from './intelligence/buildInternalLinks.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-17T00:00:00Z');
let n = 0;

function story(
  countryCode: string,
  viralScore: number,
  headline = `Story about topic${++n}`,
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
    // Only the stories past the cap are marked: the dist test allows a third card only so.
    assert.deepEqual(
      picks.map((p) => !!p.relaxed),
      [false, false, true, true],
    );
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

describe('multi-country hubs and sidebars (Indonesia skew)', () => {
  test('category and region hubs: top 12 at most two per country, then the rest by score', () => {
    // One country with the most feeds outscores the rest, as Indonesia did on Crime & Law.
    const list = [
      ...[99, 98, 97, 96, 95, 94, 93, 92].map((s) => story('ID', s)),
      ...[80, 79, 78].map((s) => story('GB', s)),
      ...[70, 69].map((s) => story('US', s)),
      ...[60, 59].map((s) => story('IN', s)),
      story('BR', 50),
      story('KE', 40),
      story('JP', 39),
      story('NG', 38),
    ];
    const ordered = diverseByCountry(list, list);
    assert.equal(ordered.length, list.length, 'nothing dropped');
    const top = ordered.slice(0, 12);
    const per = (code: string) => top.filter((s) => s.countryCode === code).length;
    // 2 each from ID, GB, US, IN, then BR, KE, JP and NG.
    assert.equal(per('ID'), 2);
    for (const code of ['BR', 'KE', 'JP', 'NG']) assert.equal(per(code), 1, code);
    // Below the top block, plain score order.
    const rest = ordered.slice(12).map((s) => s.viralScore);
    assert.deepEqual(
      rest,
      [...rest].sort((a, b) => b - a),
    );
  });

  test('holiday lull: earlier stories filling the top 12 keep the cap, counting live ones', () => {
    const at = (s: ViralClusterStaticRecord, hoursAgo: number) =>
      ({
        ...s,
        lastUpdatedBatchAt: new Date(T0 - hoursAgo * 3_600_000).toISOString(),
      }) as ViralClusterStaticRecord;
    // 7 live stories (two from GB already), then quiet ones led by GB and ID.
    const live = ['ID', 'CN', 'GB', 'GB', 'ID', 'KE', 'MX'].map((c, i) => at(story(c, 90 - i), 1));
    const earlier = [
      ...[89, 88, 87].map((v) => at(story('GB', v), 200)),
      ...[86, 85].map((v) => at(story('ID', v), 200)),
      ...[50, 49, 48, 47, 46].map((v, i) => at(story(['JP', 'AE', 'NL', 'FR', 'BR'][i]!, v), 200)),
    ];
    const list = [...live, ...earlier];
    const { ordered, relaxed } = hubOrder(list, list, new Date(T0).toISOString());
    assert.equal(ordered.length, list.length, 'nothing dropped');
    assert.deepEqual(ordered.slice(0, 7), live, 'live stories first');
    const top = ordered.slice(0, 12).map((s) => s.countryCode);
    for (const code of ['GB', 'ID']) assert.equal(top.filter((c) => c === code).length, 2, code);
    assert.equal(relaxed.size, 0, 'enough countries: nothing past the cap');
    assert.deepEqual(top.slice(7), ['JP', 'AE', 'NL', 'FR', 'BR']);
  });

  test('"More viral in [category]" sidebar: three different countries', () => {
    const self = story('GB', 50, 'Floods hit northern England');
    const others = [
      story('ID', 95, 'Floods hit Jakarta'),
      story('ID', 94, 'Floods hit Bandung'),
      story('ID', 93, 'Floods hit Bogor'),
      story('IN', 40, 'Floods hit Kerala'),
      story('BR', 30, 'Floods hit Porto Alegre'),
    ];
    const all = [self, ...others].map((c) => ({
      ...c,
      slug: c.id,
      categorySlug: 'disasters-world-events',
      lastUpdatedBatchAt: new Date(T0).toISOString(),
    })) as ViralClusterStaticRecord[];
    buildInternalLinks(all, new Date(T0));
    const countries = all[0]!.relatedInCategorySlugs.map((s) => s.slice(0, 2));
    assert.deepEqual(countries, ['id', 'in', 'br']);
  });
});

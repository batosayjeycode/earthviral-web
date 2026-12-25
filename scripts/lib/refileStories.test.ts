import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  MAX_REFILES_PER_BATCH,
  misfiledCountry,
  refileMisfiled,
  refileStory,
} from './intelligence/refileStories.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const HOME: Record<string, string | null> = {
  'folha.uol.com.br': 'BR',
  'cnnbrasil.com.br': 'BR',
  'stuff.co.nz': 'NZ',
  'bbc.com': null,
};
const homeOf = (d: string) => (d in HOME ? HOME[d] : undefined);

function story(cc: string, slug: string, titles: Array<[string, string]>, extra = {}) {
  return {
    id: `${cc.toLowerCase()}-20261223-${slug}`,
    slug,
    canonicalPath: `/news/${cc.toLowerCase()}/${slug}/`,
    countryCode: cc,
    countryName: cc,
    countrySlug: cc.toLowerCase(),
    region: 'X',
    headline: titles[0]![1],
    sources: titles.map(([domain, title]) => ({
      publisherName: domain,
      publisherDomain: domain,
      articleTitle: title,
      articleUrl: `https://${domain}/${title.length}`,
      publishedAt: '2026-12-23T10:00:00Z',
    })),
    ...extra,
  } as unknown as ViralClusterStaticRecord;
}

const dias = story('NZ', 'wellington-dias-senate-leadership-change', [
  ['folha.uol.com.br', 'Wellington Dias deixará Ministério do Desenvolvimento Social'],
  ['cnnbrasil.com.br', 'Wellington Dias deixará ministério para ser líder do governo'],
]);

describe('refiling misfiled stories', () => {
  test('every known source files elsewhere: the story moves there', () => {
    assert.equal(misfiledCountry(dias, homeOf), 'BR');
    const moved = refileStory({ ...dias, aboutCountry: 'world' }, 'BR');
    assert.equal(moved.canonicalPath, '/news/br/wellington-dias-senate-leadership-change/');
    assert.equal(moved.slug, dias.slug);
    assert.equal(moved.id, 'br-20261223-wellington-dias-senate-leadership-change');
    assert.equal(moved.countryName, 'Brazil');
    assert.equal(moved.countrySlug, 'brazil');
    assert.equal(moved.aboutCountry, undefined, 'its label is decided again');
  });

  test('one source still filing home, or none known: the story stays', () => {
    const mixed = story('NZ', 'mixed', [
      ['folha.uol.com.br', 'Wellington Dias deixará Ministério'],
      ['stuff.co.nz', 'Wellington council approves budget'],
    ]);
    assert.equal(misfiledCountry(mixed, homeOf), undefined);
    const unknown = story('NZ', 'unknown', [['gdelt.example', 'Wellington Dias deixará']]);
    assert.equal(misfiledCountry(unknown, homeOf), undefined);
    const home = story('NZ', 'home', [['stuff.co.nz', 'Floods hit Wellington']]);
    assert.equal(misfiledCountry(home, homeOf), undefined);
  });

  test('more candidates than the cap: nothing moves (a rule change to review)', () => {
    const many = Array.from({ length: MAX_REFILES_PER_BATCH + 1 }, (_, i) =>
      story(
        'NZ',
        `s${i}`,
        dias.sources.map((s) => [s.publisherDomain, s.articleTitle]),
      ),
    );
    const held = refileMisfiled(many, homeOf);
    assert.equal(held.moved.length, 0);
    assert.equal(held.held, MAX_REFILES_PER_BATCH + 1);
    const one = refileMisfiled([dias], homeOf);
    assert.equal(one.moved.length, 1);
    assert.equal(one.records[0]!.countryCode, 'BR');
  });
});

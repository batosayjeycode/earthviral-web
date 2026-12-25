/** Global Blindspots (src/lib/blindspots.ts, PLAN.md T2.6): selection rules and wording. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  BLINDSPOT_NOTE,
  blindspots,
  homeBlindspots,
  isBlindspot,
  isReferenceOutlet,
} from '../../src/lib/blindspots.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-13T00:00:00Z');
const at = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();
let n = 0;

function story(
  countryCode: string,
  headline: string,
  opts: { score?: number; outlets?: number; hours?: number; tags?: string[] } = {},
): ViralClusterStaticRecord {
  const { score = 90, outlets = 6, hours = 0, tags = [`tag-${++n}`] } = opts;
  n++;
  return {
    id: `${countryCode}-${n}`,
    countryCode,
    countryName: countryCode,
    canonicalPath: `/news/${countryCode.toLowerCase()}/story-${n}/`,
    headline,
    viralScore: score,
    firstDetectedAt: at(hours),
    aiSummaryBullets: ['An English summary of the story.'],
    aiContextParagraph: 'Written by AI in English about the story.',
    entityTags: tags.map((name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, '-') })),
    sources: Array.from({ length: outlets }, (_, i) => ({
      publisherName: `Outlet ${i}`,
      publisherDomain: `outlet${i}.example`,
      articleTitle: headline,
      articleUrl: `https://outlet${i}.example/${n}`,
      publishedAt: at(hours + i),
    })),
  } as unknown as ViralClusterStaticRecord;
}

describe('global blindspots', () => {
  test('a big story abroad with no US or UK coverage qualifies', () => {
    const mine = story('IN', 'Chinakuri Mine Blast Death Toll Reaches Forty-Two', {
      tags: ['Chinakuri'],
    });
    assert.ok(isBlindspot(mine, [mine]));
  });

  test('too small, a US or UK story itself, or covered in the US/UK: not a blindspot', () => {
    const small = story('IN', 'Local Festival Draws Crowds', { score: 69 });
    const few = story('IN', 'Local Market Reopens After Repairs', { outlets: 4 });
    const us = story('US', 'Senate Passes Spending Bill');
    assert.ok(!isBlindspot(small, [small]));
    assert.ok(!isBlindspot(few, [few]));
    assert.ok(!isBlindspot(us, [us]));

    // A GB story sharing a specific tag within three days rules it out, even without a match.
    const quake = story('JP', 'Magnitude 7.2 Earthquake Strikes Off Hokkaido', {
      tags: ['Hokkaido'],
    });
    const gb = story('GB', 'Tsunami Warning Lifted For Northern Japan', {
      hours: 30,
      tags: ['Hokkaido'],
    });
    assert.ok(!isBlindspot(quake, [quake, gb]));
    // The same GB story a week later says nothing about this week's coverage.
    const later = story('GB', 'Tsunami Warning Lifted For Northern Japan', {
      hours: 24 * 7,
      tags: ['Hokkaido'],
    });
    assert.ok(isBlindspot(quake, [quake, later]));
  });

  test('a story citing a US or UK outlet is never a blindspot (BBC World, GDELT, .uk)', () => {
    for (const domain of ['bbc.com', 'theguardian.com', 'npr.org', 'cbsnews.com', 'mirror.co.uk']) {
      const c = story('RU', 'Finland shoots down unmanned object near Russian border');
      c.sources[2] = { ...c.sources[2]!, publisherDomain: domain };
      assert.equal(isBlindspot(c, [c]), false, domain);
    }
    assert.equal(isReferenceOutlet('aljazeera.com'), false);
    assert.equal(isReferenceOutlet('detik.com'), false);
    const clean = story('RU', 'Finland shoots down unmanned object near Russian border');
    assert.equal(isBlindspot(clean, [clean]), true);
  });

  test('a story a US or UK headline matched (no story of its own) is never a blindspot', () => {
    const c = story('BD', 'Sheikh Hasina plans to return home');
    assert.equal(isBlindspot(c, [c]), true);
    c.usUkCoverage = {
      title: 'Ousted Bangladesh PM Sheikh Hasina plans to return home',
      url: 'https://www.theguardian.com/x',
      publisherDomain: 'theguardian.com',
      publishedAt: '2026-12-13T02:00:00Z',
    };
    assert.equal(isBlindspot(c, [c]), false);
  });

  test('one story per country, highest score first', () => {
    const a = story('ID', 'Floods Hit Bekasi', { score: 89, tags: ['Bekasi'] });
    const b = story('ID', 'Showroom Owner Shot In Depok', { score: 90, tags: ['Depok'] });
    const c = story('IN', 'Chinakuri Mine Blast', { score: 92, tags: ['Chinakuri'] });
    assert.deepEqual(
      blindspots([a, b, c], [a, b, c]).map((s) => s.headline),
      ['Chinakuri Mine Blast', 'Showroom Owner Shot In Depok'],
    );
  });

  test('the homepage strip hides below two stories', () => {
    const one = story('IN', 'Chinakuri Mine Blast', { tags: ['Chinakuri'] });
    assert.deepEqual(homeBlindspots([one], [one], at(24)), []);
    const two = story('JP', 'Hokkaido Earthquake', { tags: ['Hokkaido'] });
    assert.equal(homeBlindspots([one, two], [one, two], at(24)).length, 2);
    // Older than a week: not on the homepage.
    assert.deepEqual(homeBlindspots([one, two], [one, two], at(24 * 9)), []);
  });

  test('wording: a claim about EarthViral data, never about "Western media"', () => {
    assert.match(BLINDSPOT_NOTE, /US and UK stories EarthViral tracks/);
    assert.doesNotMatch(BLINDSPOT_NOTE, /western|ignor|media blackout|censor/i);
  });
});

/** Related coverage in other countries (src/lib/crossCountry.ts): matching rules. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { crossCountryMatches, relatedCoverage } from '../../src/lib/crossCountry.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-01T00:00:00Z');
let n = 0;

function story(
  countryCode: string,
  headline: string,
  tags: string[],
  hours = 0,
  viralScore = 50,
  lastSourceHours = hours,
): ViralClusterStaticRecord {
  n++;
  return {
    countryCode,
    countryName: countryCode,
    canonicalPath: `/news/${countryCode.toLowerCase()}/story-${n}/`,
    headline,
    viralScore,
    firstDetectedAt: new Date(T0 + hours * 3_600_000).toISOString(),
    entityTags: tags.map((name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, '-') })),
    sources: [{ publishedAt: new Date(T0 + lastSourceHours * 3_600_000).toISOString() }],
  } as unknown as ViralClusterStaticRecord;
}

describe('cross-country coverage', () => {
  test('matches the same event across countries, with timing', () => {
    const au = story('AU', 'Legendary Investor Warren Buffett Dies At 96', ['Warren Buffett']);
    const ke = story(
      'KE',
      'Berkshire Hathaway Founder Warren Buffett Dies At 96',
      ['Warren Buffett', 'Berkshire Hathaway'],
      5,
    );
    const [match] = relatedCoverage(au, [au, ke]);
    assert.equal(match?.story, ke);
    assert.equal(match?.hoursApart, 5);
    assert.equal(relatedCoverage(ke, [au, ke])[0]?.hoursApart, -5);
  });

  test('tags only, different categories: not the same event (Meta outage vs a Meta fine)', () => {
    const tags = ['Meta', 'Facebook', 'Instagram'];
    const outage = story('AU', 'Meta Platforms Experience Global Outages', tags);
    const fine = story('FR', 'French Watchdog Fines Meta €275 Million Over Ad Practices', tags, 30);
    Object.assign(outage, { categorySlug: 'technology-ai' });
    Object.assign(fine, { categorySlug: 'economy-business' });
    assert.equal(crossCountryMatches([outage, fine]).size, 0);
    // The same tags in the same category still match; so do categories that differ with a
    // shared headline word (John Bolton: politics in France, crime in the US).
    Object.assign(fine, { categorySlug: 'technology-ai' });
    assert.equal(relatedCoverage(outage, [outage, fine]).length, 1);
    const fr = story('FR', 'John Bolton Sentenced To Prison', ['John Bolton']);
    const us = story('US', 'Former Advisor John Bolton Sentenced', ['John Bolton'], 1);
    Object.assign(fr, { categorySlug: 'politics-government' });
    Object.assign(us, { categorySlug: 'crime-law' });
    assert.equal(relatedCoverage(fr, [fr, us]).length, 1);
  });

  test('a shared name alone is not the same event', () => {
    const cn = story('CN', 'Kim Jong-un Returns From Official Visit', ['Kim Jong-un']);
    const kr = story('KR', 'Kim Jong-un Inspects Nuclear Materials Facility', ['Kim Jong-un']);
    assert.equal(crossCountryMatches([cn, kr]).size, 0);
  });

  test('same country, far apart in time, or a broad tag: no match', () => {
    const a = story('ID', 'Floods Hit Bekasi Homes After Heavy Rain', ['Bekasi Floods']);
    const sameCountry = story('ID', 'Bekasi Floods Force Residents From Homes', ['Bekasi Floods']);
    const later = story(
      'MY',
      'Bekasi Floods Force Residents From Homes',
      ['Bekasi Floods'],
      24 * 6,
    );
    assert.equal(crossCountryMatches([a, sameCountry, later]).size, 0);

    // A tag on more than MAX_TAG_STORIES stories is too broad to suggest the same event.
    const broad = Array.from({ length: 16 }, (_, i) =>
      story(i % 2 ? 'US' : 'GB', `Story ${i} About Chips Export Rules`, ['China']),
    );
    assert.equal(crossCountryMatches(broad).size, 0);
  });

  test('a long-running story matches a later one on strong evidence while still reported', () => {
    // First seen 16 days before the override reached Brazil, still being reported then.
    const us = story(
      'US',
      'US Congress Overrides Donald Trump Veto To Enact Epstein Files Law',
      ['Jeffrey Epstein', 'US Congress'],
      0,
      50,
      24 * 16,
    );
    const br = story(
      'BR',
      'US Congress Overrides Trump Veto On Disclosure Of Epstein Files',
      ['Jeffrey Epstein', 'US Congress'],
      24 * 16,
    );
    assert.equal(relatedCoverage(us, [us, br])[0]?.story, br);

    // The same pair after the earlier story's coverage ended: two separate turns.
    const ended = story(
      'US',
      'US Congress Overrides Donald Trump Veto To Enact Epstein Files Law',
      ['Jeffrey Epstein', 'US Congress'],
      0,
      50,
      24 * 3,
    );
    assert.equal(crossCountryMatches([ended, br]).size, 0);

    // Still reported, but only a shared name and one word ("Prix"): different races.
    const vegas = story(
      'AU',
      'Max Verstappen Wins Las Vegas Grand Prix',
      ['Max Verstappen'],
      0,
      50,
      24 * 15,
    );
    const abuDhabi = story(
      'AE',
      'Max Verstappen Secures Abu Dhabi Prix Record',
      ['Max Verstappen'],
      24 * 14,
    );
    assert.equal(crossCountryMatches([vegas, abuDhabi]).size, 0);
  });

  test('stories tagged differently match on four shared headline words, not three', () => {
    const fr = story('FR', 'US House Votes To Override Trump Veto On Epstein Files Act', [
      'Epstein',
    ]);
    const br = story('BR', 'US Congress Overrides Trump Veto On Disclosure Of Epstein Files', [
      'Jeffrey Epstein',
    ]);
    assert.equal(relatedCoverage(fr, [fr, br])[0]?.story, br);

    const my = story('MY', 'Malaysia Airlines Flight Makes Emergency Landing In Mumbai', [
      'Malaysia Airlines',
    ]);
    const ind = story('IN', 'Charter Plane Makes Emergency Landing In Kolhapur', [
      'Murlidhar Mohol',
    ]);
    assert.equal(crossCountryMatches([my, ind]).size, 0);
  });
});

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
    sources: [],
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
});

/** What a weekly article says about each country and story (src/lib/weeklyMentions.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  countryWeek,
  featuredIn,
  headingId,
  weeklyMentions,
} from '../../src/lib/weeklyMentions.ts';

const body = `EarthViral published 363 new stories this week.

## The week's most viral stories

### 1. [US Senate Passes Funding Bill](/news/us/senate-bill/) (United States)

Text.

### 2. Punch, The Viral Macaque, Dies At Age One (Japan)

### 3. [Andi Amran Sulaiman Installed As Vice President](/news/id/amran-vp/) (Indonesia)

## Across regions

- Asia: 166 new stories; the most viral was "Andi Amran Sulaiman Installed As Vice President" (Indonesia).
- Europe: 1,078 new stories; the most viral was “Burnham Discloses 54 Engagements” (United Kingdom).
`;

describe('weekly mentions', () => {
  const m = weeklyMentions(body);

  test('reads ranked stories with their country, story link and heading anchor', () => {
    assert.deepEqual(m.stories, [
      {
        rank: 1,
        title: 'US Senate Passes Funding Bill',
        storyPath: '/news/us/senate-bill/',
        countryName: 'United States',
        anchor: '1-us-senate-passes-funding-bill-united-states',
      },
      {
        rank: 2,
        title: 'Punch, The Viral Macaque, Dies At Age One',
        storyPath: undefined,
        countryName: 'Japan',
        anchor: '2-punch-the-viral-macaque-dies-at-age-one-japan',
      },
      {
        rank: 3,
        title: 'Andi Amran Sulaiman Installed As Vice President',
        storyPath: '/news/id/amran-vp/',
        countryName: 'Indonesia',
        anchor: '3-andi-amran-sulaiman-installed-as-vice-president-indonesia',
      },
    ]);
  });

  test('heading ids follow Astro’s slugger: punctuation dropped, spaces to hyphens', () => {
    assert.equal(headingId('6. Punch’s “Toy” (Japan)'), '6-punchs-toy-japan');
    assert.equal(headingId('4. T37 Tiger: Day 5 (India)'), '4-t37-tiger-day-5-india');
  });

  test('reads region lines, with straight or curly quotes and thousands separators', () => {
    assert.deepEqual(
      m.regions.map((r) => [r.region, r.stories, r.topCountry]),
      [
        ['Asia', 166, 'Indonesia'],
        ['Europe', 1078, 'United Kingdom'],
      ],
    );
  });

  test('a country gets its ranked stories and region line; whether it led the region', () => {
    const id = countryWeek(m, 'Indonesia', 'Asia');
    assert.deepEqual(
      id.stories.map((s) => s.rank),
      [3],
    );
    assert.equal(id.ledRegion, true);
    const th = countryWeek(m, 'Thailand', 'Asia');
    assert.equal(th.stories.length, 0);
    assert.equal(th.region?.topCountry, 'Indonesia');
    assert.equal(th.ledRegion, false);
    assert.equal(countryWeek(m, 'Brazil', 'South America').region, undefined);
  });

  test('a story page finds the newest article that ranks it', () => {
    const older = {
      slug: 'w49',
      mentions: weeklyMentions('### 5. [Old](/news/id/amran-vp/) (Indonesia)'),
    };
    const newer = { slug: 'w50', mentions: m };
    const hit = featuredIn([newer, older], '/news/id/amran-vp/');
    assert.equal(hit?.article.slug, 'w50');
    assert.equal(hit?.story.rank, 3);
    assert.equal(featuredIn([newer, older], '/news/us/other/'), undefined);
  });
});

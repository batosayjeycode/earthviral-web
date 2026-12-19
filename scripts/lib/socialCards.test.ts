/** Share cards (PLAN.md T2.3): the OG card's reach line and the social:cards graphics. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CARD_H,
  CARD_W,
  attentionMapCard,
  framingCard,
  lagLabel,
  renderable,
  shade,
  spreadCard,
} from './social/socialCards.ts';
import { storyCardStats } from '../../src/lib/cardStats.ts';
import { storyCard } from '../../src/lib/ogImage.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-17T00:00:00Z');
let n = 0;

function story(countryCode: string, headline: string, outlets: string[], hours = 0) {
  n++;
  return {
    id: `${countryCode.toLowerCase()}-${n}`,
    slug: `story-${n}`,
    countryCode,
    countryName: countryCode,
    canonicalPath: `/news/${countryCode.toLowerCase()}/story-${n}/`,
    headline,
    categorySlug: 'economy-business',
    viralScore: 60,
    firstDetectedAt: new Date(T0 + hours * 3_600_000).toISOString(),
    entityTags: [{ name: 'Warren Buffett', slug: 'warren-buffett' }],
    sources: outlets.map((publisherName, i) => ({
      publisherName,
      publisherDomain: `${publisherName.toLowerCase().replace(/\W/g, '')}.example`,
      articleTitle: `${headline} (${publisherName})`,
      articleUrl: `https://${publisherName.toLowerCase().replace(/\W/g, '')}.example/${n}/${i}`,
      publishedAt: new Date(T0 + (hours + i) * 3_600_000).toISOString(),
    })),
  } as unknown as ViralClusterStaticRecord;
}

/** Width and height from a PNG's IHDR chunk. */
const size = (png: Uint8Array) => {
  const v = new DataView(png.buffer, png.byteOffset);
  return { width: v.getUint32(16), height: v.getUint32(20) };
};

describe('OG card reach line (storyCardStats)', () => {
  const sg = story('SG', 'Warren Buffett Dies At Age 96 Berkshire Hathaway', ['Straits Times']);
  const au = story('AU', 'Warren Buffett Dies At 96 Berkshire Hathaway Legend', ['ABC', 'SBS'], 3);
  const id = story(
    'ID',
    'Warren Buffett Meninggal Dies Age 96 Berkshire Hathaway',
    ['Kompas', 'Detik', 'ABC'],
    1,
  );
  const alone = story('KE', 'Nairobi Matatu Strike Ends After Fuel Deal', ['Nation', 'Star']);
  const all = [sg, au, id, alone];

  test('an event in several countries counts its distinct outlets and countries', () => {
    // ABC appears in two countries' stories and is counted once.
    assert.equal(storyCardStats(sg, all), '5 outlets · 3 countries');
  });

  test('a story only its own country covers shows its outlets only', () => {
    assert.equal(storyCardStats(alone, all), '2 outlets');
    assert.equal(storyCardStats(story('NG', 'Lagos Ferry Rescue', ['Punch']), []), '1 outlet');
  });

  test('the OG card keeps its 1200×630 size with the reach line', async () => {
    const png = await storyCard({
      headline: sg.headline,
      countryName: 'Singapore',
      categoryName: 'Economy & Business',
      viralScore: 60,
      tier: 'high',
      stats: storyCardStats(sg, all),
    });
    assert.deepEqual(size(png), { width: 1200, height: 630 });
  });
});

describe('social cards', () => {
  test('lag labels: first report, hours, then days', () => {
    assert.equal(lagLabel(0), 'first report');
    assert.equal(lagLabel(0.4), '+<1 h');
    assert.equal(lagLabel(14.2), '+14 h');
    assert.equal(lagLabel(47), '+47 h');
    assert.equal(lagLabel(120), '+5 days');
  });

  test('map shades step up with the day’s story count', () => {
    const steps = [0, 1, 2, 3, 4, 6, 7, 30].map(shade);
    assert.equal(new Set(steps).size, 5);
    assert.equal(shade(2), shade(3));
    assert.equal(shade(4), shade(6));
    assert.notEqual(shade(0), shade(1));
  });

  test('only Latin-script headlines are quoted (the fonts have no other glyphs)', () => {
    assert.ok(renderable('Warren Buffett Meninggal Dunia di Usia 96 Tahun'));
    assert.ok(renderable('Morre Warren Buffett, aos 96 anos — “o oráculo”'));
    assert.ok(renderable('Warren Buffett qua đời ở tuổi 96'));
    assert.ok(!renderable('沃伦·巴菲特去世，享年96岁'));
    assert.ok(!renderable('وفاة وارن بافيت عن 96 عاماً'));
  });

  test('all three cards render at 1080×1350', async () => {
    const dateLabel = 'December 1, 2026';
    const cards = [
      await attentionMapCard({
        dateLabel,
        counts: new Map([
          ['360', 5],
          ['840', 2],
        ]),
        top: [{ countryCode: 'ID', headline: 'Warren Buffett Dies At 96', outlets: 6, alsoIn: 4 }],
        storyCount: 7,
        countryCount: 2,
      }),
      await spreadCard({
        headline: 'Warren Buffett Dies At 96',
        dateLabel,
        totalOutlets: 9,
        rows: [
          { countryCode: 'ID', countryName: 'Indonesia', hours: 0, outlets: 6 },
          { countryCode: 'BR', countryName: 'Brazil', hours: 120, outlets: 3 },
        ],
      }),
      await framingCard({
        title: 'Warren Buffett Dies At 96',
        dateLabel,
        items: ['ID', 'IN', 'VN'].map((countryCode) => ({
          countryCode,
          countryName: countryCode,
          publisherName: 'Outlet',
          headline: 'Warren Buffett qua đời ở tuổi 96',
        })),
      }),
    ];
    for (const png of cards) assert.deepEqual(size(png), { width: CARD_W, height: CARD_H });
  });
});

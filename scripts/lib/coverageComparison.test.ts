/** "How the world covers it" (src/lib/coverageComparison.ts): rows, order and quoted headlines. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { coverageComparison, representativeSource } from '../../src/lib/coverageComparison.ts';
import { relatedCoverage } from '../../src/lib/crossCountry.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const at = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();
let n = 0;

function source(publisherName: string, articleTitle: string, hours: number) {
  n++;
  return {
    publisherName,
    publisherDomain: `${publisherName.toLowerCase().replace(/\W+/g, '')}.example`,
    articleTitle,
    articleUrl: `https://example.com/${n}`,
    publishedAt: at(hours),
  };
}

function story(
  countryCode: string,
  hours: number,
  sources: ReturnType<typeof source>[],
  headline = 'Berkshire Hathaway Founder Warren Buffett Dies At 96',
): ViralClusterStaticRecord {
  return {
    id: `${countryCode}-${hours}`,
    countryCode,
    countryName: countryCode,
    canonicalPath: `/news/${countryCode.toLowerCase()}/story-${hours}/`,
    headline,
    viralScore: 50,
    firstDetectedAt: at(hours),
    entityTags: [
      { name: 'Warren Buffett', slug: 'warren-buffett' },
      { name: 'Berkshire Hathaway', slug: 'berkshire-hathaway' },
    ],
    sources,
  } as unknown as ViralClusterStaticRecord;
}

describe('representative headline', () => {
  test('the headline most like the others, not a stray first article', () => {
    const stray = source('CNN Indonesia', 'Sekretaris PWNU DKI Jakarta Meninggal Dunia', 0);
    const pick = representativeSource([
      stray,
      source('VIVA', 'Warren Buffett Meninggal Dunia di Usia 96 Tahun', 2),
      source('Detik', 'Investor Warren Buffett Meninggal di Usia 96', 3),
    ]);
    assert.equal(pick?.publisherName, 'VIVA');
  });
});

describe('coverage comparison', () => {
  const id = story('ID', 0, [source('VIVA', 'Warren Buffett Meninggal Dunia', 0)]);
  const au = story('AU', 14, [source('The West Australian', 'Warren Buffett dies at 96', 14)]);
  const ke = story('KE', 19, [source('Capital FM', 'Warren Buffett, Investor, Dies at 96', 19)]);
  const ke2 = story('KE', 20, [source('Nation', 'Buffett dies at 96', 20)]);

  test('one row per country, in the order coverage started, marking the page', () => {
    const rows = coverageComparison(ke, [au, ke, id, ke2]);
    assert.deepEqual(
      rows.map((r) => r.story.countryCode),
      ['ID', 'AU', 'KE'],
    );
    assert.deepEqual(
      rows.map((r) => r.hoursAfterOrigin),
      [0, 14, 19],
    );
    assert.equal(rows.find((r) => r.current)?.story, ke);
    assert.equal(rows[1]?.headline?.articleTitle, 'Warren Buffett dies at 96');
    assert.equal(rows[1]?.outlets, 1);
  });

  test('a row matching only the page, not the other rows, is left out', () => {
    const tags = [
      { name: 'Meta', slug: 'meta' },
      { name: 'WhatsApp', slug: 'whatsapp' },
    ];
    const mk = (cc: string, hours: number, headline: string, entityTags = tags) =>
      Object.assign(story(cc, hours, [source(`${cc} Outlet`, headline, hours)], headline), {
        entityTags,
      });
    const ng = mk('NG', 0, 'Meta WhatsApp Outage Hits Users As Azure Disruption Delays Flights', [
      ...tags,
      { name: 'Microsoft Azure', slug: 'microsoft-azure' },
    ]);
    const au = mk('AU', 1, 'Meta WhatsApp Global Outage Affects Users');
    const sg = mk('SG', 2, 'Users Report Meta WhatsApp Outage Worldwide');
    const india = mk('IN', 3, 'IndiGo Cancels Flights After Microsoft Azure Outage', [
      { name: 'Microsoft Azure', slug: 'microsoft-azure' },
      { name: 'IndiGo', slug: 'indigo' },
    ]);
    const all = [ng, au, sg, india];
    assert.ok(
      relatedCoverage(ng, all).some((r) => r.story === india),
      'bridged by the page',
    );
    assert.deepEqual(
      coverageComparison(ng, all).map((r) => r.story.countryCode),
      ['NG', 'AU', 'SG'],
    );
  });

  test('fewer than three countries: no comparison', () => {
    assert.deepEqual(coverageComparison(ke, [au, ke, ke2]), []);
  });
});

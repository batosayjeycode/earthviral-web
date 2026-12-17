/** Batch data-quality watchdog: topic jumps, unrelated new sources, likely duplicates. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateDataQuality } from './dataQuality.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const AI = 'An AI-written context paragraph.';
let n = 0;
function story(
  slug: string,
  headline: string,
  titles: string[],
  over: Partial<ViralClusterStaticRecord> = {},
): ViralClusterStaticRecord {
  return {
    id: `s${++n}`,
    slug,
    canonicalPath: `/news/in/${slug}/`,
    countryCode: 'IN',
    headline,
    seoTitle: headline,
    aiContextParagraph: AI,
    entityTags: [],
    firstDetectedAt: '2026-12-01T00:00:00Z',
    sources: titles.map((t, i) => ({
      publisherName: `p${i}`,
      publisherDomain: `p${i}.com`,
      articleTitle: t,
      articleUrl: `https://p${i}.com/${encodeURIComponent(t)}`,
      publishedAt: '2026-12-01T00:00:00Z',
    })),
    ...over,
  } as unknown as ViralClusterStaticRecord;
}
const betwa = (extra: string[] = []) =>
  story(
    'ins-betwa-propulsion-upgrade-contract',
    'Defence Ministry Finalizes INS Betwa Propulsion Refit Contract',
    [
      'MoD signs contract for INS Betwa propulsion refit',
      'INS Betwa to get propulsion upgrade under new deal',
      ...extra,
    ],
  );

describe('data-quality watchdog', () => {
  it('is quiet for an on-topic update', () => {
    const r = evaluateDataQuality([betwa()], [betwa(['Navy confirms INS Betwa refit timeline'])]);
    assert.equal(r.alert, false);
    assert.equal(r.unrelatedSources.length, 0);
  });

  it('reports an unrelated source attached this batch (batch 2026-12-01 20:18)', () => {
    const r = evaluateDataQuality(
      [betwa()],
      [
        betwa([
          'Islamic preacher Zakir Naik declared fugitive in Rs 193-crore money laundering case',
        ]),
      ],
    );
    assert.deepEqual(
      r.unrelatedSources.map((u) => u.title),
      ['Islamic preacher Zakir Naik declared fugitive in Rs 193-crore money laundering case'],
    );
  });

  it('alerts on any topic jump of a published story', () => {
    const before = story(
      'gta-vi-record-breaking-sales',
      'GTA VI Reaches Record-Breaking Global Sales On Launch Day',
      ['GTA VI sales record'],
      { countryCode: 'FR' },
    );
    const after = {
      ...before,
      headline: 'France National Basketball Team Qualifies For 2027 World Cup',
    };
    const r = evaluateDataQuality([before], [after]);
    assert.equal(r.alert, true);
    assert.equal(r.topicJumps.length, 1);
    assert.match(r.summary, /1 topic jumps/);
  });

  it('reports a new story that closely matches a live one in the same country', () => {
    const live = story(
      'singapore-government-agency-leadership-changes',
      'Singapore Announces Leadership Appointments For LTA And HTX Agencies',
      ['New CEOs for LTA, HTX'],
      { countryCode: 'SG' },
    );
    const fresh = story(
      'new-ceos-for-lta-home-team-science-and-technology',
      'Singapore Appoints New Leadership For LTA And HTX Starting In 2027',
      ['LTA and HTX get new chiefs'],
      { countryCode: 'SG' },
    );
    const r = evaluateDataQuality([live], [live, fresh]);
    assert.equal(r.duplicates.length, 1);
  });
});

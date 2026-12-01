/** Detection of published stories that drifted onto another event (scripts/restore-drifted-stories.ts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findDrift } from '../restore-drifted-stories.ts';
import { FALLBACK_MARKER } from '../../src/lib/summary.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const AI = 'An AI-written context paragraph.';

/** Committed versions of one story: [headline, seoTitle?, fallback?]. */
function history(
  slug: string,
  countryCode: string,
  versions: Array<{ headline: string; seoTitle?: string; fallback?: boolean }>,
): ViralClusterStaticRecord[] {
  return versions.map(
    (v, i) =>
      ({
        slug,
        countryCode,
        canonicalPath: `/news/${countryCode.toLowerCase()}/${slug}/`,
        headline: v.headline,
        seoTitle: v.seoTitle ?? v.headline,
        aiContextParagraph: v.fallback ? `${FALLBACK_MARKER}.` : AI,
        lastUpdatedBatchAt: `2026-11-${String(10 + i).padStart(2, '0')}T00:00:00Z`,
        sources: [],
      }) as unknown as ViralClusterStaticRecord,
  );
}
const drift = (h: ViralClusterStaticRecord[]) => findDrift(h, h.at(-1)!);

describe('drifted story detection', () => {
  it('restores the original event, not a rewrite whose SEO title kept the old names', () => {
    // Real history of /news/fr/gta-vi-record-breaking-sales/.
    const h = history('gta-vi-record-breaking-sales', 'FR', [
      { headline: 'GTA VI Reaches Record-Breaking Global Sales On Launch Day' },
      {
        headline: 'France National Basketball Team Qualifies For 2027 World Cup',
        seoTitle: 'GTA VI Record Breaking Sales',
      },
      { headline: 'France Rugby Team Triumphs Against South Africa In Nations Cup' },
      { headline: 'LFI And Les Écologistes Announce A Coalition Deal For 2027 Election' },
    ]);
    assert.equal(drift(h)?.restoreFrom?.headline, h[0]!.headline);
  });

  it('leaves a story whose current headline still shares a keyword with its identity', () => {
    const h = history('north-korean-leader-visits-china', 'CN', [
      { headline: 'North Korean Leader Kim Jong Un Travels To China By Train' },
      { headline: 'Xi Jinping and Kim Jong Un Strengthen Ties During State Visit' },
    ]);
    assert.equal(drift(h), null);
  });

  it('skips stories published untranslated (no reliable comparison across languages)', () => {
    const h = history('gempa-m-5-7-guncang-jepang-warga-alami-luka', 'JP', [
      { headline: 'Gempa M 5,7 Guncang Jepang, Warga Alami Luka-luka', fallback: true },
      { headline: 'Magnitude 5.7 Earthquake Hits Kumamoto Prefecture In Japan' },
    ]);
    assert.equal(drift(h), null);
  });

  it('stops at the first slip: a later coincidental match is not the original event', () => {
    const h = history('indonesia-canada-trade-agreement-start', 'ID', [
      { headline: 'Indonesia And Canada Set To Implement Trade Agreement In December' },
      { headline: 'Jakarta Commuter Line Adds Weekend Trains For Holiday Season' },
      { headline: 'KAI Implements New Rail Schedules Starting December First' },
      { headline: 'KAI Launches Bogor-Soetta Rail Link And Updates KRL Schedules' },
    ]);
    assert.equal(drift(h)?.restoreFrom?.headline, h[0]!.headline);
  });

  it('skips a slide on one generic word ("price") when choosing what to restore', () => {
    const h = history('amul-mother-dairy-milk-price-hike', 'IN', [
      { headline: 'Amul And Mother Dairy Announce Milk Price Hikes Across India' },
      { headline: 'Amul And Mother Dairy Milk Price Hikes Continue Amid Market Shifts' },
      { headline: 'Nandini Curd Price Reduced In Karnataka Following Public Backlash' },
      { headline: 'Indian Consumer Commissions Rule On Multiple Service Disputes' },
    ]);
    assert.equal(drift(h)?.restoreFrom?.headline, h[1]!.headline);
  });
});

/**
 * The reach line on a story's OG card (PLAN.md T2.3): "14 outlets · 6 countries". When other
 * countries' stories cover the same event (crossCountry.ts), both numbers are the event's:
 * distinct counted outlets across those stories, and their countries. Otherwise, the story's own
 * outlets ("5 outlets"). A count of one country's outlets next to six countries ("1 outlet ·
 * 6 countries", Singapore's Warren Buffett story) read as if one outlet covered all six.
 */
import { relatedCoverage } from './crossCountry.ts';
import { countedSources } from './publisherPolicy.ts';
import type { ViralClusterStaticRecord } from './types.ts';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function storyCardStats(
  c: ViralClusterStaticRecord,
  all: readonly ViralClusterStaticRecord[],
): string {
  const others = relatedCoverage(c, all)
    .map((r) => r.story)
    .filter((s) => s.countryCode !== c.countryCode);
  const stories = [c, ...others];
  const outlets = new Set(
    stories.flatMap((s) => countedSources(s.sources).map((x) => x.publisherName)),
  ).size;
  const countries = new Set(stories.map((s) => s.countryCode)).size;
  return countries > 1
    ? `${plural(outlets, 'outlet', 'outlets')} · ${plural(countries, 'country', 'countries')}`
    : plural(outlets, 'outlet', 'outlets');
}

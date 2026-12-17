/**
 * News flows for the homepage map: the same event reported in one country and then another,
 * drawn as an arc from the country that reported it first. Built from the cross-country
 * matches (src/lib/crossCountry.ts): each arc is one matched pair of stories, so every line on
 * the map stands for two stories EarthViral actually links, never a chain of guesses.
 */
import { crossCountryMatches } from './crossCountry.ts';
import type { CountryMasterRecord, ViralClusterStaticRecord } from './types.ts';

/** Only pairs whose later story started within this many days of the batch are drawn. */
export const FLOW_DAYS = 7;
/** At most this many arcs, newest first: enough to read as a network, few enough to stay clear. */
export const MAX_FLOWS = 40;

export interface FlowEnd {
  code: string;
  name: string;
  lngLat: [number, number];
  /** Story page in that country. */
  path: string;
}

export interface NewsFlow {
  /** Country that reported the event first. */
  from: FlowEnd;
  to: FlowEnd;
  /** Headline of the first country's story. */
  headline: string;
  /** Hours between the two first reports (≥ 0). */
  hours: number;
  /** Hours from the later report to the batch: newer flows draw brighter. */
  ageHours: number;
}

export interface NewsFlowsPayload {
  generatedAt: string;
  flows: NewsFlow[];
}

export function newsFlows(
  all: readonly ViralClusterStaticRecord[],
  countries: readonly CountryMasterRecord[],
  referenceIso: string,
): NewsFlow[] {
  const ref = Date.parse(referenceIso);
  const byCode = new Map(countries.map((c) => [c.code, c]));
  const end = (s: ViralClusterStaticRecord): FlowEnd | undefined => {
    const c = byCode.get(s.countryCode);
    return c && { code: c.code, name: c.name, lngLat: c.centroid, path: s.canonicalPath };
  };

  // One arc per country pair (either direction): the newest matched pair wins.
  const best = new Map<string, NewsFlow & { latest: number }>();
  for (const [story, related] of crossCountryMatches(all)) {
    for (const { story: other } of related) {
      const [first, second] =
        Date.parse(story.firstDetectedAt) <= Date.parse(other.firstDetectedAt)
          ? [story, other]
          : [other, story];
      const t1 = Date.parse(first.firstDetectedAt);
      const t2 = Date.parse(second.firstDetectedAt);
      if (ref - t2 > FLOW_DAYS * 86_400_000) continue;
      const from = end(first);
      const to = end(second);
      if (!from || !to) continue;
      const key = [from.code, to.code].sort().join('-');
      const current = best.get(key);
      if (current && current.latest >= t2) continue;
      best.set(key, {
        from,
        to,
        headline: first.headline,
        hours: Math.round((t2 - t1) / 3_600_000),
        ageHours: Math.max(0, Math.round((ref - t2) / 3_600_000)),
        latest: t2,
      });
    }
  }
  return [...best.values()]
    .sort((a, b) => b.latest - a.latest || a.from.code.localeCompare(b.from.code))
    .slice(0, MAX_FLOWS)
    .map(({ latest: _latest, ...flow }) => flow);
}

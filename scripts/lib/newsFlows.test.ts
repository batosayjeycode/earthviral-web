/** News flows for the homepage map (src/lib/newsFlows.ts, src/lib/greatCircle.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { greatCircle } from '../../src/lib/greatCircle.ts';
import { FLOW_DAYS, newsFlows } from '../../src/lib/newsFlows.ts';
import type { CountryMasterRecord, ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-10T00:00:00Z');
let n = 0;
function story(code: string, headline: string, tags: string[], hours: number) {
  n++;
  return {
    countryCode: code,
    countryName: code,
    canonicalPath: `/news/${code.toLowerCase()}/story-${n}/`,
    headline,
    viralScore: 50,
    firstDetectedAt: new Date(T0 + hours * 3_600_000).toISOString(),
    entityTags: tags.map((name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, '-') })),
    sources: [],
  } as unknown as ViralClusterStaticRecord;
}
const country = (code: string, centroid: [number, number]) =>
  ({ code, name: `Country ${code}`, centroid }) as unknown as CountryMasterRecord;
const countries = [country('AU', [134, -25]), country('KE', [38, 0]), country('US', [-98, 39])];
const at = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();

describe('news flows', () => {
  const au = story('AU', 'Legendary Investor Warren Buffett Dies At 96', ['Warren Buffett'], 5);
  const ke = story('KE', 'Berkshire Founder Warren Buffett Dies At 96', ['Warren Buffett'], 0);
  const us = story('US', 'Warren Buffett Dies At 96, Berkshire Says', ['Warren Buffett'], 9);

  test('arcs go from the country that reported first, with the gap in hours', () => {
    const flows = newsFlows([au, ke, us], countries, at(12));
    const keAu = flows.find((f) => f.to.code === 'AU');
    assert.equal(keAu?.from.code, 'KE');
    assert.equal(keAu?.hours, 5);
    assert.equal(keAu?.headline, ke.headline);
    assert.deepEqual(keAu?.from.lngLat, [38, 0]);
    assert.equal(keAu?.to.path, au.canonicalPath);
    // One arc per country pair; newest first.
    assert.equal(flows.length, 3);
    assert.deepEqual(
      flows.map((f) => f.ageHours),
      [3, 3, 7],
    );
  });

  test('old pairs and unmatched stories draw nothing', () => {
    assert.equal(newsFlows([au, ke, us], countries, at(24 * (FLOW_DAYS + 1))).length, 0);
    const other = story('US', 'Senate Passes Budget Bill', ['US Senate'], 1);
    assert.equal(newsFlows([ke, other], countries, at(12)).length, 0);
  });
});

describe('great circle', () => {
  test('starts and ends at the two points, with no jump across the antimeridian', () => {
    const pts = greatCircle([150, -30], [-120, 40], 40);
    assert.equal(pts.length, 41);
    assert.deepEqual(pts[0]!.map(Math.round), [150, -30]);
    assert.deepEqual(
      pts.at(-1)!.map((v) => Math.round(v)),
      [240, 40],
    ); // −120 unwrapped east
    for (let i = 1; i < pts.length; i++)
      assert.ok(Math.abs(pts[i]![0] - pts[i - 1]![0]) < 20, 'no jump');
  });

  test('identical points give a degenerate two-point line', () => {
    assert.equal(greatCircle([10, 10], [10, 10]).length, 2);
  });
});

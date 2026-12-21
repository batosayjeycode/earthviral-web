/** Monthly stats archive (scripts/lib/builders/monthlyStats.ts, PLAN.md T3.4). */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { clearGenerated } from './builders/writeStaticJson.ts';
import {
  STATS_VERSION,
  TOP_STORIES,
  updateMonthlyStats,
  type MonthStats,
} from './builders/monthlyStats.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

let n = 0;
function story(
  countryCode: string,
  firstDetectedAt: string,
  headline: string,
  tags: string[] = [`tag-${n}`],
  score = 60,
): ViralClusterStaticRecord {
  n++;
  return {
    id: `${countryCode.toLowerCase()}-${n}`,
    countryCode,
    countryName: countryCode,
    categorySlug: 'disasters-world-events',
    canonicalPath: `/news/${countryCode.toLowerCase()}/story-${n}/`,
    headline,
    viralScore: score,
    firstDetectedAt,
    entityTags: tags.map((name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, '-') })),
    sources: [
      {
        publisherName: `Outlet ${n}`,
        publisherDomain: `outlet${n}.example`,
        articleTitle: 'Article text stays out of the archive',
        articleUrl: `https://outlet${n}.example/a`,
        publishedAt: firstDetectedAt,
      },
    ],
  } as unknown as ViralClusterStaticRecord;
}

const NOW = new Date('2026-12-19T08:00:00Z');

describe('monthly stats archive', () => {
  const quakeJp = story('JP', '2026-12-18T01:00:00Z', 'Magnitude 7.2 Earthquake Strikes Hokkaido', [
    'Hokkaido',
    'Japan Meteorological Agency',
  ]);
  const quakeAu = story('AU', '2026-12-18T05:00:00Z', 'Magnitude 7.2 Earthquake Hits Hokkaido', [
    'Hokkaido',
    'Japan Meteorological Agency',
  ]);
  const old = story('ID', '2026-11-20T03:00:00Z', 'Floods Hit Bekasi');

  test('one entry per WIB day with counts, top stories and cross-country events', () => {
    const months = updateMonthlyStats([], [quakeJp, quakeAu, old], NOW);
    assert.deepEqual(
      months.map((m) => m.month),
      ['2026-11', '2026-12'],
    );
    const dec = months.find((m) => m.month === '2026-12')!;
    assert.equal(dec.version, STATS_VERSION);
    const day = dec.days.find((d) => d.day === '2026-12-18')!;
    assert.equal(day.stories, 2);
    assert.deepEqual(day.countries, { AU: 1, JP: 1 });
    assert.deepEqual(day.categories, { 'disasters-world-events': 2 });
    assert.ok(day.top.length <= TOP_STORIES);
    assert.deepEqual(day.events[0]?.countries, ['JP', 'AU']);
    assert.equal(day.events[0]?.hoursToSpread, 4);
    assert.ok(!JSON.stringify(months).includes('Article text'), 'no article text');
  });

  test('a frozen day survives its stories retiring; open days are recomputed', () => {
    const first = updateMonthlyStats([], [quakeJp, quakeAu, old], NOW);
    // Later: the November story has retired and a new Japanese story arrived on Dec 18.
    const late = story('JP', '2026-12-18T09:00:00Z', 'Tsunami Warning Lifted');
    const next = updateMonthlyStats(
      first,
      [quakeJp, quakeAu, late],
      new Date('2026-12-19T11:00:00Z'),
    );
    assert.ok(!next.some((m) => m.month === '2026-11'), 'November file untouched');
    const nov = first.find((m) => m.month === '2026-11')!;
    assert.equal(nov.days[0]?.stories, 1);
    const dec = next.find((m) => m.month === '2026-12')!;
    assert.equal(dec.days.find((d) => d.day === '2026-12-18')?.stories, 3);

    // A day older than the open window is never rewritten, even with new data for it.
    const frozen: MonthStats = structuredClone(first.find((m) => m.month === '2026-12')!);
    frozen.days = frozen.days.map((d) => ({ ...d, stories: 99 }));
    const muchLater = updateMonthlyStats(
      [frozen],
      [quakeJp, quakeAu],
      new Date('2026-12-28T00:00:00Z'),
    );
    assert.deepEqual(muchLater, []);
  });

  test('frozen days written before regions existed get them once, nothing else changes', () => {
    const first = updateMonthlyStats([], [quakeJp, quakeAu], NOW);
    const old: MonthStats = structuredClone(first.find((m) => m.month === '2026-12')!);
    old.days = old.days.map(({ regions: _, ...d }) => ({ ...d, stories: 99 }));
    const [filled] = updateMonthlyStats(
      [old],
      [quakeJp, quakeAu],
      new Date('2026-12-28T00:00:00Z'),
    );
    const day = filled!.days[0]!;
    assert.equal(day.stories, 99, 'frozen counts kept');
    assert.deepEqual(day.regions, {
      Asia: { 'disasters-world-events': 1 },
      Oceania: { 'disasters-world-events': 1 },
    });
    // Filled once: the next batch has nothing to change.
    assert.deepEqual(
      updateMonthlyStats([filled!], [quakeJp, quakeAu], new Date('2026-12-28T03:00:00Z')),
      [],
    );
  });
});

describe('rewriting the generated data', () => {
  test('keeps the stats archive and framing notes, clears everything else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ev-generated-'));
    mkdirSync(join(dir, 'stats'));
    mkdirSync(join(dir, 'clusters'));
    writeFileSync(join(dir, 'stats', '2026-11.json'), '{}');
    writeFileSync(join(dir, 'clusters', 'a.json'), '{}');
    writeFileSync(join(dir, 'batch-meta.json'), '{}');
    writeFileSync(join(dir, 'framing-notes.json'), '[]');
    await clearGenerated(dir);
    assert.ok(existsSync(join(dir, 'stats', '2026-11.json')));
    assert.ok(existsSync(join(dir, 'framing-notes.json')));
    assert.ok(!existsSync(join(dir, 'clusters')));
    assert.ok(!existsSync(join(dir, 'batch-meta.json')));
  });
});

describe('stored stats files', () => {
  const dir = fileURLToPath(new URL('../../src/data/generated/stats', import.meta.url));
  const files = (() => {
    try {
      return readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
  })();

  test('schema and size: under 1 MB per month', () => {
    for (const f of files) {
      assert.match(f, /^\d{4}-\d{2}\.json$/);
      assert.ok(statSync(join(dir, f)).size < 1024 * 1024, `${f} over 1 MB`);
      const m = JSON.parse(readFileSync(join(dir, f), 'utf8')) as MonthStats;
      assert.equal(m.version, STATS_VERSION);
      assert.equal(`${m.month}.json`, f);
      for (const d of m.days) {
        assert.ok(d.day.startsWith(m.month), d.day);
        assert.equal(
          Object.values(d.countries).reduce((a, b) => a + b, 0),
          d.stories,
          `${d.day}: country counts`,
        );
        for (const s of d.top) assert.match(s.path, /^\/news\/[a-z]{2}\//);
        for (const e of d.events) assert.ok(e.countries.length >= 2, e.id);
      }
    }
  });
});

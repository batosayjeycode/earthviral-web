/** Monthly Global Attention Report (src/lib/monthlyReport.ts, PLAN.md T3.3). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { MonthStats, StatsDay, StatsEvent } from './builders/monthlyStats.ts';
import {
  countriesCsv,
  monthlyReport,
  reportProblems,
  MIN_REPORT_WORDS,
} from '../../src/lib/monthlyReport.ts';
import { draftReport, previousMonth } from '../report-draft.ts';

const event = (
  id: string,
  countries: string[],
  hoursToSpread: number,
  outlets = 10,
): StatsEvent => ({
  id,
  headline: `Event ${id}`,
  countries,
  stories: countries.map((c) => `${c}-${id}`),
  outlets,
  hoursToSpread,
});
const day = (d: string, o: Partial<StatsDay>): StatsDay => ({
  day: d,
  stories: 0,
  countries: {},
  categories: {},
  top: [],
  events: [],
  ...o,
});
const stats: MonthStats = {
  version: 1,
  month: '2026-12',
  updatedAt: '2026-12-31T00:00:00Z',
  days: [
    day('2026-12-01', {
      stories: 10,
      countries: { US: 4, ID: 3, BR: 2, IN: 1 },
      categories: { 'politics-government': 6, sports: 4 },
      regions: {
        Americas: { 'politics-government': 4, sports: 2 },
        Asia: { 'politics-government': 2, sports: 2 },
      },
      events: [event('a', ['US', 'BR', 'FR', 'GB', 'JP'], 6), event('b', ['ID', 'MY'], 2)],
      top: [
        {
          id: 's1',
          headline: 'S1',
          path: '/news/us/s1/',
          country: 'US',
          category: 'sports',
          score: 80,
          outlets: 5,
        },
      ],
    }),
    day('2026-12-02', {
      stories: 6,
      countries: { US: 2, ID: 2, GB: 2 },
      categories: { 'politics-government': 2, sports: 4 },
      regions: {
        Americas: { sports: 2 },
        Asia: { sports: 2 },
        Europe: { 'politics-government': 2 },
      },
      events: [
        event('c', ['GB', 'FR', 'DE', 'IT', 'ES', 'PL', 'NL'], 3),
        event('a', ['US', 'BR'], 1),
      ],
      top: [
        {
          id: 's1',
          headline: 'S1',
          path: '/news/us/s1/',
          country: 'US',
          category: 'sports',
          score: 85,
          outlets: 6,
        },
      ],
    }),
  ],
};

describe('monthly report', () => {
  const r = monthlyReport(stats);

  test('totals, daily series and shares', () => {
    assert.equal(r.label, 'December 2026');
    assert.equal(r.stories, 16);
    assert.equal(r.days, 2);
    assert.deepEqual(r.daily, [
      { day: '2026-12-01', stories: 10 },
      { day: '2026-12-02', stories: 6 },
    ]);
    assert.deepEqual(
      r.categories.map((c) => [c.slug, c.count, c.share]),
      [
        ['politics-government', 8, 50],
        ['sports', 8, 50],
      ],
    );
    assert.equal(r.regions?.[0]?.region, 'Americas', 'most stories first');
  });

  test('events: once each, widest first; fastest among 5+ countries; blindspot', () => {
    assert.equal(r.eventCount, 3, 'event a counted once');
    assert.deepEqual(
      r.topEvents.map((e) => e.id),
      ['c', 'a', 'b'],
    );
    assert.equal(r.fastest?.id, 'c', '3 h to 7 countries beats 6 h to 5');
    // Busiest: US 6, ID 5, BR 2, GB 2, IN 1. Event c (widest) misses US, ID, BR and IN.
    assert.equal(r.blindspot?.event.id, 'c');
    assert.deepEqual(r.blindspot?.missing, ['United States', 'Indonesia', 'Brazil', 'India']);
    const us = r.countries.find((c) => c.code === 'US')!;
    assert.deepEqual([us.stories, us.share, us.events], [6, 38, 1]);
  });

  test('top stories are deduplicated, best version kept by score', () => {
    assert.deepEqual(
      r.topStories.map((s) => [s.id, s.score]),
      [['s1', 85]],
    );
  });

  test('regions only when every day has them', () => {
    const partial = structuredClone(stats);
    delete partial.days[0]!.regions;
    assert.equal(monthlyReport(partial).regions, null);
  });

  test('CSV: header plus one row per country, quoted when needed', () => {
    const csv = countriesCsv(r).trim().split('\n');
    assert.equal(
      csv[0],
      'country_code,country,region,stories,share_of_stories_pct,cross_country_events',
    );
    assert.equal(csv.length, 1 + r.countries.length);
    assert.equal(csv[1], 'US,United States,North America,6,38,1');
  });
});

describe('publishing and drafts', () => {
  const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
  const ok = {
    title: 'December 2026: What Crossed Borders',
    description:
      'Which countries and events drew the most attention across EarthViral’s outlets in December.',
    draft: false,
    body: words(MIN_REPORT_WORDS),
  };

  test('a finished report passes; drafts, prompts and short text do not', () => {
    assert.deepEqual(reportProblems(ok), []);
    assert.ok(reportProblems({ ...ok, draft: true }).includes('draft: true'));
    assert.ok(
      reportProblems({ ...ok, body: `${ok.body} [WRITE: more]` }).some((p) => p.startsWith('body')),
    );
    assert.ok(reportProblems({ ...ok, body: words(20) }).some((p) => p.includes('words')));
    assert.ok(
      reportProblems({ ...ok, description: 'short' }).some((p) => p.startsWith('description')),
    );
  });

  test('the draft is unpublishable until written, and states the key figures', () => {
    const md = draftReport(monthlyReport(stats), '2027-01-02');
    assert.match(md, /^---\n[\s\S]*draft: true[\s\S]*---\n/);
    assert.match(md, /16 stories over 2 days in 5 countries; 3 cross-country events/);
    const body = md.split('---\n').slice(2).join('---\n');
    assert.ok(reportProblems({ ...ok, draft: false, body }).length > 0);
    assert.equal(previousMonth(new Date('2027-01-02T00:00:00Z')), '2026-12');
  });
});

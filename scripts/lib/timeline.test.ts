/**
 * Incident-date validation (TIMELINE in deduplicateAndCluster.ts) and coverage confidence
 * (src/lib/coverageConfidence.ts).
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  clusterArticles,
  evidenceNeeded,
  STRICT_CHAIN_FROM,
  timelineKeep,
  type CountryArticle,
} from './intelligence/deduplicateAndCluster.ts';
import { coverageConfidence } from '../../src/lib/coverageConfidence.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-11-08T09:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(T0 + days * DAY).toISOString();

function story(slug: string, sources: Array<[string, number]>): ViralClusterStaticRecord {
  return {
    countryCode: 'AU',
    slug,
    headline: 'Two Australian Pilots Survive Helicopter Crash In Borneo',
    sources: sources.map(([title, days], i) => ({
      publisherName: `p${i}`,
      publisherDomain: `p${i}.com`,
      articleTitle: title,
      articleUrl: `https://p${i}.com/${i}`,
      publishedAt: at(days),
    })),
  } as unknown as ViralClusterStaticRecord;
}

// Australian headlines in which "police", "crash", "two" and "dead" are everyday words.
const filler: CountryArticle[] = [
  'Police appeal after crash on Bruce Highway',
  'Two dead after crash near Ballarat',
  'Police charge man over Perth crash',
  'Two people injured in Hobart crash',
  'Police investigate fatal crash in Darwin',
  'Crash closes Pacific Motorway for hours',
  'Two teens charged after police pursuit crash',
].map((title, i) => ({
  countryCode: 'AU',
  url: `https://f${i}.com/${i}`,
  title,
  snippet: '',
  publishedAt: at(30),
  publisherName: `f${i}`,
  publisherDomain: `f${i}.com`,
}));

const borneo: Array<[string, number]> = [
  ['Two Australians rescued after helicopter crashes into Borneo river', 0],
  ['Borneo helicopter crash: Australian pilots survive as search continues', 0.1],
  ['Australians survive fire helicopter crash in Indonesia', 0.2],
];

describe('incident timeline', () => {
  test('evidence needed grows with the gap since the last on-event report', () => {
    assert.equal(evidenceNeeded(DAY), 0);
    assert.equal(evidenceNeeded(3 * DAY), 1);
    assert.equal(evidenceNeeded(10 * DAY), 3);
  });

  test("a capped list's gap after the first report is not a gap in the news", () => {
    // First report on day 0, then the newest reports from day 5 (the middle was cut).
    const evidence = [2, 0, 1, 1];
    const times = [0, 5, 5.1, 5.2].map((d) => T0 + d * DAY);
    assert.deepEqual(timelineKeep(evidence, times), [true, false, false, false]);
    assert.deepEqual(timelineKeep(evidence, times, { capped: true }), [true, true, true, true]);
  });

  test('drops a later, similar incident from a published story', () => {
    const helicopter = story('australian-pilots-survive-borneo-helicopter-crash', [
      ...borneo,
      ['Man in custody after police helicopter pursuit near Devonport', 7],
      ['Somali military helicopter crash kills all 13 on board', 33],
    ]);
    const [cluster] = clusterArticles(filler, [helicopter]).filter((c) => c.existing);
    assert.equal(cluster!.timelinePruned, 2);
    assert.ok(cluster!.articles.every((a) => /borneo|australians/i.test(a.title)));
  });

  test('keeps a late report with strong evidence (a rare name)', () => {
    const helicopter = story('australian-pilots-survive-borneo-helicopter-crash', [
      ...borneo,
      ['Borneo helicopter crash pilots return home to Australia', 12],
    ]);
    const [cluster] = clusterArticles(filler, [helicopter]).filter((c) => c.existing);
    assert.equal(cluster!.timelinePruned, 0);
  });

  test('a new report weeks later needs evidence to join a published story', () => {
    const helicopter = story('australian-pilots-survive-borneo-helicopter-crash', borneo);
    const late = (title: string): CountryArticle => ({
      countryCode: 'AU',
      url: `https://late.com/${encodeURIComponent(title)}`,
      title,
      snippet: '',
      publishedAt: at(33),
      publisherName: 'late',
      publisherDomain: 'late.com',
    });
    const somali = clusterArticles(
      [...filler, late('Somali military helicopter crash kills all 13 on board')],
      [helicopter],
    );
    assert.equal(somali.find((c) => c.existing)!.articles.length, 3);
    const followUp = clusterArticles(
      [...filler, late('Borneo helicopter crash inquiry names Australian pilots')],
      [helicopter],
    );
    assert.equal(followUp.find((c) => c.existing)!.articles.length, 4);
  });
});

describe('coverage confidence', () => {
  const peers = (s: ViralClusterStaticRecord) => [
    s,
    story(
      'filler',
      filler.map((f): [string, number] => [f.title, 30]),
    ),
  ];

  test('high when outlets agree on the event, low when the list mixes events', () => {
    const clean = story('australian-pilots-survive-borneo-helicopter-crash', borneo);
    assert.equal(coverageConfidence(clean, peers(clean))?.level, 'high');
    const mixed = story('australian-pilots-survive-borneo-helicopter-crash', [
      borneo[0]!,
      ['Woman wins lottery jackpot in Geelong', 3],
      ['Storm warning issued for Cairns residents', 5],
      ['Teachers vote on new pay offer in Queensland', 9],
    ]);
    const x = coverageConfidence(mixed, peers(mixed));
    assert.equal(x?.level, 'low');
    assert.equal(x?.onEvent, 1);
  });

  test('unknown for a slug in the sources’ language', () => {
    const id = story('helikopter-jatuh-di-ciwidey-bandung', borneo);
    assert.equal(coverageConfidence(id, peers(id)), null);
  });
});

describe('weak reports do not chain a story onward (stolen chips → export bill)', () => {
  // Evidence as measured on the stolen-chips story: on-event reports score 5–14, reports that
  // only share "Nvidia chips" score 2.
  const evidence = [6, 5, 14, 2, 2, 2, 2];
  const days = [0, 0.1, 0.2, 1.5, 3.4, 3.6, 4.4];

  test('reports from STRICT_CHAIN_FROM on: a weak one may stay near coverage, not move it on', () => {
    const times = days.map((d) => STRICT_CHAIN_FROM + d * DAY);
    // Within 4 days of on-event coverage one keyword is enough (3.4 and 3.6 days stay), but
    // the window stays at day 0.2: day 4.4 needs strong evidence. Chained, it was 0.8 days
    // after the last kept report and stayed.
    assert.deepEqual(timelineKeep(evidence, times), [true, true, true, true, true, true, false]);
  });

  test('earlier reports keep the walk they were stored under', () => {
    const times = days.map((d) => STRICT_CHAIN_FROM - 10 * DAY + d * DAY);
    assert.deepEqual(
      timelineKeep(evidence, times),
      evidence.map(() => true),
    );
  });

  test('a story whose best report is weak (short slug) keeps the old walk', () => {
    const weak = [2, 2, 2, 2];
    const times = [0, 1.5, 3, 4.5].map((d) => STRICT_CHAIN_FROM + d * DAY);
    assert.deepEqual(timelineKeep(weak, times), [true, true, true, true]);
  });
});

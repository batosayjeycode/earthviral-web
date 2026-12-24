/** How a story spread (src/lib/spread.ts): standfirst, pace and the single-outlet noindex rule. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  capSources,
  cardSummary,
  formatSpan,
  isIndexableStory,
  paceSentence,
  scoreRank,
  spreadSentence,
  withListedFirstDetected,
  storySpread,
} from '../../src/lib/spread.ts';
import { FALLBACK_MARKER } from '../../src/lib/summary.ts';
import { countOutlets } from '../../src/lib/publisherPolicy.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-04T22:00:00Z');

/** Sources as [publisher, hours after T0]; listed in any order. */
function story(
  sources: Array<[string, number]>,
  opts: { search?: number; fallback?: boolean; firstSeenHours?: number; indonesian?: boolean } = {},
): ViralClusterStaticRecord {
  const earliest = Math.min(...sources.map(([, h]) => h));
  return {
    firstDetectedAt: new Date(T0 + (opts.firstSeenHours ?? earliest) * 3_600_000).toISOString(),
    countryName: 'Pakistan',
    headline: opts.indonesian
      ? 'Banjir Melanda Lahore Usai Hujan Deras'
      : 'Floods Hit Lahore After Record Rain',
    aiSummaryBullets: [
      opts.indonesian
        ? 'Banjir melanda Lahore setelah hujan deras yang tercatat sebagai rekor.'
        : 'Floods hit Lahore after record rain, and officials said that the water is receding.',
    ],
    aiContextParagraph: opts.fallback
      ? `${FALLBACK_MARKER}.`
      : opts.indonesian
        ? 'Paragraf ini ditulis oleh AI dalam bahasa Indonesia dan tidak untuk indeks.'
        : 'An AI-written paragraph about the floods in the city.',
    signalBreakdown: { publicSearchSignalScore: opts.search ?? 0 },
    sources: sources.map(([publisherName, h], i) => ({
      publisherName,
      publisherDomain: `${publisherName.toLowerCase().replaceAll(' ', '')}.com`,
      articleTitle: `Article ${i}`,
      articleUrl: `https://example.com/${i}`,
      publishedAt: new Date(T0 + h * 3_600_000).toISOString(),
    })),
  } as unknown as ViralClusterStaticRecord;
}

describe('story spread', () => {
  test('counts outlets by their first article, oldest first', () => {
    const s = storySpread(
      story([
        ['Dawn', 3],
        ['Times of India', 0],
        ['Dawn', 1],
        ['Reuters', 5],
      ]),
    );
    assert.deepEqual(
      s.outlets.map((o) => [o.publisherName, o.articles]),
      [
        ['Times of India', 1],
        ['Dawn', 2],
        ['Reuters', 1],
      ],
    );
    assert.equal(s.articles, 4);
    assert.equal(s.spanHours, 5);
    assert.equal(s.latest.publisherName, 'Reuters');
  });

  test('standfirst names the first outlet and how fast others followed', () => {
    assert.equal(
      spreadSentence(
        story([
          ['Times of India', 0],
          ['Dawn', 1],
          ['Reuters', 4.4],
        ]),
      ),
      'First reported by Times of India; 2 more outlets followed within 4 hours.',
    );
    assert.equal(
      spreadSentence(
        story(
          [
            ['Dawn', 0],
            ['Reuters', 0.5],
          ],
          { search: 40 },
        ),
      ),
      'First reported by Dawn; 1 more outlet followed within an hour. It also matches a trending Google search in Pakistan.',
    );
    assert.equal(
      spreadSentence(
        story([
          ['Dawn', 0],
          ['Dawn', 2],
        ]),
      ),
      'Reported by Dawn; no other outlet has picked it up yet.',
    );
  });

  test('pace: fast-breaking, mostly early, gradual or developing', () => {
    const pace = (h: number[]) =>
      paceSentence(storySpread(story(h.map((x, i) => [`Outlet ${i}`, x]))));
    assert.equal(pace([0, 1]), null, 'nothing to say about two outlets');
    assert.match(pace([0, 1, 3])!, /^All of it came within 3 hours/);
    assert.match(pace([0, 1, 2, 3, 20])!, /^Most of it came quickly: 4 of the 5 outlets/);
    assert.match(pace([0, 10, 20, 30])!, /^Coverage built gradually: only 1 of the 4/);
    assert.match(pace([0, 2, 72])!, /^Coverage has continued for 3 days/);
  });

  test('formatSpan', () => {
    assert.equal(formatSpan(0.2), 'under an hour');
    assert.equal(formatSpan(1), '1 hour');
    assert.equal(formatSpan(47), '47 hours');
    assert.equal(formatSpan(72), '3 days');
  });

  test('rank by viral score; ties share the better rank', () => {
    const peers = [90, 70, 70, 40].map((viralScore) => ({ viralScore }));
    assert.equal(scoreRank({ viralScore: 90 }, peers), 1);
    assert.equal(scoreRank({ viralScore: 70 }, peers), 2);
    assert.equal(scoreRank({ viralScore: 40 }, peers), 4);
  });

  test('indexable: English AI summary and at least three outlets', () => {
    assert.ok(
      isIndexableStory(
        story([
          ['Dawn', 0],
          ['Reuters', 1],
          ['BBC', 2],
        ]),
      ),
    );
    assert.ok(
      !isIndexableStory(
        story([
          ['Dawn', 0],
          ['Reuters', 1],
        ]),
      ),
      'two outlets',
    );
    assert.ok(
      !isIndexableStory(
        story([
          ['Dawn', 0],
          ['Dawn', 1],
          ['Reuters', 2],
        ]),
      ),
      'two outlets, three articles',
    );
    assert.ok(
      !isIndexableStory(
        story(
          [
            ['Dawn', 0],
            ['Reuters', 1],
          ],
          { fallback: true },
        ),
      ),
    );
    assert.ok(
      !isIndexableStory(
        story(
          [
            ['Dawn', 0],
            ['Reuters', 1],
          ],
          { indonesian: true },
        ),
      ),
      'AI text in another language',
    );
  });

  test('cards describe what happened; non-AI stories fall back to the spread sentence', () => {
    const ai = {
      ...story([
        ['Dawn', 0],
        ['Reuters', 1],
      ]),
      metaDescription: 'Floods hit Lahore after record rain.',
    };
    assert.equal(cardSummary(ai), 'Floods hit Lahore after record rain.');
    const fallback = {
      ...story(
        [
          ['Dawn', 0],
          ['Reuters', 1],
        ],
        { fallback: true },
      ),
      metaDescription: 'Headline. 2 outlets are covering this story.',
    };
    assert.equal(
      cardSummary(fallback),
      'First reported by Dawn; 1 more outlet followed within 1 hour.',
    );
  });

  test('capping keeps the earliest source and the newest ones', () => {
    assert.deepEqual(capSources([1, 2, 3, 4, 5, 6], 4), [1, 4, 5, 6]);
    assert.deepEqual(capSources([1, 2, 3], 4), [1, 2, 3]);
  });

  test('capping keeps every outlet that still counts (Chinakuri mine: 10 outlets, 8 listed)', () => {
    // Oldest first: A's first report, then B and C early, then a run of A and D articles.
    const list = ['A1', 'B1', 'C1', 'A2', 'D1', 'A3', 'D2', 'A4', 'D3', 'A5'];
    const outlet = (s: string) => s[0]!;
    const capped = capSources(list, 6, outlet);
    assert.equal(capped.length, 6);
    assert.equal(capped[0], 'A1', 'the first report stays');
    assert.deepEqual(new Set(capped.map(outlet)), new Set(['A', 'B', 'C', 'D']));
    // The places left go to the newest articles, in their original order.
    assert.deepEqual(capped, ['A1', 'B1', 'C1', 'A4', 'D3', 'A5']);
    // Without an outlet key the old rule applies: first report plus the newest.
    assert.deepEqual(capSources(list, 6), ['A1', 'A3', 'D2', 'A4', 'D3', 'A5']);
  });

  test('outlets are counted by domain: a bare-domain name is not a second outlet', () => {
    const src = (publisherName: string, publisherDomain: string) => ({
      publisherName,
      publisherDomain,
      articleTitle: 't',
      articleUrl: `https://${publisherDomain}/${publisherName}`,
      publishedAt: new Date(T0).toISOString(),
    });
    const sources = [
      src('The Independent', 'independent.co.uk'),
      src('independent.co.uk', 'independent.co.uk'),
      src('The Hindu', 'thehindu.com'),
    ];
    assert.equal(countOutlets(sources), 2);
    // Two outlets: under the index threshold, though three names are listed.
    assert.ok(
      !isIndexableStory({
        sources,
        headline: 'Karnataka High Court Orders Forest Survey',
        aiSummaryBullets: ['a', 'b', 'c'],
        aiContextParagraph: 'The court ordered a survey of forest land across the state.',
      } as unknown as Parameters<typeof isIndexableStory>[0]),
    );
    const c = story([
      ['The Independent', 0],
      ['independent.co.uk', 1],
    ]);
    c.sources[1]!.publisherDomain = c.sources[0]!.publisherDomain;
    assert.deepEqual(
      storySpread(c).outlets.map((o) => [o.publisherName, o.articles]),
      [['The Independent', 2]],
    );
  });

  test('a story whose first report dropped off its list never names a first outlet', () => {
    // First seen at T0 (Dec 4, 22:00 UTC = Dec 5 WIB); the listed reports start 14 days later
    // (Dec 18, 22:00 UTC = Dec 19 WIB). The page dates coverage by what it lists, as the
    // coverage timeline does, never by the pruned first report.
    const c = story(
      [
        ['Okezone', 336],
        ['Detik', 337],
        ['Antara', 340],
      ],
      { firstSeenHours: 0 },
    );
    const s = storySpread(c);
    assert.ok(s.truncated);
    assert.equal(s.coveredSince, c.sources[0]!.publishedAt);
    assert.equal(
      spreadSentence(c),
      'Covered since Dec 19, 2026; its 3 most recent reports come from 3 outlets.',
    );
    assert.equal(formatSpan(s.spanHours), '4 hours');
    assert.equal(paceSentence(s), null);
    // A long listed run still reads as a developing story.
    const long = storySpread(
      story(
        [
          ['Okezone', 100],
          ['Detik', 200],
          ['Antara', 340],
        ],
        { firstSeenHours: 0 },
      ),
    );
    assert.match(paceSentence(long)!, /^Coverage has continued for 10 days/);
    // A first report on the list (within the hour) is not truncated.
    assert.ok(
      !storySpread(
        story(
          [
            ['Dawn', 0.5],
            ['BBC', 2],
          ],
          { firstSeenHours: 0 },
        ),
      ).truncated,
    );
  });

  test('firstDetectedAt follows the earliest listed report', () => {
    const c = story(
      [
        ['Okezone', 336],
        ['Detik', 337],
      ],
      { firstSeenHours: 0 },
    );
    const aligned = withListedFirstDetected(c);
    assert.equal(aligned.firstDetectedAt, c.sources[0]!.publishedAt);
    assert.equal(c.firstDetectedAt, new Date(T0).toISOString(), 'input is not changed');
    assert.ok(!storySpread(aligned).truncated);
    // Already on a listed report: the same object comes back.
    assert.equal(withListedFirstDetected(aligned), aligned);
  });
});

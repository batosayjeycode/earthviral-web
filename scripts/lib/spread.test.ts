/** How a story spread (src/lib/spread.ts): standfirst, pace and the single-outlet noindex rule. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  cardSummary,
  formatSpan,
  isIndexableStory,
  paceSentence,
  scoreRank,
  spreadSentence,
  storySpread,
} from '../../src/lib/spread.ts';
import { FALLBACK_MARKER } from '../../src/lib/summary.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-04T22:00:00Z');

/** Sources as [publisher, hours after T0]; listed in any order. */
function story(
  sources: Array<[string, number]>,
  opts: { search?: number; fallback?: boolean } = {},
): ViralClusterStaticRecord {
  return {
    countryName: 'Pakistan',
    aiContextParagraph: opts.fallback ? `${FALLBACK_MARKER}.` : 'An AI-written paragraph.',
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

  test('indexable: AI summary and at least two outlets', () => {
    assert.ok(
      isIndexableStory(
        story([
          ['Dawn', 0],
          ['Reuters', 1],
        ]),
      ),
    );
    assert.ok(
      !isIndexableStory(
        story([
          ['Dawn', 0],
          ['Dawn', 1],
        ]),
      ),
      'one outlet, two articles',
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
});

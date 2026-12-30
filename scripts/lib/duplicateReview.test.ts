/** AI review of likely duplicate stories (intelligence/duplicateReview.ts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';
import {
  duplicateCandidates,
  pairKey,
  parseAnswers,
  pruneReviews,
  reviewDuplicates,
  type DuplicatePair,
} from './intelligence/duplicateReview.ts';
import type { JsonPrompt } from './intelligence/generateAiSummaries.ts';

const NOW = new Date('2026-12-30T05:20:00Z');

function story(
  slug: string,
  headline: string,
  over: Partial<ViralClusterStaticRecord> = {},
): ViralClusterStaticRecord {
  return {
    id: slug,
    slug,
    canonicalPath: `/news/sa/${slug}/`,
    countryCode: 'SA',
    headline,
    seoTitle: headline,
    aiSummaryBullets: [`${headline}.`],
    metaDescription: headline,
    firstDetectedAt: '2026-12-30T01:00:00Z',
    lastUpdatedBatchAt: '2026-12-30T05:20:00Z',
    sources: [],
    entityTags: [],
    ...over,
  } as unknown as ViralClusterStaticRecord;
}

// The 30 Dec 2026 case: one attack, three single-source stories in Saudi Arabia.
const facility = story(
  'houthis-attack-saudi-energy-facility',
  'Houthis Attack Saudi Energy Facility, Warn of Seven Port Evacuations',
);
const oil = story(
  'houthis-attack-saudi-energy-facilities',
  'Oil Prices Decline Following Houthi Attacks On Saudi Energy Sites',
  { seoTitle: 'Houthis Attack Saudi Energy Facilities' },
);
const ceasefire = story(
  'saudi-houthi-ramadan-ceasefire-prospects',
  'Potential for Saudi-Houthi Ceasefire During Ramadan Period Debated',
);

/** A judge that answers from a set of keys judged "same". */
const judge = (same: Set<string>, log: JsonPrompt[] = []) => {
  return async (prompt: JsonPrompt) => {
    log.push(prompt);
    const ids = [
      ...prompt.user.matchAll(
        /^#(\d+) PAIR\nA: "(.*)" \(first[^\n]*\n(?: {2}[^\n]*\n)*B: "(.*)" \(first/gm,
      ),
    ];
    return {
      answers: ids.map(([, id, ha, hb]) => ({
        id: Number(id),
        same: [...same].some((k) => k.includes(ha!) && k.includes(hb!)),
      })),
    };
  };
};
const headlines = (p: DuplicatePair) => `${p.a.headline} | ${p.b.headline}`;

describe('duplicate review: candidates', () => {
  it('proposes reworded duplicates the keyword merge misses, and not unrelated stories', () => {
    const pairs = duplicateCandidates([facility, oil, ceasefire], NOW);
    assert.deepEqual(
      pairs.map((p) => p.key),
      [pairKey(facility, oil)],
    );
  });

  it('skips other countries, distant dates and pairs with no recent coverage', () => {
    const otherCountry = { ...oil, canonicalPath: '/news/ye/x/', countryCode: 'YE' };
    const longAgo = {
      ...oil,
      canonicalPath: '/news/sa/y/',
      firstDetectedAt: '2026-12-20T00:00:00Z',
    };
    assert.equal(duplicateCandidates([facility, otherCountry, longAgo], NOW).length, 0);
    const quiet = {
      lastUpdatedBatchAt: '2026-12-20T00:00:00Z',
      firstDetectedAt: '2026-12-19T00:00:00Z',
    };
    assert.equal(
      duplicateCandidates(
        [
          { ...facility, ...quiet },
          { ...oil, ...quiet },
        ],
        NOW,
      ).length,
      0,
    );
  });
});

describe('duplicate review: verdicts', () => {
  const pairs = duplicateCandidates([facility, oil], NOW);
  const sameKey = new Set([headlines(pairs[0]!)]);

  it('merges a new story into a published one on one judge', async () => {
    const r = await reviewDuplicates(pairs, {}, NOW, {
      ask: judge(sameKey),
      confirm: null,
      isNew: (c) => c === oil,
    });
    assert.deepEqual([...r.merge], [pairs[0]!.key]);
    assert.equal(r.reviews[pairs[0]!.key]?.verdict, 'same');
  });

  it('merges two published stories only when the second judge agrees', async () => {
    const agree = await reviewDuplicates(pairs, {}, NOW, {
      ask: judge(sameKey),
      confirm: judge(sameKey),
      isNew: () => false,
    });
    assert.equal(agree.merge.size, 1);
    const disagree = await reviewDuplicates(pairs, {}, NOW, {
      ask: judge(sameKey),
      confirm: judge(new Set()),
      isNew: () => false,
    });
    assert.equal(disagree.merge.size, 0);
    assert.equal(disagree.reviews[pairs[0]!.key]?.verdict, 'disputed');
    const noSecond = await reviewDuplicates(pairs, {}, NOW, {
      ask: judge(sameKey),
      confirm: null,
      isNew: () => false,
    });
    assert.equal(noSecond.merge.size, 0);
    assert.equal(noSecond.reviews[pairs[0]!.key]?.verdict, 'disputed');
  });

  it('asks about a pair once: a stored verdict is reused', async () => {
    const calls: JsonPrompt[] = [];
    const stored = {
      [pairs[0]!.key]: { verdict: 'different' as const, at: '2026-12-30T02:20:00Z' },
    };
    const r = await reviewDuplicates(pairs, stored, NOW, {
      ask: judge(sameKey, calls),
      confirm: null,
      isNew: () => true,
    });
    assert.equal(calls.length, 0);
    assert.equal(r.merge.size, 0);
    assert.equal(r.stats.known, 1);
  });

  it('a failed call or a missing answer leaves the pair for the next batch', async () => {
    const failed = await reviewDuplicates(pairs, {}, NOW, {
      ask: async () => {
        throw new Error('HTTP 503');
      },
      confirm: null,
      isNew: () => true,
    });
    assert.deepEqual(failed.reviews, {});
    assert.equal(failed.stats.unjudged, 1);
    const silent = await reviewDuplicates(pairs, {}, NOW, {
      ask: async () => ({ answers: [] }),
      confirm: null,
      isNew: () => true,
    });
    assert.deepEqual(silent.reviews, {});
    const stopped = await reviewDuplicates(pairs, {}, NOW, {
      ask: judge(sameKey),
      confirm: null,
      isNew: () => true,
      stop: () => true,
    });
    assert.equal(stopped.stats.calls, 0);
    assert.equal(stopped.stats.unjudged, 1);
  });

  it('parses only explicit answers', () => {
    assert.deepEqual(
      parseAnswers(
        {
          answers: [
            { id: 1, same: true },
            { id: 0, same: 'yes' },
          ],
        },
        3,
      ),
      [null, true, null],
    );
    assert.deepEqual(parseAnswers(null, 1), [null]);
  });

  it('drops verdicts for retired stories and old verdicts', () => {
    const key = pairKey(facility, oil);
    const live = new Set([facility.canonicalPath, oil.canonicalPath]);
    const reviews = { [key]: { verdict: 'different' as const, at: '2026-12-29T00:00:00Z' } };
    assert.deepEqual(pruneReviews(reviews, live, NOW), reviews);
    assert.deepEqual(pruneReviews(reviews, new Set([facility.canonicalPath]), NOW), {});
    assert.deepEqual(pruneReviews(reviews, live, new Date('2027-01-20T00:00:00Z')), {});
  });
});

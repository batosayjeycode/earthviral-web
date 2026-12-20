/** Outlet counts kept out of story text (scripts/lib/intelligence/outletCounts.ts, E2). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  coverageBreadth,
  stripOutletCounts,
  withoutOutletCounts,
} from './intelligence/outletCounts.ts';
import { describeAttention, heuristicSummary } from './intelligence/generateAiSummaries.ts';

test('counts of news outlets become "multiple"; other numbers stay', () => {
  const cases: Array<[string, string]> = [
    // The Chinakuri mine story: written at 10 outlets, its page lists 8.
    [
      'High coverage velocity across ten independent media outlets, driven by the death toll.',
      'High coverage velocity across multiple independent media outlets, driven by the death toll.',
    ],
    [
      'Ten independent outlets are covering this story.',
      'Multiple independent outlets are covering this story.',
    ],
    [
      'It was reported by at least three independent media outlets.',
      'It was reported by multiple independent media outlets.',
    ],
    [
      'Three Brazilian outlets reported the strike.',
      'Multiple Brazilian outlets reported the strike.',
    ],
    [
      'Reported by Dawn and Geo and 3 other outlets since 2026-12-01.',
      'Reported by Dawn and Geo and multiple other outlets since 2026-12-01.',
    ],
    // Unchanged: informants, one outlet, shops, and numbers that are not counts of outlets.
    ['Two sources said the talks failed.', 'Two sources said the talks failed.'],
    [
      '1 independent outlet is covering this story.',
      '1 independent outlet is covering this story.',
    ],
    ['The company has 12 outlets in Jakarta.', 'The company has 12 outlets in Jakarta.'],
    [
      '10 days of coverage by outlets were tracked.',
      '10 days of coverage by outlets were tracked.',
    ],
  ];
  for (const [input, expected] of cases) assert.equal(stripOutletCounts(input), expected);
});

test('summaries keep their object when there is nothing to change', () => {
  const text = {
    metaDescription: 'Rescue work continues at the mine.',
    aiSummaryBullets: ['Two sources said rescue work continues.'],
    aiContextParagraph: 'Reported by five independent outlets.',
    whyItIsViral: 'Covered by several outlets.',
  };
  const out = withoutOutletCounts(text);
  assert.equal(out.aiContextParagraph, 'Reported by multiple independent outlets.');
  assert.equal(out.metaDescription, text.metaDescription);
  const clean = { ...text, aiContextParagraph: 'Reported widely.' };
  assert.equal(withoutOutletCounts(clean), clean);
});

test('the model and the non-AI text get coverage in words, never a count', () => {
  assert.equal(coverageBreadth(1), 'a single outlet');
  assert.equal(coverageBreadth(3), 'a few outlets');
  assert.equal(coverageBreadth(6), 'several outlets');
  assert.equal(coverageBreadth(10), 'many outlets');
  const metrics = { publishers: 10, velocity: 80, search: 0, viralScore: 90, trendKeyword: null };
  assert.equal(
    describeAttention({ countryName: 'India', metrics }),
    'Many outlets are covering this story, with coverage accelerating in the latest batch.',
  );
  const articles = Array.from({ length: 7 }, (_, i) => ({
    publisherName: `Outlet ${i}`,
    publisherDomain: `outlet${i}.example`,
    title: `Rescue continues at Chinakuri coal mine as toll rises ${i}`,
    snippet: '',
    publishedAt: `2026-12-19T0${i}:00:00Z`,
  }));
  const fallback = heuristicSummary({ countryCode: 'IN', countryName: 'India', articles, metrics });
  assert.doesNotMatch(
    [fallback.metaDescription, fallback.aiContextParagraph, fallback.whyItIsViral].join(' '),
    /\b\d+\s+(?:independent\s+|other\s+)?outlets?\b/,
  );
});

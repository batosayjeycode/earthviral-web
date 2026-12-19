/** Newsletter drafts (scripts/lib/newsletter.ts): parsing the weekly article and the email. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  WRITE_PROMPT,
  composeNewsletter,
  parseWeekly,
  sentences,
  spreadOf,
  textBar,
} from './newsletter.ts';

const md = `---
title: 'Shutdown Averted, Punch Dies'
description: 'A US funding bill and the death of Punch led the week''s news.'
published: 2026-12-12
draft: false
---

EarthViral published 363 new stories this week.

## The week's most viral stories

### 1. [US Senate Passes Funding Bill](/news/us/senate-bill/) (United States)

First reported by CBS News; 10 more outlets followed within 3 days. Reporting: [BBC](https://bbc.co.uk/x).

The Senate's 82-14 vote came hours before the deadline. It keeps agencies funded. Trump will sign it.

### 2. [Punch The Macaque Dies](/news/jp/punch/) (Japan)

First reported by CNA; 13 more outlets followed within 11 hours.

Punch died on Friday. He was one.

## Across regions

- Asia: 166 new stories; the most viral was "A" (Indonesia).
- Europe: 83 new stories; the most viral was "B" (United Kingdom).

## What to watch next week

- Whether the bill is signed.
`;

describe('newsletter draft', () => {
  const issue = parseWeekly('2026-w50', md);

  test('parses the article: front matter, stories, regions, watch list', () => {
    assert.equal(issue.title, 'Shutdown Averted, Punch Dies');
    assert.equal(
      issue.description,
      "A US funding bill and the death of Punch led the week's news.",
    );
    assert.deepEqual(
      issue.stories.map((s) => [s.rank, s.title, s.path, s.country]),
      [
        [1, 'US Senate Passes Funding Bill', '/news/us/senate-bill/', 'United States'],
        [2, 'Punch The Macaque Dies', '/news/jp/punch/', 'Japan'],
      ],
    );
    assert.match(issue.stories[0]!.dataLine, /^First reported by CBS News; .* Reporting: BBC\.$/);
    assert.deepEqual(
      issue.regions.map((r) => [r.region, r.stories]),
      [
        ['Asia', 166],
        ['Europe', 83],
      ],
    );
    assert.deepEqual(issue.watch, ['Whether the bill is signed.']);
  });

  test('region bars are text, so email editors keep them', () => {
    // 10 at most: a run of blocks can't wrap, and 20 overflowed phone screens.
    assert.equal(textBar(89, 89), '█'.repeat(10));
    assert.equal(textBar(45, 89), '█'.repeat(5));
    assert.equal(textBar(0, 89), '█', 'never empty');
  });

  test('helpers: first sentences and spread from the data line', () => {
    assert.equal(sentences('One. Two! Three?', 2), 'One. Two!');
    // Decimals don't end a sentence (the 2026-w51 email opened with "5 meters.").
    assert.equal(
      sentences('Water reached 1.5 meters in places. Residents fled. Rain eased.', 2),
      'Water reached 1.5 meters in places. Residents fled.',
    );
    assert.equal(sentences('No end mark', 2), 'No end mark');
    assert.deepEqual(spreadOf('…; 5 more outlets followed within about 2 hours.'), {
      outlets: 6,
      hours: 2,
    });
    assert.deepEqual(spreadOf('First reported by CNA; 13 more outlets followed within 11 hours.'), {
      outlets: 14,
      hours: 11,
    });
    assert.deepEqual(spreadOf('…; 2 more outlets followed within 3 days.'), {
      outlets: 3,
      hours: 72,
    });
    assert.equal(spreadOf('Covered since 1 December.'), null);
  });

  test('composes subject, text and email-safe HTML with tracked links', () => {
    const draft = composeNewsletter(issue, {
      siteUrl: 'https://earthviral.com',
      scoreOf: (p) => (p === '/news/us/senate-bill/' ? 56 : undefined),
      countryCode: (n) => ({ 'United States': 'US', Japan: 'JP' })[n],
    });
    assert.equal(draft.subject, issue.title);
    assert.ok(draft.text.includes(WRITE_PROMPT));
    assert.match(draft.text, /1\. US Senate Passes Funding Bill — 🇺🇸 United States · 🔥 56/);
    // Two sentences of each story's analysis.
    assert.match(draft.text, /came hours before the deadline\. It keeps agencies funded\.\n/);
    assert.match(draft.text, /Asia led with 166 \(67%\)/);
    assert.match(
      draft.text,
      /Fastest to spread: “Punch The Macaque Dies”, 14 outlets within 11 hours/,
    );
    assert.match(
      draft.html,
      /href="https:\/\/earthviral\.com\/weekly\/2026-w50\/\?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=2026-w50"/,
    );
    assert.doesNotMatch(draft.html, /<style|class="/, 'inline styles only');
    assert.match(draft.html, /Shutdown Averted, Punch Dies/);
  });
});

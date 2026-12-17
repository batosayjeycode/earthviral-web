/** Weekly magazine layout (src/lib/weeklyLayout.ts): lede, story cards, region bars, callout. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TOC_MARKER, weeklyLayout } from '../../src/lib/weeklyLayout.ts';

const html = `<p>EarthViral published 363 new stories this week.</p>
<h2 id="the-weeks-most-viral-stories">The week’s most viral stories</h2>
<h3 id="1-senate">1. <a href="/news/us/senate-bill/">US Senate Passes Funding Bill</a> (United States)</h3>
<p>First reported by CBS News; 10 more outlets followed.</p>
<p>The Senate’s 82-14 vote came hours before the deadline.</p>
<h3 id="2-punch">2. Punch The Macaque Dies (Japan)</h3>
<p>First reported by CNA.</p>
<p>Punch died on Friday.</p>
<h2 id="across-regions">Across regions</h2>
<ul>
<li>Asia: 166 new stories; the most viral was “A” (Indonesia).</li>
<li>Europe: 83 new stories; the most viral was “B” (United Kingdom).</li>
</ul>
<h2 id="what-to-watch-next-week">What to watch next week</h2>
<ul>
<li>Whether the bill is signed.</li>
</ul>`;

describe('weekly layout', () => {
  const x = weeklyLayout(html, {
    storyInfo: (path) =>
      path === '/news/us/senate-bill/' ? { viralScore: 58, intensityTier: 'active' } : undefined,
    countryCode: (name) => ({ 'United States': 'US', Japan: 'JP' })[name],
  });

  test('wraps the intro as a lede, followed by the "In this issue" marker', () => {
    assert.match(
      x.html,
      /^<div class="wk-lede"><p>EarthViral published[\s\S]*?<\/div><!--wk-toc-->/,
    );
    assert.ok(x.html.includes(TOC_MARKER));
  });

  test('turns each ranked story into a card with flag, live score and data line', () => {
    assert.deepEqual(x.stories, [
      { rank: 1, id: '1-senate', title: 'US Senate Passes Funding Bill' },
      { rank: 2, id: '2-punch', title: 'Punch The Macaque Dies' },
    ]);
    assert.equal((x.html.match(/<section class="wk-story"/g) ?? []).length, 2);
    assert.match(x.html, /🇺🇸<\/span> United States/);
    assert.match(x.html, /data-tier="active"><span aria-hidden="true">🔥<\/span> 58/);
    // A story page that no longer exists has no score badge.
    assert.equal((x.html.match(/wk-score/g) ?? []).length, 1);
    assert.match(x.html, /<p class="wk-meta">First reported by CBS News/);
    // The rank stays readable for screen readers; the country moves out of the heading.
    assert.match(x.html, /<h3 id="1-senate"><span class="sr-only">1\. <\/span><a /);
    assert.doesNotMatch(x.html, /\(United States\)<\/h3>/);
  });

  test('regions become bars scaled to the largest, and totals add up', () => {
    assert.match(x.html, /<ul class="wk-regions">/);
    assert.match(x.html, /<strong>Asia<\/strong><span class="tabular">166 stories/);
    assert.match(x.html, /width:50%/); // 83 of 166
    assert.match(x.html, /Most viral: “A”/);
    assert.deepEqual(x.totals, { stories: 249, regions: 2, countries: 2 });
  });

  test('"What to watch" becomes a callout; other structure is left alone', () => {
    assert.match(x.html, /<ul class="wk-watch">/);
    const plain = weeklyLayout('<p>Just prose.</p>');
    assert.equal(plain.html, '<p>Just prose.</p>'); // no sections: plain prose
    assert.deepEqual(plain.totals, { stories: null, regions: 0, countries: 0 });
  });
});

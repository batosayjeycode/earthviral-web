/** Weekly articles (src/lib/weekly.ts): when an article may be published, and story unlinking. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  MIN_ARTICLE_WORDS,
  articleProblems,
  formatArticleDate,
  headingLevels,
  unlinkMissingStories,
  wordCount,
} from '../../src/lib/weekly.ts';
import { draftMarkdown, isoWeek, parseDraftText, pickStories } from '../weekly-draft.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const prose = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const ready = {
  title: 'What the world talked about this week',
  description: 'Floods in Malaysia, an election upset in Chile and why some stories spread faster.',
  draft: false,
  body: `## The week\n\n${prose(MIN_ARTICLE_WORDS)}\n\n### Detail\n\nMore.`,
};

describe('weekly articles', () => {
  test('a finished article has no problems', () => {
    assert.deepEqual(articleProblems(ready), []);
  });

  test('drafts, leftover prompts, short bodies and bad descriptions are held back', () => {
    assert.match(articleProblems({ ...ready, draft: true }).join(), /draft/);
    assert.match(
      articleProblems({ ...ready, body: `${ready.body}\n\n[WRITE: your take]` }).join(),
      /body still has/,
    );
    assert.match(articleProblems({ ...ready, title: '[WRITE: title]' }).join(), /title still/);
    assert.match(articleProblems({ ...ready, body: prose(50) }).join(), /50 words/);
    assert.match(articleProblems({ ...ready, description: 'Too short.' }).join(), /10 characters/);
  });

  test('headings start at ## and never skip a level', () => {
    assert.match(
      articleProblems({ ...ready, body: `# Title\n\n${ready.body}` }).join(),
      /# heading/,
    );
    assert.match(
      articleProblems({ ...ready, body: `${ready.body}\n\n##### Deep` }).join(),
      /jumps from ### to #####/,
    );
    assert.deepEqual(headingLevels('## A\n```\n# not a heading\n```\n### B'), [2, 3]);
  });

  test('word count ignores link targets and Markdown syntax', () => {
    assert.equal(wordCount('## Two words\n\n- [Read more](https://example.com/a-b-c)'), 4);
  });

  test('links to deleted stories become plain text; live and external links stay', () => {
    const html =
      '<p><a href="/news/my/live-story/">Live</a>, <a href="/news/my/gone/">Gone <em>story</em></a> ' +
      'and <a href="https://reuters.com/x">Reuters</a>.</p>';
    assert.equal(
      unlinkMissingStories(html, new Set(['/news/my/live-story/'])),
      '<p><a href="/news/my/live-story/">Live</a>, Gone <em>story</em> ' +
        'and <a href="https://reuters.com/x">Reuters</a>.</p>',
    );
  });

  test('dates are calendar days', () => {
    assert.equal(formatArticleDate(new Date('2026-12-07')), '7 December 2026');
  });

  test('ISO weeks', () => {
    assert.deepEqual(isoWeek(new Date('2026-12-05T08:18:00Z')), { year: 2026, week: 49 });
    assert.deepEqual(isoWeek(new Date('2027-01-01T00:00:00Z')), { year: 2026, week: 53 });
  });

  const fake = (country: string, viralScore: number, i: number) =>
    ({
      countryCode: country,
      countryName: country,
      region: 'Asia',
      viralScore,
      headline: `Story ${i}`,
      canonicalPath: `/news/${country}/story-${i}/`,
      signalBreakdown: { publicSearchSignalScore: 0 },
      sources: ['Dawn', 'Reuters'].map((publisherName, j) => ({
        publisherName,
        articleUrl: `https://example.com/${i}/${j}`,
        publishedAt: `2026-12-0${j + 1}T00:00:00Z`,
      })),
    }) as unknown as ViralClusterStaticRecord;

  test('the draft lists the most viral stories, at most two per country', () => {
    const stories = [99, 98, 97, 50, 40].map((s, i) => fake(i < 3 ? 'my' : `c${i}`, s, i));
    assert.deepEqual(
      pickStories(stories).map((c) => c.viralScore),
      [99, 98, 50, 40],
    );
  });

  test('a fresh draft is never publishable as is', () => {
    const draft = draftMarkdown([fake('my', 90, 1)], new Date('2026-12-05T08:00:00Z'));
    const body = draft.split('---\n').slice(2).join('---\n');
    assert.match(draft, /draft: true/);
    assert.match(draft, /\[Dawn\]\(https:\/\/example.com\/1\/0\)/);
    assert.ok(
      articleProblems({ title: 'T', description: 'x'.repeat(60), draft: false, body }).some((p) =>
        p.includes('[WRITE'),
      ),
    );
    assert.deepEqual(headingLevels(body), [2, 3, 2, 2]);
  });

  const sentence = (n: number) => 'This is a sentence about the week. '.repeat(n).trim();
  const aiText = {
    title: 'Floods, a refinery fire and a new press secretary',
    description:
      'The week in viral news: a refinery fire in Indonesia, a new White House press secretary and more.',
    intro: [sentence(6), sentence(6)],
    takes: [sentence(6)],
    regions: sentence(6),
    watch: [sentence(2), sentence(2)],
  };

  test('an AI draft is checked for shape and length', () => {
    assert.deepEqual(parseDraftText(aiText, 1), aiText);
    assert.match((parseDraftText({ ...aiText, takes: [] }, 1) as { error: string }).error, /takes/);
    assert.match(
      (parseDraftText({ ...aiText, description: 'Short.' }, 1) as { error: string }).error,
      /description/,
    );
  });

  test('an AI draft has no prompts left but stays a draft, marked AI-assisted', () => {
    const draft = draftMarkdown([fake('my', 90, 1)], new Date('2026-12-05T08:00:00Z'), aiText);
    assert.doesNotMatch(draft, /\[WRITE/);
    assert.match(draft, /^draft: true$/m);
    assert.match(draft, /^aiAssisted: true$/m);
    assert.match(draft, /^title: "Floods, a refinery fire and a new press secretary"$/m);
    assert.match(draft, /^- This is a sentence/m);
  });
});

/** Editorial checks: contested figures (E3) and unsupported titles (E4). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  TitleEvidence,
  contestedFigures,
  figuresIn,
  removeTitle,
  unsupportedTitles,
} from './intelligence/editorialChecks.ts';
import {
  createSummarizer,
  setGroundingRetryBudget,
  setTitleEvidence,
} from './intelligence/generateAiSummaries.ts';

const article = (publisherName: string, title: string, snippet = '') => ({
  publisherName,
  publisherDomain: `${publisherName.toLowerCase().replace(/\W/g, '')}.example`,
  title,
  snippet,
  publishedAt: '2026-12-19T10:00:00Z',
});

// The Chinakuri coal mine story (19 Dec 2026): one Australian report of 50 deaths, while
// Indian outlets reporting later still said 42.
const chinakuri = {
  countryCode: 'IN',
  countryName: 'India',
  articles: [
    article(
      'India Today',
      '42 dead, 11 missing: The labour supply trail under scanner in Bengal mine tragedy',
    ),
    article('CNA', 'Hopes fade for survivors of India coal mine blast with 42 dead'),
    article('Deutsche Welle', 'India news: West Bengal coal mine blast toll rises to 42'),
    article(
      'The Hindu',
      'West Bengal mine blast: Rescuers reach areas where 20 workers may be trapped; 34 of 42 bodies recovered',
    ),
    article('The West Australian', 'Grief, anger mount as India mine blast deaths reach 50'),
  ],
  metrics: { viralScore: 90, publishers: 5, velocity: 80, search: 0, trendKeyword: null },
};

describe('figures', () => {
  test('reads what a number counts, not ages, years or another clause', () => {
    const f = (t: string) => figuresIn(t).map((x) => `${x.figure} ${x.kind}`);
    assert.deepEqual(f('42 dead, 11 missing'), ['42 dead', '11 missing']);
    assert.deepEqual(f('the death toll has reached 50'), ['50 dead']);
    assert.deepEqual(f('deaths reach 50'), ['50 dead']);
    assert.deepEqual(f('Earthquake in China kills at least 61 as rescuers search'), ['61 dead']);
    assert.deepEqual(f('over 1,700 injured after a 5.8 magnitude quake'), ['1700 injured']);
    assert.deepEqual(f('Ginette Kolinka has died at 101'), []);
    assert.deepEqual(f('the singer died at age 62 in 2026'), []);
    assert.deepEqual(f('Three men were arrested after holding 20 monks hostage'), []);
    assert.deepEqual(f('Polisi menangkap 5 orang, 3 tewas'), ['3 dead']);
  });

  test('a lone figure against one that several outlets report must be attributed', () => {
    const issues = contestedFigures(
      'In Asansol, the death toll has reached 50, with 11 people still missing.',
      chinakuri,
    );
    assert.equal(issues.length, 1);
    assert.equal(issues[0]!.figure, '50');
    assert.deepEqual(issues[0]!.supportedBy, ['The West Australian']);
    assert.ok(issues[0]!.others.some((o) => o.figure === '42' && o.outlets.length >= 3));
    // Attributed, or the figure most outlets report: fine.
    for (const ok of [
      'The death toll has reached 50, according to The West Australian.',
      'Reports differ: 42 dead in Indian outlets, while one report put the toll at 50.',
      'The death toll stands at 42, with 11 people still missing.',
    ])
      assert.deepEqual(contestedFigures(ok, chinakuri), [], ok);
  });

  test('two incidents with one report each are not a conflict', () => {
    const yemen = {
      ...chinakuri,
      articles: [
        article('Times of India', 'At least 33 dead in airstrikes on village near Sanaa'),
        article('France 24', 'Market attack in Taiz kills 30'),
      ],
    };
    assert.deepEqual(
      contestedFigures('At least 33 people died in airstrikes near Sanaa.', yemen),
      [],
    );
  });
});

describe('titles', () => {
  const veterans = {
    ...chinakuri,
    countryCode: 'GB',
    countryName: 'United Kingdom',
    articles: [
      article(
        'BBC',
        'Nuclear test veterans will get full truth, says Burnham, as he confirms independent panel',
      ),
      article(
        'Evening Standard',
        'Panel on nuclear weapons testing will establish truth, Andy Burnham says',
      ),
    ],
  };

  test('a title no source pairs with the name is flagged, and removed keeping the name', () => {
    const text = 'Mayor Andy Burnham has announced an independent inquiry for veterans.';
    const issues = unsupportedTitles(text, veterans);
    assert.deepEqual(
      issues.map((i) => i.phrase),
      ['Mayor Andy Burnham'],
    );
    assert.equal(
      removeTitle(text, issues[0]!),
      'Andy Burnham has announced an independent inquiry for veterans.',
    );
    assert.equal(
      removeTitle('He met the British Prime Minister Andy Burnham in London.', {
        title: 'Prime Minister',
        name: 'Andy Burnham',
        phrase: 'Prime Minister Andy Burnham',
      }),
      'He met Andy Burnham in London.',
    );
  });

  test('a title stated in any source language, or by recent coverage, is accepted', () => {
    const pm = {
      ...veterans,
      articles: [
        article('Le Monde', "UK PM Burnham says no 'breaking bread' with Le Pen"),
        article('Folha de S.Paulo', 'Premiê do Reino Unido, Burnham, propõe Senado eleito'),
      ],
    };
    assert.deepEqual(unsupportedTitles('Prime Minister Andy Burnham proposed a Senate.', pm), []);
    const lula = {
      ...veterans,
      articles: [article('Folha de S.Paulo', 'Lula recebe Pedro Sánchez em Brasília')],
    };
    const text = 'President Lula met Pedro Sánchez in Brasília.';
    assert.equal(unsupportedTitles(text, lula).length, 1);
    const recent = (t: string, outlet: string) => ({
      text: t,
      outlet,
      publishedAt: '2026-12-15T00:00:00Z',
    });
    const now = new Date('2026-12-20T00:00:00Z');
    const evidence = new TitleEvidence(
      [
        recent('President Lula signs decree', 'a.example'),
        recent('Brazil’s President Lula visits Lisbon', 'b.example'),
      ],
      now,
    );
    assert.deepEqual(unsupportedTitles(text, lula, evidence), []);
    // One outlet, an old title, or "former" is not enough.
    const weak = new TitleEvidence(
      [
        recent('President Lula signs decree', 'a.example'),
        {
          ...recent('President Lula at APEC', 'c.example'),
          publishedAt: '2026-11-01T00:00:00Z',
        },
        recent('Former mayor Andy Burnham', 'd.example'),
        recent('ex-mayor Burnham speaks', 'e.example'),
      ],
      now,
    );
    assert.equal(unsupportedTitles(text, lula, weak).length, 1);
    assert.equal(unsupportedTitles('Mayor Andy Burnham spoke.', veterans, weak).length, 1);
  });

  test('a possessive ends the name', () => {
    const t = unsupportedTitles("Minister Fadhlina Sidek's Instagram account was restricted.", {
      ...veterans,
      articles: [article('The Star', 'Fadhlina Sidek social media accounts restricted')],
    });
    assert.deepEqual(
      t.map((i) => i.name),
      ['Fadhlina Sidek'],
    );
  });
});

describe('in the summarizer', () => {
  const summary = (context: string, meta: string) => ({
    headline: 'Rescue Continues At Chinakuri Coal Mine In West Bengal',
    seoTitle: 'Rescue Continues At Chinakuri Coal Mine',
    metaDescription: meta,
    slug: 'rescue-continues-chinakuri-coal-mine',
    aiSummaryBullets: [
      'Rescuers reached areas where workers may be trapped.',
      'Indian outlets reported 42 dead and 11 missing.',
      'Six people were arrested over the blast.',
    ],
    aiContextParagraph: context,
    whyItIsViral: 'Several outlets covered the blast and the rescue.',
    categorySlug: 'disasters-world-events',
    entityTags: ['Chinakuri', 'West Bengal'],
  });
  const filler =
    ' Rescuers in West Bengal continued work at the Chinakuri coal mine as families waited for news of the workers.'.repeat(
      2,
    );
  const meta =
    'Rescue work continues at the Chinakuri coal mine in West Bengal as families wait for news of workers still missing after the blast this week.';
  const realFetch = globalThis.fetch;
  const replies = (bodies: unknown[]) => {
    let i = 0;
    return (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify(bodies[Math.min(i++, bodies.length - 1)]) }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;
  };

  test('a contested figure is fixed by the retry when the model attributes it', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    setGroundingRetryBudget(5);
    setTitleEvidence(undefined);
    const bad = summary(
      `In Asansol, the death toll has reached 50, with 11 people still missing.${filler}`,
      meta,
    );
    const fixed = summary(
      `In Asansol, the death toll has reached 50, according to The West Australian; Indian outlets report 42, with 11 people still missing.${filler}`,
      meta,
    );
    globalThis.fetch = replies([bad, fixed]);
    try {
      const r = await createSummarizer('gemini').summarize(chinakuri);
      assert.equal(r.editorial?.retried, true);
      assert.equal(r.editorial?.figures[0]?.figure, '50');
      assert.deepEqual(r.editorial?.remaining.figures, []);
      assert.match(r.output.aiContextParagraph, /according to The West Australian/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('when the retry keeps it, the sentence is cut', async () => {
    const bad = summary(
      `In Asansol, the death toll has reached 50, with 11 people still missing.${filler}${filler}`,
      meta,
    );
    globalThis.fetch = replies([bad, bad]);
    try {
      const r = await createSummarizer('gemini').summarize(chinakuri);
      assert.equal(r.editorial?.remaining.figures.length, 1);
      assert.doesNotMatch(r.output.aiContextParagraph, /reached 50/);
      assert.match(r.output.aiContextParagraph, /Rescuers in West Bengal/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

/** Story country vs publisher country (PLAN.md T2.4). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { countryEvidence, resolveAboutCountry } from './intelligence/aboutCountry.ts';
import { mentionedCountries } from './intelligence/detectCountry.ts';
import {
  geminiRequestBody,
  openAiRequestBody,
  parseSummaryReply,
  type SummaryInput,
} from './intelligence/generateAiSummaries.ts';
import { writeStaticJson } from './builders/writeStaticJson.ts';
import { selectGlobalTrending } from '../../src/lib/globalTrending.ts';
import { isBlindspot } from '../../src/lib/blindspots.ts';
import { aboutName, foreignLabel, homeStories } from '../../src/lib/storyCountry.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const art = (title: string, snippet = '') => ({ title, snippet });

describe('resolveAboutCountry: the coverage must support the AI', () => {
  // PLAN.md fixture: "Vasseur resigns" in an Australian feed.
  const vasseur = [
    art(
      'Vasseur resigns as Ferrari team principal',
      'The Italian team announced his exit after a winless season.',
    ),
    art('Ferrari boss Fred Vasseur quits', 'Ferrari confirmed the news in Italy on Monday.'),
    art('F1: Vasseur out at Maranello'),
  ];

  test('Vasseur in an AU feed: Italy is kept', () => {
    assert.deepEqual(resolveAboutCountry('IT', 'AU', vasseur), { about: 'IT', reason: 'foreign' });
  });

  // PLAN.md fixture: Prabowo in Miami via VIVA stays Indonesian.
  test('Prabowo in Miami (ID feed): an AI answer of US is not supported', () => {
    const prabowo = [
      art('Prabowo tiba di Miami untuk KTT G20', 'Presiden RI disambut di Amerika Serikat.'),
      art('Prabowo bertemu Trump di Miami', 'Indonesia membahas tarif dengan AS.'),
      art('Prabowo bawa misi Indonesia ke G20'),
    ];
    assert.equal(resolveAboutCountry('US', 'ID', prabowo).about, undefined);
    assert.equal(resolveAboutCountry('US', 'ID', prabowo).reason, 'unsupported');
  });

  test('one mention is not enough; neither is less than twice the home mentions', () => {
    assert.equal(
      resolveAboutCountry('US', 'AU', [
        art('Supercars title won by Feeney in Adelaide, US fans cheer'),
      ]).about,
      undefined,
    );
    const mixed = [
      art('Japan protests as Russian aircraft enter airspace'),
      art('Russian jets near Hokkaido', 'Russia denied it.'),
      art('Tokyo summons Russian envoy'),
      art('Japan scrambles fighters'),
    ];
    // Russia in 3 articles, Japan in 2 (Japan + Tokyo alias): 3 < 2 × 2.
    assert.equal(resolveAboutCountry('RU', 'JP', mixed).about, undefined);
  });

  test('one source: headline and snippet must both name the country (CNA on Malaysia)', () => {
    const ecrl = art(
      "Once cancelled, Malaysia's US$18 billion East Coast Rail Link takes maiden trip",
      "The link connects Port Klang on Malaysia's west coast with Kota Bharu in Kelantan.",
    );
    assert.deepEqual(resolveAboutCountry('MY', 'SG', [ecrl]), { about: 'MY', reason: 'foreign' });
    // Named in the headline only: one mention, not enough.
    const once = art("Malaysia's rail link opens", 'The line runs to the east coast.');
    assert.equal(resolveAboutCountry('MY', 'SG', [once]).about, undefined);
  });

  test('"US$" is an amount, not a mention of the United States', () => {
    assert.deepEqual(mentionedCountries("Malaysia's US$18 billion rail link"), ['MY']);
    assert.ok(mentionedCountries('US troops leave Syria').includes('US'));
  });

  test('a tie with another country is not trusted: "world" when home is never named', () => {
    const taiwan = [
      art('China eyes rising mayoral candidate in Taiwan'),
      art('Taiwan elections: Candidate criticised by China concedes Taipei mayoral race'),
      art('China says reunification with Taiwan cannot be stopped'),
    ];
    // Neither country is trusted, but no article names Australia: not Australian news.
    assert.deepEqual(resolveAboutCountry('CN', 'AU', taiwan), { about: 'world', reason: 'tie' });
    assert.deepEqual(resolveAboutCountry('TW', 'AU', taiwan), { about: 'world', reason: 'tie' });
    const cricket = [
      art('New Zealand win toss, elect to bat against Australia'),
      art('Australia v New Zealand second Test: day one'),
    ];
    assert.equal(resolveAboutCountry('AU', 'SG', cricket).about, 'world');
    // One article naming the home country keeps a tie unsupported.
    const withHome = [...taiwan, art('Australia watches the Taiwan vote, China reacts')];
    assert.equal(resolveAboutCountry('CN', 'AU', withHome).about, undefined);
    assert.equal(resolveAboutCountry('CN', 'AU', withHome).reason, 'unsupported');
    assert.equal(
      resolveAboutCountry('TW', 'AU', [...taiwan, art('Taiwan opposition wins in Taipei')]).about,
      'TW',
    );
  });

  test('"world" needs no home mention and at least two other countries', () => {
    const world = [
      art('GTA VI sets launch sales record in the US'),
      art('GTA VI launch: queues in India and the UK'),
    ];
    assert.deepEqual(resolveAboutCountry('world', 'FR', world), {
      about: 'world',
      reason: 'world',
    });
    assert.equal(resolveAboutCountry('World', 'FR', world).about, 'world');
    assert.equal(
      resolveAboutCountry('world', 'FR', [...world, art('French gamers queue in Paris')]).about,
      undefined,
    );
    assert.equal(resolveAboutCountry('world', 'FR', [art('A new game is out')]).about, undefined);
    // One article naming Japan and China is not an international story.
    assert.equal(
      resolveAboutCountry('world', 'SG', [art('Japan Airlines glitch hits flights to China')])
        .about,
      undefined,
    );
  });

  test('home, missing, untracked or invalid answers keep the story home', () => {
    assert.equal(resolveAboutCountry('AU', 'AU', vasseur).reason, 'home');
    assert.equal(resolveAboutCountry('au', 'AU', vasseur).reason, 'home');
    assert.equal(resolveAboutCountry(undefined, 'AU', vasseur).reason, 'missing');
    assert.equal(resolveAboutCountry('  ', 'AU', vasseur).reason, 'missing');
    assert.equal(resolveAboutCountry('ZZ', 'AU', vasseur).reason, 'invalid');
    assert.equal(resolveAboutCountry('Italy', 'AU', vasseur).reason, 'invalid');
  });

  test("tracked countries named in the feeds' other languages count (Israël, Estados Unidos)", () => {
    const eisenkot = [
      art('Israël : Gadi Eisenkot à la recherche d’une majorité introuvable'),
      art('Israël : Gadi Eisenkot promet de former « rapidement » un gouvernement'),
    ];
    assert.deepEqual(resolveAboutCountry('IL', 'FR', eisenkot), { about: 'IL', reason: 'foreign' });
    assert.equal(countryEvidence([art('Tarifas dos Estados Unidos')]).get('US'), 1);
  });

  test('a country without a hub: its code, or "world", is labelled "world" on its own evidence', () => {
    const serbia = [
      art('Hundreds injured in explosion at Serbian explosives factory'),
      art('Blast at factory in Serbia injures hundreds', 'Rescuers in Belgrade said…'),
    ];
    assert.deepEqual(resolveAboutCountry('RS', 'AU', serbia), { about: 'world', reason: 'world' });
    assert.deepEqual(resolveAboutCountry('world', 'AU', serbia), {
      about: 'world',
      reason: 'world',
    });
    // Named once, or alongside the home country: not enough.
    assert.equal(resolveAboutCountry('RS', 'AU', serbia.slice(0, 1)).about, undefined);
    assert.equal(
      resolveAboutCountry('RS', 'AU', [...serbia, art('Australian workers among the injured')])
        .about,
      undefined,
    );
  });

  test('Northern Ireland is the UK, not Ireland', () => {
    const fire = [
      art('Three die in Londonderry house fire', 'Police in Northern Ireland said…'),
      art('Northern Ireland fire: three adults dead'),
    ];
    assert.equal(countryEvidence(fire).has('IE'), false);
    assert.equal(resolveAboutCountry('world', 'GB', fire).about, undefined);
  });

  test('evidence counts each article once per country, from headline and snippet', () => {
    const ev = countryEvidence([art('Italy and Italian news', 'Rome, Italy'), art('x', 'Milan')]);
    assert.equal(ev.get('IT'), 2);
  });
});

describe('summary schema: aboutCountry', () => {
  const input: SummaryInput = {
    countryCode: 'AU',
    countryName: 'Australia',
    articles: [
      {
        publisherName: 'ABC News',
        publisherDomain: 'abc.net.au',
        title: 'Vasseur resigns as Ferrari team principal',
        snippet: '',
        publishedAt: '2026-12-19T00:00:00Z',
      },
    ],
    metrics: { viralScore: 60, publishers: 3, velocity: 50, search: 0, trendKeyword: null },
  };

  test('both providers ask for it, with the tracked countries listed', () => {
    const gemini = JSON.stringify(geminiRequestBody(input, 'gemini-test'));
    const openai = JSON.stringify(openAiRequestBody(input, 'gpt-test'));
    for (const body of [gemini, openai]) {
      assert.match(body, /"aboutCountry"/);
      assert.match(body, /IT \(Italy\)/);
    }
  });

  test('a missing or odd value never fails the summary', () => {
    const reply = {
      headline: 'Fred Vasseur Resigns As Ferrari Formula One Team Principal Today',
      seoTitle: 'Fred Vasseur Resigns From Ferrari',
      metaDescription:
        'Fred Vasseur has resigned as Ferrari team principal, according to reports carried by Australian outlets covering the Formula One team.',
      slug: 'fred-vasseur-resigns-ferrari',
      aiSummaryBullets: ['Vasseur resigned from Ferrari.', 'Outlets reported the exit today.'],
      aiContextParagraph: 'Fred Vasseur resigned. '.repeat(12),
      whyItIsViral: 'Covered by three outlets in a short time.',
      categorySlug: 'sports',
      entityTags: ['Fred Vasseur', 'Ferrari'],
    };
    assert.equal(parseSummaryReply(reply).success, true);
    const odd = parseSummaryReply({ ...reply, aboutCountry: 42 });
    assert.equal(odd.success && odd.data.aboutCountry, undefined);
    const ok = parseSummaryReply({ ...reply, aboutCountry: 'IT' });
    assert.equal(ok.success && ok.data.aboutCountry, 'IT');
  });
});

// ── Site rules ───────────────────────────────────────────────────────────────

const NOW = new Date('2026-12-19T12:00:00Z');
let n = 0;
function story(
  countryCode: string,
  over: Partial<ViralClusterStaticRecord> = {},
): ViralClusterStaticRecord {
  n++;
  const cc = countryCode.toLowerCase();
  return {
    id: `${cc}-${n}`,
    slug: `story-${n}`,
    canonicalPath: `/news/${cc}/story-${n}/`,
    countryCode,
    countryName: { AU: 'Australia', IT: 'Italy', US: 'United States', BR: 'Brazil' }[countryCode]!,
    countrySlug: { AU: 'australia', IT: 'italy', US: 'united-states', BR: 'brazil' }[countryCode]!,
    region: countryCode === 'AU' ? 'Oceania' : countryCode === 'IT' ? 'Europe' : 'Americas',
    categorySlug: 'sports',
    categoryName: 'Sports',
    headline: `Story ${n} headline`,
    seoTitle: `Story ${n}`,
    metaDescription: 'A story.',
    aiSummaryBullets: ['One.'],
    aiContextParagraph: 'Context.',
    whyItIsViral: 'Covered.',
    viralScore: 50,
    intensityTier: 'high',
    signalBreakdown: {
      verifiedPublisherCount: 3,
      coverageVelocityScore: 50,
      publicSearchSignalScore: 0,
      confidenceLabel: 'Verified Multi-Source',
    },
    firstDetectedAt: '2026-12-19T00:00:00Z',
    lastUpdatedBatchAt: '2026-12-19T09:00:00Z',
    sources: [
      {
        publisherName: `${countryCode} Outlet`,
        publisherDomain: `${cc}.example`,
        articleTitle: `Story ${n}`,
        articleUrl: `https://${cc}.example/${n}`,
        publishedAt: '2026-12-19T00:00:00Z',
      },
    ],
    entityTags: [],
    relatedInCountrySlugs: [],
    relatedInCategorySlugs: [],
    ...over,
  } as ViralClusterStaticRecord;
}

describe('foreign stories on the site', () => {
  test('labels', () => {
    const it = story('AU', { aboutCountry: 'IT' });
    assert.equal(aboutName(it), 'Italy');
    assert.equal(foreignLabel(it), "News about Italy, from Australia's outlets");
    const world = story('AU', { aboutCountry: 'world' });
    assert.equal(foreignLabel(world), "International news, from Australia's outlets");
    assert.equal(foreignLabel(story('AU')), undefined);
    assert.equal(homeStories([it, world]).length, 0);
  });

  test("they don't raise their home country's intensity, map or lists", async () => {
    const home = story('AU', { viralScore: 40 });
    const foreign = story('AU', { viralScore: 90, aboutCountry: 'IT' });
    const res = await writeStaticJson(
      {
        clusters: [home, foreign],
        batchId: 'test',
        generatedAt: NOW,
        nextUpdateAt: NOW,
        isSeed: false,
        digestSummaries: [],
      },
      { dryRun: true },
    );
    const au = res.countries.find((c) => c.code === 'AU')!;
    assert.equal(au.viralScore, 40);
    assert.equal(au.topicCount, 1);
    assert.deepEqual(au.topClusterIds, [home.id]);
    const pulse = res.mapPulse.countries.find((c) => c.code === 'AU')!;
    assert.equal(pulse.topTopic?.slug, home.slug);
    const payload = res.countryPayloads.find((c) => c.code === 'AU')!;
    assert.deepEqual(
      payload.clusters.map((c) => c.slug),
      [home.slug],
    );
  });

  test("Top 9: a foreign story gives way to the about-country's own story", () => {
    const tags = [
      { name: 'Fred Vasseur', slug: 'fred-vasseur' },
      { name: 'Scuderia Ferrari', slug: 'scuderia-ferrari' },
    ];
    const au = story('AU', {
      viralScore: 90,
      aboutCountry: 'IT',
      headline: 'Vasseur resigns as Ferrari principal',
      entityTags: tags,
    });
    const it = story('IT', {
      viralScore: 70,
      headline: 'Vasseur lascia la Ferrari principal',
      entityTags: tags,
    });
    const picks = selectGlobalTrending([au, it], [au, it]).map((p) => p.story.id);
    assert.deepEqual(picks, [it.id]);
    // With no matching story in Italy, it stays.
    assert.deepEqual(
      selectGlobalTrending([au], [au]).map((p) => p.story.id),
      [au.id],
    );
  });

  test('a foreign story is never a blindspot', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      publisherName: `BR Outlet ${i}`,
      publisherDomain: `br${i}.example`,
      articleTitle: `Story ${i}`,
      articleUrl: `https://br${i}.example/x`,
      publishedAt: '2026-12-19T00:00:00Z',
    }));
    const base = {
      viralScore: 80,
      sources: many,
      headline: 'Brazilian Senate Approves The New Federal Budget After A Long Debate',
      aiSummaryBullets: [
        'The Senate approved the budget after a debate that lasted the whole day.',
      ],
      aiContextParagraph:
        'The Brazilian Senate approved the new federal budget on Thursday after a long debate, according to several outlets that covered the vote.',
    };
    const home = story('BR', base);
    const foreign = story('BR', { ...base, aboutCountry: 'IT' });
    const all = [home, foreign];
    assert.equal(isBlindspot(home, all), true);
    assert.equal(isBlindspot(foreign, all), false);
  });
});

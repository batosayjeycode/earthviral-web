/** Unit tests for the batch pipeline. Run: `npm test` (node:test, no extra deps). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectCountry, mentionedCountries } from './intelligence/detectCountry.ts';
import {
  clusterArticles,
  dedupeArticles,
  hasDrifted,
  keepsStoryEvent,
  textOffSources,
  type CountryArticle,
} from './intelligence/deduplicateAndCluster.ts';
import {
  computeViralScore,
  coverageScore,
  matchTrend,
  velocityArticles,
  velocityScore,
} from './intelligence/computeViralScore.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';
import { FALLBACK_MARKER } from '../../src/lib/summary.ts';
import { VAS } from '../../src/lib/scoring.ts';
import { heuristicSummary, keepsStoredAiText } from './intelligence/generateAiSummaries.ts';
import { parseFeed } from './fetchers/fetchRss.ts';
import { summaryQueue } from './intelligence/selectStories.ts';
import {
  isRawForeignTitle,
  keepStoryNames,
  namesAnchor,
  storyAnchors,
} from './intelligence/storyNames.ts';
import { aiCompaniesBlocked, isAiOptOut } from './robotsPolicy.ts';
import { RSS_SOURCES } from './fetchers/rssSources.ts';
import { decodeBody, detectCharset, fetchText, isMislabelledSingleByte, mapLimit } from './http.ts';
import { parseTrendsFeed } from './fetchers/fetchGoogleTrends.ts';
import { nextScheduledBatch, nextWibBoundary } from './builders/writeStaticJson.ts';
import { looksEnglish, looksForeign, slugify, tokenize, truncate } from './intelligence/text.ts';

const NOW = new Date('2026-11-06T03:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function article(
  over: Partial<CountryArticle> & { title: string; publisherDomain: string },
): CountryArticle {
  return {
    countryCode: 'ID',
    url: `https://${over.publisherDomain}/${encodeURIComponent(over.title)}`,
    snippet: '',
    publishedAt: hoursAgo(1),
    publisherName: over.publisherDomain,
    ...over,
  };
}

describe('detectCountry', () => {
  it("a place name used as a person's name moves nothing (Wellington Dias, Hotman Paris)", () => {
    // Replayed on 23,328 stored sources (Dec 2026): exactly these two cases changed.
    assert.equal(
      detectCountry('Wellington Dias deixará Ministério do Desenvolvimento', '', 'BR'),
      'BR',
    );
    assert.equal(detectCountry('Hotman Paris Dampingi Ibu Korban Perundungan', '', 'ID'), 'ID');
    assert.equal(detectCountry('Temuan Mengejutkan Hotman Paris atas Kasus Silva', '', 'ID'), 'ID');
    assert.equal(detectCountry('Sydney Sweeney Stuns At Premiere', '', 'ID'), 'ID');
    assert.equal(detectCountry('Denzel Washington wins award', '', 'NG'), 'NG');
  });
  it('the same names as places still count', () => {
    assert.equal(detectCountry('Floods hit Wellington', '', null), 'NZ');
    assert.equal(detectCountry('Fire In Sydney Kills Two', '', null), 'AU');
    assert.equal(detectCountry('Penembakan Maut Guncang Washington DC, 1 Tewas', '', 'ID'), 'US');
    assert.equal(detectCountry('PSG enjoy 2-0 derby win over Paris FC', '', 'SG'), 'FR');
    assert.equal(detectCountry('AC Milan Pesta Gol 5-1 ke Gawang Frosinone', '', 'ID'), 'IT');
    assert.equal(detectCountry('Sydney Opera House lit up', '', null), 'AU');
    // Name-like, but the snippet names the country another way.
    assert.equal(
      detectCountry('Sydney Restaurant Fire Kills Two', 'Police in Sydney, Australia said', null),
      'AU',
    );
  });
  it('keeps national outlets on their home country by default', () => {
    assert.equal(detectCountry('Harga beras naik di pasar tradisional', '', 'ID'), 'ID');
  });
  it('moves a national-outlet story to the single other country named', () => {
    assert.equal(detectCountry('Gempa magnitudo 6 guncang Jepang', '', 'ID'), 'JP');
  });
  it('stays home when the home country is also named', () => {
    assert.equal(detectCountry('Indonesia dan Jepang teken kerja sama energi', '', 'ID'), 'ID');
  });
  it('attributes global wires to the first named country, or drops them', () => {
    assert.equal(detectCountry('Floods in Brazil displace thousands', '', null), 'BR');
    assert.equal(detectCountry('Markets steady as investors wait', '', null), null);
  });
  it('does not treat lower-case "us"/"as" as country codes', () => {
    assert.deepEqual(mentionedCountries('Tell us as soon as possible'), []);
    assert.deepEqual(mentionedCountries('US Senate passes bill'), ['US']);
  });
  it('prefers "South Africa" over nothing and avoids partial-word matches', () => {
    assert.deepEqual(mentionedCountries('South Africa wins'), ['ZA']);
    assert.deepEqual(mentionedCountries('Indianapolis weather'), []);
  });
});

describe('clustering', () => {
  it('groups headlines about the same event and separates unrelated ones', () => {
    const clusters = clusterArticles(
      [
        article({
          title: 'Timnas Indonesia menang dramatis atas Arab Saudi di kualifikasi Piala Dunia',
          publisherDomain: 'antaranews.com',
          publishedAt: hoursAgo(3),
        }),
        article({
          title: 'Kualifikasi Piala Dunia: Timnas Indonesia tumbangkan Arab Saudi',
          publisherDomain: 'detik.com',
          publishedAt: hoursAgo(2),
        }),
        article({
          title: 'Timnas Indonesia kalahkan Arab Saudi, peluang Piala Dunia terbuka',
          publisherDomain: 'tempo.co',
          publishedAt: hoursAgo(1),
        }),
        article({
          title: 'Bank Indonesia pertahankan suku bunga acuan 5,75 persen',
          publisherDomain: 'cnbcindonesia.com',
        }),
      ],
      [],
    );
    const sizes = clusters.map((c) => c.articles.length).sort();
    assert.deepEqual(sizes, [1, 3]);
  });
  it('never clusters across countries', () => {
    const clusters = clusterArticles(
      [
        article({
          title: 'Heavy floods hit capital after record rainfall',
          publisherDomain: 'a.com',
          countryCode: 'ID',
        }),
        article({
          title: 'Heavy floods hit capital after record rainfall',
          publisherDomain: 'b.com',
          countryCode: 'MY',
        }),
      ],
      [],
    );
    assert.equal(clusters.length, 2);
  });
  it('dedupes identical URLs and same-publisher reposts', () => {
    const a = article({ title: 'Same headline here today', publisherDomain: 'x.com' });
    assert.equal(dedupeArticles([a, { ...a }, { ...a, url: 'https://x.com/other' }]).length, 1);
  });
});

/** Minimal published story for clustering: only the fields clustering reads. */
function story(
  countryCode: string,
  slug: string,
  headline: string,
  titles: string[],
): ViralClusterStaticRecord {
  return {
    countryCode,
    slug,
    headline,
    sources: titles.map((t, i) => ({
      publisherName: `p${i}`,
      publisherDomain: `p${i}.com`,
      articleTitle: t,
      articleUrl: `https://p${i}.com/${i}`,
      publishedAt: hoursAgo(48 - i),
    })),
  } as unknown as ViralClusterStaticRecord;
}

describe('story drift', () => {
  // Real batches hold 1,000+ headlines, so a country's name is a rare, heavily weighted word.
  // Without other countries' headlines in the corpus, "South Africa" would weigh almost
  // nothing and these tests could not reproduce the drift.
  const filler = [
    'Parliament passes budget bill after long debate',
    'Central bank holds interest rates steady',
    'Storm cuts power to coastal towns',
    'Football club appoints new head coach',
    'Tech firm unveils new smartphone lineup',
    'Teachers strike over pay dispute',
    'Wildfire forces evacuations in hills',
    'Court jails former minister for graft',
    'Airline cancels flights amid strike',
    'Election commission sets vote date',
    'Oil prices climb on supply fears',
    'Hospital workers demand better conditions',
  ].map((title, i) =>
    article({ countryCode: 'GB', title, publisherDomain: `f${i}.com`, publishedAt: hoursAgo(5) }),
  );
  const airport = (
    titles: string[],
    headline = 'Foreign Nationals Arrested At South African Airport',
  ) =>
    story('ZA', 'foreign-nationals-arrested-south-africa-airport', headline, [
      'Nine foreigners caught allegedly trying to leave South Africa to fight in Ukraine',
      ...titles,
    ]);

  it("doesn't attach unrelated news that only shares the country's name", () => {
    const clusters = clusterArticles(
      [
        article({
          countryCode: 'ZA',
          title: '17 dead as 2 mass shootings rock South Africa',
          publisherDomain: 'a.com',
        }),
        article({
          countryCode: 'ZA',
          title: 'South Africa releases speech after protest',
          publisherDomain: 'b.com',
        }),
        ...filler,
      ],
      // Two sources that both say "South Africa" pull the cluster centroid towards the name;
      // before the fix both unrelated articles above attached to this story.
      [airport(['South Africa detains foreigners suspected of heading to join Russian forces'])],
    );
    const existing = clusters.find((c) => c.existing)!;
    assert.equal(existing.articles.filter((a) => a.isNew).length, 0);
    assert.equal(clusters.filter((c) => c.countryCode === 'ZA').length, 3);
  });

  it('still attaches genuine follow-up coverage', () => {
    const clusters = clusterArticles(
      [
        article({
          countryCode: 'ZA',
          title: 'Nine foreigners caught at airport trying to fight in Ukraine appear in court',
          publisherDomain: 'a.com',
        }),
      ],
      [airport([])],
    );
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0]!.articles.length, 2);
  });

  it('does not let one stray word become an attach point (no snowballing)', () => {
    const clusters = clusterArticles(
      [
        article({
          title: 'Banjir rendam ribuan rumah di Bekasi',
          publisherDomain: 'a.com',
          publishedAt: hoursAgo(4),
        }),
        // Joins the flood story, and brings "warga" (residents) with it.
        article({
          title: 'Banjir Bekasi, ribuan warga mengungsi',
          publisherDomain: 'b.com',
          publishedAt: hoursAgo(3),
        }),
        // Shares only "ribuan" (thousands) and "warga" with the flood story; before the fix
        // "warga" counted as an attach point once one member used it, and the concert joined.
        article({
          title: 'Ribuan warga padati konser musik',
          publisherDomain: 'c.com',
          publishedAt: hoursAgo(1),
        }),
        ...filler,
      ],
      [],
    );
    const flood = clusters.filter((c) => c.countryCode === 'ID');
    assert.deepEqual(flood.map((c) => c.articles.length).sort(), [1, 2]);
  });

  it('repairs a story that drifted onto another event, around the source matching its URL', () => {
    const drifted = airport(
      [
        'South Africa releases speech after protest',
        'Pan-African solidarity call condemns Afrophobia in South Africa',
        '17 dead as 2 mass shootings rock South Africa within 24 hours',
        'South Africa: 17 killed in separate mass shooting incidents',
      ],
      'Mass Shooting Incidents Result In Seventeen Deaths In South Africa',
    );
    assert.ok(hasDrifted(drifted));
    const [cluster] = clusterArticles([], [drifted]);
    assert.equal(cluster!.pruned, 4);
    assert.match(cluster!.articles[0]!.title, /Nine foreigners/);
  });

  // Australian filler in which "two", "people" and "dead" are everyday words.
  const auFiller = [
    'Two people injured in Perth highway crash',
    'Two people charged over Brisbane break-in',
    'Two dead in Queensland house fire',
    'Two people rescued from flooded creek',
    'Two dead after light plane crash near Darwin',
    'Two people arrested after Adelaide brawl',
    'Police appeal after two people hurt in Hobart',
  ].map((title, i) =>
    article({ countryCode: 'AU', title, publisherDomain: `au${i}.com`, publishedAt: hoursAgo(6) }),
  );
  const boat = (extra: string[]) =>
    story(
      'AU',
      'charter-boat-capsizes-bellarine-peninsula',
      'Two Men Die Following Health Episodes At Epik Music Festival Sydney',
      [
        'Two people die after charter boat capsizes off Bellarine Peninsula',
        'Barwon Heads: two people die as boat with eight passengers capsizes',
        ...extra,
      ],
    );
  const festival = [
    'Breaking: Two people dead, three critical after Sydney music festival',
    'Two dead, three fighting for life after Sydney music festival',
    'Two dead and three critical after Epik music festival at Olympic Park',
    'Australia: Two dead, three critical after Sydney music festival',
  ];

  it('prunes drifted sources that share only generic words with the seed article', () => {
    // A real drift: the festival reports stayed on the boat story through "two" and "people".
    const [cluster] = clusterArticles(auFiller, [boat(festival)]).filter((c) => c.existing);
    assert.equal(cluster!.pruned, 4);
    assert.ok(cluster!.articles.every((a) => /boat/i.test(a.title)));
  });

  it("doesn't attach new reports that share only generic words", () => {
    const clusters = clusterArticles(
      [
        ...auFiller,
        article({
          countryCode: 'AU',
          title: 'Two people dead, three critical after Sydney music festival',
          publisherDomain: 'news.com',
        }),
      ],
      [boat([])],
    );
    assert.equal(clusters.find((c) => c.existing)!.articles.length, 2);
  });

  it("does not repair a story whose slug is in the sources' language", () => {
    const train = story(
      'ID',
      'tabrakan-ngeri-kereta-vs-kereta-di-mesir-4-orang',
      'Train Collision In Giza Egypt Results In Seven Deaths',
      [
        'Tabrakan Ngeri Kereta Vs Kereta di Mesir, 4 Orang Tewas',
        'Korban tewas kecelakaan kereta di Mesir bertambah jadi tujuh orang',
        'Dua Kereta Bertabrakan di Mesir, 7 Orang Tewas dan 125 Terluka',
      ],
    );
    assert.ok(hasDrifted(train));
    const [cluster] = clusterArticles([], [train]);
    assert.equal(cluster!.pruned, 0);
  });

  it('leaves an evolving but on-topic story alone', () => {
    const protests = story(
      'FR',
      'france-more-than-600-000-protest-as-anger-grows',
      'Over One Hundred Thousand March Across France In Fifth Weekend',
      [
        'France: More than 600,000 protest as anger grows over cost of living',
        'France faces fifth weekend of protests',
        'More than 100,000 protest across France for fifth consecutive weekend',
      ],
    );
    assert.ok(hasDrifted(protests)); // headline wording changed…
    const [cluster] = clusterArticles([], [protests]);
    assert.equal(cluster!.pruned, 0); // …but the sources are still the same story
  });

  it("doesn't attach a French headline that only shares function words (batch 2026-11-21 08:18)", () => {
    const gta = story(
      'FR',
      'gta-vi-record-breaking-sales',
      'GTA VI Reaches Record-Breaking Global Sales On Launch Day',
      [
        'GTA VI : les ventes du jeu à sa sortie ont atteint la somme record de 3,79 milliards de dollars',
      ],
    );
    const clusters = clusterArticles(
      [
        article({
          countryCode: 'FR',
          title:
            'Messagerie instantanée, microblogging : les alternatives libres ont encore du mal à s’imposer',
          publisherDomain: 'la-croix.com',
        }),
        // A real batch holds ~1,600 headlines; with only the 12 fillers the pair scores
        // 0.186, under the join threshold, and the test would pass without the fix.
        ...Array.from({ length: 200 }, (_, n) =>
          article({
            countryCode: 'GB',
            title: `Bulletin ${n} item${n}`,
            publisherDomain: `n${n}.com`,
          }),
        ),
      ],
      [gta],
    );
    assert.equal(clusters.find((c) => c.existing)!.articles.filter((a) => a.isNew).length, 0);
  });

  it("doesn't attach Portuguese headlines that only share a weekday", () => {
    const rain = story(
      'BR',
      'sao-paulo-alerta-tempestade',
      'Storm Alert Issued For The Sao Paulo Coast',
      ['São Paulo tem alerta de perigo para tempestade nesta terça-feira'],
    );
    const clusters = clusterArticles(
      [
        article({
          countryCode: 'BR',
          title: 'Mega-Sena sorteia prêmio de R$ 88 milhões nesta terça-feira',
          publisherDomain: 'g1.globo.com',
        }),
        ...filler,
      ],
      [rain],
    );
    assert.equal(clusters.find((c) => c.existing)!.articles.filter((a) => a.isNew).length, 0);
  });

  // Batch 2026-12-01 20:18: an age ("-year-old") or an amount ("Rs … crore") in both headlines
  // was enough to attach unrelated news to a story.
  const ageStory = story(
    'IN',
    'teen-develops-solar-powered-three-wheeler',
    'Gurugram Teen Develops Solar-Powered Electric Three-Wheeler Model',
    // Its stored sources as of that batch: earlier "-year-old" headlines had already joined.
    [
      '17-year-old builds Rs 1 lakh solar car that runs at 13 paise per km',
      'Two murder-for-gain cases cracked, four held for ‘killing’ 103-year-old, 80-year-old women',
      'Habitual offender arrested for murdering 65-year-old woman in Bengaluru',
      'Priscilla Chan says her 10-year-old daughter is vibe-coding',
      '444-million-year-old fossil preserves organs but loses head, legs and shell',
    ],
  );
  const amountStory = story(
    'IN',
    'ins-betwa-propulsion-upgrade-contract',
    'Defence Ministry Finalizes INS Betwa Propulsion Refit Contract',
    [
      'MoD signs Rs 1,200 crore contract for INS Betwa propulsion refit',
      'INS Betwa to get propulsion upgrade under Rs 1,200-crore deal',
    ],
  );
  for (const [name, published, unrelated] of [
    [
      'an age',
      ageStory,
      '2,800-year-old Serbian burial of 77 people points to massacre of women, children',
    ],
    [
      'an amount',
      amountStory,
      'Zakir Naik declared fugitive in Rs 193-crore money laundering case',
    ],
  ] as const) {
    it(`doesn't attach unrelated news that only shares ${name} (batch 2026-12-01 20:18)`, () => {
      const clusters = clusterArticles(
        [
          article({ countryCode: 'IN', title: unrelated, publisherDomain: 'news.example' }),
          ...Array.from({ length: 200 }, (_, n) =>
            article({
              countryCode: 'GB',
              title: `Bulletin ${n} item${n}`,
              publisherDomain: `n${n}.com`,
            }),
          ),
        ],
        [published],
      );
      assert.equal(clusters.find((c) => c.existing)!.articles.filter((a) => a.isNew).length, 0);
    });
  }

  it("doesn't match a search trend on the country's name alone", () => {
    const [cluster] = clusterArticles([], [airport([])]);
    assert.equal(
      matchTrend(cluster!, [
        { country: 'ZA', keyword: 'south africa', traffic: 50_000, newsTitles: [] },
      ]),
      null,
    );
  });
});

describe('story event guard (AI rewrites of a published story)', () => {
  const ai = 'An AI-written context paragraph.';
  const published = (slug: string, headline: string, countryCode = 'FR') => ({
    slug,
    headline,
    seoTitle: headline,
    countryCode,
    aiContextParagraph: ai,
  });
  const rewrite = (headline: string, aiContextParagraph = ai) => ({
    headline,
    seoTitle: headline,
    aiContextParagraph,
  });

  it('does not count shared generic words as the same event', () => {
    const boatStory = published(
      'charter-boat-capsizes-bellarine-peninsula',
      'Two People Die After Charter Boat Capsizes Off Bellarine Peninsula',
      'AU',
    );
    const jump = rewrite('Two Men Die Following Health Episodes At Epik Music Festival Sydney');
    // The old rule let it through on "two" and "die".
    assert.equal(keepsStoryEvent(boatStory, jump), true);
    const isGeneric = (stem: string) => ['two', 'die'].includes(stem);
    assert.equal(keepsStoryEvent(boatStory, jump, { isGeneric }), false);
    assert.ok(
      keepsStoryEvent(
        boatStory,
        rewrite('Two Dead After Charter Boat Capsizes Near Barwon Heads'),
        {
          isGeneric,
        },
      ),
    );
  });

  it('finds text left on another event after its sources were pruned back (Shanxi fire)', () => {
    const shanxi = { slug: 'residential-building-fire-in-shanxi-china', countryCode: 'CN' };
    const sources = [
      'Kebakaran Gedung di Shanxi China, 14 Orang Tewas',
      'Sedikitnya 14 orang tewas dalam kebakaran di China utara',
    ];
    const drifted = {
      ...shanxi,
      headline: 'Twenty-Six Deaths Confirmed Following Fujian Tunnel Fire',
    };
    assert.equal(textOffSources(drifted, sources), true);
    // Text about its own sources, or a story whose sources moved too (hasDrifted's case).
    const ok = { ...shanxi, headline: 'Shanxi Building Fire Kills Fourteen In Northern China' };
    assert.equal(textOffSources(ok, sources), false);
    assert.equal(textOffSources(drifted, ['Fujian tunnel fire kills 26']), false);
    // Generic words do not tie a headline to its sources.
    const generic = (t: string) => t === 'fire';
    const fire = { ...shanxi, headline: 'Fire Hits Fujian Tunnel' };
    assert.equal(textOffSources(fire, [...sources, 'Shanxi fire'], generic), true);
  });

  it('blocks a rewrite about another event (real drifts from git history)', () => {
    const gta = published(
      'gta-vi-record-breaking-sales',
      'GTA VI Reaches Record-Breaking Global Sales On Launch Day',
    );
    assert.equal(
      keepsStoryEvent(gta, rewrite('France National Basketball Team Qualifies For 2027 World Cup')),
      false,
    );
    const nanny = published(
      'former-nanny-ordered-to-pay-damages',
      'Former Nanny Ordered To Pay Damages To Jason Sudeikis And Olivia Wilde',
      'BR',
    );
    assert.equal(
      keepsStoryEvent(
        nanny,
        rewrite('Ukraine Proposes Black Sea Truce To Russia To Aid Food Exports'),
      ),
      false,
    );
    // "France" is the country's own name: context, not evidence of the same event.
    const rugby = published(
      'france-rugby',
      'France Rugby Team Triumphs Against South Africa In Nations Cup',
    );
    assert.equal(
      keepsStoryEvent(
        rugby,
        rewrite('LFI And Les Écologistes Announce A Coalition Deal For France 2027 Elections'),
      ),
      false,
    );
  });

  it('blocks a jump even when the SEO title kept the published names (keepStoryNames)', () => {
    const gta = published(
      'gta-vi-record-breaking-sales',
      'GTA VI Reaches Record-Breaking Global Sales On Launch Day',
    );
    const jump = {
      headline: 'France National Basketball Team Qualifies For 2027 World Cup',
      seoTitle: 'GTA VI Record Breaking Sales',
      aiContextParagraph: ai,
    };
    assert.equal(keepsStoryEvent(gta, jump), false);
  });

  it('allows updates to the same event', () => {
    const protests = published(
      'france-more-than-600-000-protest-as-anger-grows',
      'Over One Hundred Thousand March Across France In Fifth Weekend',
    );
    assert.ok(
      keepsStoryEvent(protests, rewrite('Protesters March Across France For A Sixth Weekend')),
    );
    // A slug in the source language still anchors via the current English headline.
    const debt = published(
      'governo-e-bc-anunciam-medidas-para-reduzir-endividamento-com',
      'Brazilian Government And Central Bank Announce Debt Relief Measures',
      'BR',
    );
    assert.ok(
      keepsStoryEvent(
        debt,
        rewrite('Central Bank Implements New Credit Rules To Limit Debt In Brazil'),
      ),
    );
  });

  it('allows rewrites from or to the untranslated fallback (no keyword overlap across languages)', () => {
    const quake = {
      ...published(
        'gempa-guncang-jepang',
        'Gempa M 5,7 Guncang Jepang, Warga Alami Luka-luka',
        'JP',
      ),
      aiContextParagraph: `x ${FALLBACK_MARKER} x`,
    };
    assert.ok(keepsStoryEvent(quake, rewrite('Magnitude 5.7 Earthquake Hits Kumamoto Prefecture')));
  });

  it('checks a repaired story against its slug, not the headline it drifted onto', () => {
    const drifted = published(
      'gta-vi-record-breaking-sales',
      'France Rugby Team Triumphs Against South Africa In Nations Cup',
    );
    assert.ok(
      keepsStoryEvent(drifted, rewrite('GTA VI Sales Pass Four Billion Dollars'), {
        repaired: true,
      }),
    );
    assert.equal(
      keepsStoryEvent(drifted, rewrite('France Rugby Team Beats South Africa'), { repaired: true }),
      false,
    );
  });
});

describe('search trends', async () => {
  const { searchQueryFor, usesSearchTerms } = await import('./intelligence/computeViralScore.ts');
  /** The biggest cluster built from these GB headlines (one story). */
  const story = (titles: string[]) =>
    clusterArticles(
      titles.map((title, i) =>
        article({ title, countryCode: 'GB', publisherDomain: `outlet${i}.co.uk` }),
      ),
      [],
    ).sort((a, b) => b.articles.length - a.articles.length)[0]!;
  const trend = (keyword: string, newsTitles: string[] = []) => ({
    country: 'GB',
    keyword,
    traffic: 100_000,
    newsTitles,
  });
  const brexit = story([
    'Boris Johnson says Britain would vote for Brexit again',
    'Johnson defends Brexit and attacks Labour on zero-hours contracts',
    'Brexit was right, Boris Johnson insists in new interview',
  ]);

  it('matches a search whose words are core to the story, and targets it in the title', () => {
    const t = trend('brexit');
    assert.equal(matchTrend(brexit, [t]), t);
    assert.equal(searchQueryFor(brexit, t), 'brexit');
  });

  it('ignores a generic word that appears in only one headline', () => {
    const s = story([
      'Boris Johnson says Britain would vote for Brexit again',
      'Boris Johnson says Brexit insurance against EU decline',
      'Brexit was right, Boris Johnson insists in new interview',
    ]);
    assert.equal(s.articles.length, 3);
    assert.equal(matchTrend(s, [trend('insurance')]), null);
  });

  it("doesn't match through Google's linked news titles when the search itself is unrelated", () => {
    // "uson nevers rugby" was linked to French politics headlines and gave them a search bonus.
    const t = trend('uson nevers rugby', [
      'Boris Johnson says Britain would vote for Brexit again',
    ]);
    assert.equal(matchTrend(brexit, [t]), null);
  });

  it('treats plurals as the same word but not shared prefixes', () => {
    const alerts = story([
      'Government tests new emergency alert system on mobile phones',
      'Emergency alert test to sound on phones across the country',
      'Phones to receive emergency alert in nationwide test',
    ]);
    assert.equal(searchQueryFor(alerts, trend('emergency alerts')), 'emergency alerts');
    const palmer = story([
      'Cole Palmer injury blow for Chelsea ahead of derby',
      'Chelsea sweat on Cole Palmer fitness',
      'Palmer ruled out of Chelsea derby with groin injury',
    ]);
    assert.equal(matchTrend(palmer, [trend('palmeiras')]), null);
  });

  it('checks whether a title uses the search terms', () => {
    assert.ok(usesSearchTerms('Iran Targets US Bases in Kuwait', 'kuwait', 'GB'));
    assert.ok(usesSearchTerms('Emergency Alert Test Sounds Nationwide', 'emergency alerts', 'GB'));
    assert.ok(!usesSearchTerms('Military Tensions Between Iran And US', 'kuwait', 'GB'));
  });
});

describe('duplicate stories', async () => {
  const { mergeDuplicateStories, isDuplicate } = await import('./intelligence/mergeDuplicates.ts');
  const rec = (over: Partial<ViralClusterStaticRecord> & { slug: string; headline: string }) =>
    ({
      id: over.slug,
      countryCode: 'PH',
      seoTitle: over.headline.slice(0, 60),
      canonicalPath: `/news/ph/${over.slug}/`,
      firstDetectedAt: '2026-11-17T04:00:00Z',
      lastUpdatedBatchAt: '2026-11-17T08:18:00Z',
      viralScore: 50,
      signalBreakdown: { verifiedPublisherCount: 1 },
      sources: [
        {
          publisherName: over.slug,
          publisherDomain: `${over.slug}.com`,
          articleTitle: over.headline,
          articleUrl: `https://${over.slug}.com/a`,
          publishedAt: '2026-11-17T04:00:00Z',
        },
      ],
      ...over,
    }) as unknown as ViralClusterStaticRecord;

  it('merges a new story into the published one covering the same event', () => {
    const published = rec({
      slug: 'prime-minister-modi-manila-gurudwara-visit',
      headline: 'Prime Minister Narendra Modi Visits Historic Manila Gurudwara',
    });
    const fresh = rec({
      slug: 'prime-minister-modi-philippines-gurudwara-visit',
      headline: 'Prime Minister Narendra Modi Visits Historic Gurudwara In Manila',
      firstDetectedAt: '2026-11-17T08:06:00Z',
    });
    const { records, merges } = mergeDuplicateStories([published, fresh], (r) => r === fresh);
    assert.deepEqual(records, [published]);
    assert.equal(merges[0]!.retired, false); // never published: no redirect needed
    assert.equal(published.sources.length, 2);
    assert.equal(published.signalBreakdown.verifiedPublisherCount, 2);
  });

  it('retires the published duplicate whose URL fits the event worse, with a redirect', () => {
    const early = rec({
      slug: 'protests-at-vice-presidential-palace',
      headline: 'Vice President Gibran Rakabuming Raka Formally Resigns From Office',
      countryCode: 'ID',
      firstDetectedAt: '2026-11-15T00:00:00Z',
    });
    const named = rec({
      slug: 'gibran-rakabuming-raka-resigns-vice-presidency',
      headline: 'Vice President Gibran Rakabuming Raka Resigns From Office',
      countryCode: 'ID',
      firstDetectedAt: '2026-11-16T00:00:00Z',
    });
    const { records, merges } = mergeDuplicateStories([early, named], () => false);
    assert.deepEqual(records, [named]);
    assert.equal(merges[0]!.from, early);
    assert.equal(merges[0]!.retired, true);
  });

  it('keeps different events, other countries and old stories apart', () => {
    const semi = rec({
      slug: 'a',
      headline: 'Mirra Andreeva Secures WTA Finals Semifinal Spot In Riyadh',
    });
    const title = rec({
      slug: 'b',
      headline: 'Mirra Andreeva Secures WTA Finals Title In Her Debut',
    });
    assert.ok(!isDuplicate(semi, title));
    const same = rec({ slug: 'c', headline: semi.headline });
    assert.ok(isDuplicate(semi, same));
    assert.ok(!isDuplicate(semi, { ...same, countryCode: 'SA' }));
    assert.ok(!isDuplicate(semi, { ...same, firstDetectedAt: '2026-11-25T00:00:00Z' }));
  });

  it('merges reworded headlines when the two stories share a source article', () => {
    const shared = {
      publisherName: 'Detik',
      publisherDomain: 'detik.com',
      articleTitle: 'KPK Sita Aset Dirut KAI',
      articleUrl: 'https://detik.com/kpk-sita-aset-dirut-kai',
      publishedAt: '2026-11-17T03:00:00Z',
    };
    const a = rec({
      slug: 'kpk-confirms-asset-seizure',
      headline: 'KPK Confirms Asset Seizure From PT KAI President Director Bobby Rasyidin',
      countryCode: 'ID',
    });
    const b = rec({
      slug: 'kpk-clarifies-asset-seizure-timing',
      headline: 'KPK Clarifies Timing Of Asset Seizure From KAI President Director',
      countryCode: 'ID',
      // Two days later: past the event-words rule's 12 hours, so only a shared source merges.
      firstDetectedAt: '2026-11-19T04:00:00Z',
    });
    assert.ok(!isDuplicate(a, b)); // overlap 0.5: below 0.7 on headlines alone…
    a.sources.push(shared);
    b.sources.push(shared);
    assert.ok(isDuplicate(a, b)); // …but the same article confirms it
  });

  describe('event words: reworded reports of one event within 12 hours (T1.3)', () => {
    const tags = (...names: string[]) =>
      names.map((name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, '-') }));
    it('merges the same event told in different words', () => {
      // 2026-12-16, three Israeli stories on one strike; the early toll was "two".
      const four = rec({
        slug: 'israel-artillery-strikes-un-peacekeepers',
        headline: 'Israel Artillery Strike Kills Four UN Peacekeepers In Syria',
        countryCode: 'IL',
        firstDetectedAt: '2026-12-16T19:38:00Z',
        entityTags: tags('Israel Defense Forces', 'United Nations', 'Syria'),
      });
      const two = rec({
        slug: 'israeli-artillery-strikes-un-facility',
        headline: 'Israeli Artillery Strike Kills Two UN Peacekeepers In Southern Syria',
        countryCode: 'IL',
        firstDetectedAt: '2026-12-16T14:53:16Z',
        entityTags: tags('United Nations', 'Gadi Eisenkot', 'Syria', 'Israel'),
      });
      assert.ok(isDuplicate(four, two));
      assert.ok(!isDuplicate(four, { ...two, firstDetectedAt: '2026-12-15T22:00:00Z' }), '> 12 h');
    });
    it("doesn't count a shared name as evidence of the same event", () => {
      const approval = rec({
        slug: 'lee-approval-rating',
        headline: 'President Lee Jae Myung Approval Rating Drops To 36.3 Percent',
        countryCode: 'KR',
        firstDetectedAt: '2026-11-22T23:49:33Z',
        entityTags: tags('Lee Jae Myung', 'Realmeter', 'South Korea'),
      });
      const cabinet = rec({
        slug: 'lee-jae-myung-nominates-new-cabinet-ministers',
        headline: 'President Lee Jae Myung Nominates New Cabinet Ministers In South Korea',
        countryCode: 'KR',
        firstDetectedAt: '2026-11-23T07:19:26Z',
        entityTags: tags('Lee Jae Myung', 'Democratic Party of Korea', 'Han Jun-ho'),
      });
      assert.ok(!isDuplicate(approval, cabinet));
      const oyo = rec({
        slug: 'nigerian-army-operation-old-oyo-park',
        headline: 'Nigerian Army Conducts Security Operation In Old Oyo National Park',
        countryCode: 'NG',
        firstDetectedAt: '2026-11-09T09:01:11Z',
        entityTags: tags('Nigerian Army', 'Old Oyo National Park', 'Security Operation'),
      });
      const plateau = rec({
        slug: 'nigerian-army-plateau-operation',
        headline: 'Nigerian Army Conducts Security Operations In Plateau State',
        countryCode: 'NG',
        firstDetectedAt: '2026-11-09T13:31:51Z',
        entityTags: tags('Nigerian Army', 'Plateau State', 'Operation Enduring Peace'),
      });
      assert.ok(!isDuplicate(oyo, plateau));
      // Real records carry tags: the WTA semifinal and title stay apart under this rule too.
      const semi = rec({
        slug: 'andreeva-semifinal',
        headline: 'Mirra Andreeva Secures WTA Finals Semifinal Spot In Riyadh',
        entityTags: tags('Mirra Andreeva', 'WTA Finals', 'Riyadh'),
      });
      const final = rec({
        slug: 'andreeva-title',
        headline: 'Mirra Andreeva Secures WTA Finals Title In Her Debut',
        entityTags: tags('Mirra Andreeva', 'WTA Finals'),
      });
      assert.ok(!isDuplicate(semi, final));
    });
    it('needs both stories to have entity tags', () => {
      const a = rec({ slug: 'x', headline: 'Fire At Russian Nuclear Research Centre Kills Five' });
      const b = rec({
        slug: 'y',
        headline: 'Five Killed In Fire At Russian Nuclear Research Site',
      });
      assert.ok(!isDuplicate(a, { ...b, entityTags: [] }));
    });
  });

  it('keeps different events apart even with a shared source when overlap is under 0.4', () => {
    const shared = {
      publisherName: 'Kompas',
      publisherDomain: 'kompas.com',
      articleTitle: 'Prabowo hadiri dua HUT partai',
      articleUrl: 'https://kompas.com/prabowo-hut-partai',
      publishedAt: '2026-11-17T03:00:00Z',
    };
    const golkar = rec({
      slug: 'prabowo-golkar-anniversary',
      headline: 'Prabowo Subianto Attends The 62nd Anniversary Of Partai Golkar',
      countryCode: 'ID',
    });
    const nasdem = rec({
      slug: 'prabowo-nasdem-anniversary',
      headline: 'President Prabowo Subianto Attends NasDem Party Anniversary Event',
      countryCode: 'ID',
    });
    golkar.sources.push(shared);
    nasdem.sources.push(shared);
    assert.ok(!isDuplicate(golkar, nasdem));
  });

  it('merges a reviewed group with a custom predicate, keeping the pipeline survivor rule', () => {
    const early = rec({ slug: 'x-early', headline: 'Sonia Gandhi Reflects On Life In New Memoir' });
    const late = rec({
      slug: 'x-late',
      headline: 'Sonia Gandhi Details Family In Memoir Belonging',
      firstDetectedAt: '2026-11-18T04:00:00Z',
    });
    const group = new Set([early, late]);
    const { records, merges } = mergeDuplicateStories(
      [late, early],
      () => false,
      {},
      (x, y) => group.has(x) && group.has(y),
    );
    assert.deepEqual(records, [early]);
    assert.equal(merges[0]!.from, late);
    assert.equal(merges[0]!.retired, true);
  });
});

describe('viral score', () => {
  it('rises with publisher breadth and recency', () => {
    assert.ok(coverageScore(8) > coverageScore(3));
    assert.ok(
      velocityScore([hoursAgo(1), hoursAgo(1)], NOW) >
        velocityScore([hoursAgo(30), hoursAgo(30)], NOW),
    );
  });
  it('counts at most VAS.maxArticlesPerOutlet articles per outlet, the most recent', () => {
    const mk = (d: string, h: number) => ({ publisherDomain: d, publishedAt: hoursAgo(h) });
    const kept = velocityArticles([
      mk('a.com', 5),
      mk('a.com', 1),
      mk('a.com', 9),
      mk('a.com', 3),
      mk('b.com', 2),
    ]);
    assert.equal(kept.length, VAS.maxArticlesPerOutlet + 1);
    assert.deepEqual(
      kept
        .filter((a) => a.publisherDomain === 'a.com')
        .map((a) => a.publishedAt)
        .sort(),
      [hoursAgo(3), hoursAgo(1), hoursAgo(5)].slice(0, VAS.maxArticlesPerOutlet).sort(),
      'the oldest of a.com is dropped',
    );
  });
  it('articles past the per-outlet cap add nothing to the score', () => {
    // The VIVA case (2026-12-18): one outlet with 14 articles on its own awards, plus 2 others.
    const title = 'VIVA Awards honours national figures at gala night in Jakarta';
    const score = (domains: string[]) =>
      computeViralScore(
        clusterArticles(
          domains.map((d, i) => article({ title, publisherDomain: d, url: `https://${d}/${i}` })),
          [],
        )[0]!,
        [],
        NOW,
      );
    const capped = Array(VAS.maxArticlesPerOutlet).fill('viva.co.id');
    const prolific = score([...Array(14).fill('viva.co.id'), 'b.com', 'c.com']);
    const atCap = score([...capped, 'b.com', 'c.com']);
    assert.equal(prolific.velocity, atCap.velocity);
    assert.equal(prolific.viralScore, atCap.viralScore);
    // A new outlet still counts in full.
    assert.ok(score([...capped, 'b.com', 'c.com', 'd.com']).viralScore > atCap.viralScore);
  });
  it('stays within 0–100 and rewards a matching Google Trends search', () => {
    const [cluster] = clusterArticles(
      ['a.com', 'b.com', 'c.com', 'd.com', 'e.com'].map((d) =>
        article({
          title: 'Timnas Indonesia lolos ke putaran final Piala Asia',
          publisherDomain: d,
          url: `https://${d}/x`,
        }),
      ),
      [],
    );
    const without = computeViralScore(cluster!, [], NOW);
    const withTrend = computeViralScore(
      cluster!,
      [{ country: 'ID', keyword: 'timnas indonesia', traffic: 200_000, newsTitles: [] }],
      NOW,
    );
    assert.ok(withTrend.viralScore > without.viralScore);
    assert.ok(withTrend.viralScore <= 100 && without.viralScore >= 0);
    assert.equal(withTrend.publishers, 5);
  });
});

describe('feeds', () => {
  it('parses RSS items, strips HTML and tracking params, clamps future dates', () => {
    const xml = `<rss><channel>
      <item><title><![CDATA[Banjir rendam <b>ribuan</b> rumah di Jakarta]]></title>
        <link>https://x.com/a?utm_source=rss&amp;id=1</link><description>&lt;p&gt;Snippet&lt;/p&gt;</description>
        <pubDate>Fri, 06 Nov 2099 01:00:00 GMT</pubDate></item>
    </channel></rss>`;
    const [a] = parseFeed(
      xml,
      {
        id: 't',
        publisherName: 'T',
        publisherDomain: 'x.com',
        url: '',
        homeCountry: 'ID',
        language: 'id',
      },
      NOW,
    );
    assert.equal(a?.title, 'Banjir rendam ribuan rumah di Jakarta');
    assert.equal(a?.url, 'https://x.com/a?id=1');
    assert.equal(a?.snippet, 'Snippet');
    assert.ok(Date.parse(a!.publishedAt) <= NOW.getTime());
  });
  it('parses Atom entries', () => {
    const xml = `<feed><entry><title>Atom headline about Japan politics</title><link rel="alternate" href="https://y.com/1"/>
      <updated>2026-11-06T01:00:00Z</updated></entry></feed>`;
    const [a] = parseFeed(
      xml,
      {
        id: 't',
        publisherName: 'Y',
        publisherDomain: 'y.com',
        url: '',
        homeCountry: null,
        language: 'en',
      },
      NOW,
    );
    assert.equal(a?.url, 'https://y.com/1');
  });
  it('parses Google Trends traffic and news items', () => {
    const xml = `<rss xmlns:ht="x"><channel><item><title>timnas</title><ht:approx_traffic>200,000+</ht:approx_traffic>
      <ht:news_item><ht:news_item_title>Timnas menang</ht:news_item_title></ht:news_item></item></channel></rss>`;
    const [t] = parseTrendsFeed(xml, 'ID');
    assert.deepEqual(t, {
      country: 'ID',
      keyword: 'timnas',
      traffic: 200000,
      newsTitles: ['Timnas menang'],
    });
  });
});

describe('fallback summary retries', () => {
  const item = (id: string, viralScore: number) => ({ id, score: { viralScore } });
  const required = [item('new-low', 40), item('new-high', 90), item('updated', 60)];
  const fallback = [item('fb-a', 95), item('fb-b', 20), item('fb-c', 70)];
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

  it('retries the top fallback stories after all required work, whatever their score', () => {
    const { queue, retried } = summaryQueue(required, fallback, { all: false, auto: 2 });
    assert.deepEqual(ids(queue), ['new-high', 'updated', 'new-low', 'fb-a', 'fb-c']);
    assert.deepEqual(ids(retried), ['fb-a', 'fb-c']);
  });

  it('stories that would publish fallback text (new, repaired) come before updated ones', () => {
    const work = [
      { ...item('updated-high', 95), isNew: false },
      { ...item('new-low', 30), isNew: true },
      { ...item('updated-low', 20), isNew: false },
      { ...item('repaired', 50), isNew: true },
    ];
    assert.deepEqual(ids(summaryQueue(work, fallback, { all: false, auto: 1 }).queue), [
      'repaired',
      'new-low',
      'updated-high',
      'updated-low',
      'fb-a',
    ]);
  });

  it('can be switched off, and never retries more than exist', () => {
    assert.deepEqual(ids(summaryQueue(required, fallback, { all: false, auto: 0 }).queue), [
      'new-high',
      'updated',
      'new-low',
    ]);
    assert.equal(summaryQueue(required, fallback, { all: false, auto: 50 }).retried.length, 3);
  });

  it('--resummarize-fallback ranks every fallback story together with required work', () => {
    const { queue, retried } = summaryQueue(required, fallback, { all: true, auto: 2 });
    assert.deepEqual(ids(queue), ['fb-a', 'new-high', 'fb-c', 'updated', 'new-low', 'fb-b']);
    assert.equal(retried.length, 3);
  });
});

describe('feed encodings', () => {
  // "Relação" / "Escândalo" in ISO-8859-1 (one byte per accented letter).
  const latin1Feed = Uint8Array.from(
    Buffer.from(
      '<?xml version="1.0" encoding="ISO-8859-1" ?><rss><channel><item><title>Relação e escândalo</title></item></channel></rss>',
      'latin1',
    ),
  );

  it('detects the charset from Content-Type, then the XML declaration, else UTF-8', () => {
    assert.equal(detectCharset('text/xml; charset=windows-1252', latin1Feed), 'windows-1252');
    assert.equal(detectCharset('application/rss+xml; charset="UTF-8"', latin1Feed), 'utf-8');
    assert.equal(detectCharset('text/xml', latin1Feed), 'iso-8859-1');
    assert.equal(detectCharset(null, new TextEncoder().encode('<rss></rss>')), 'utf-8');
    assert.equal(
      detectCharset(null, new TextEncoder().encode("<?xml version='1.0' encoding='utf-8'?><rss/>")),
      'utf-8',
    );
  });

  it('decodes Latin-1 without replacement characters, and survives unknown labels', () => {
    const text = decodeBody(latin1Feed, 'iso-8859-1');
    assert.match(text, /Relação e escândalo/);
    assert.doesNotMatch(text, /\uFFFD/);
    assert.equal(decodeBody(new TextEncoder().encode('Açaí'), 'x-unknown-charset'), 'Açaí');
  });

  it('reads Latin-1 bytes mislabelled as UTF-8 as Windows-1252, but keeps real UTF-8', () => {
    const noDeclaration = Uint8Array.from(
      Buffer.from('<rss><title>Relação e escândalo</title></rss>', 'latin1'),
    );
    assert.equal(isMislabelledSingleByte(noDeclaration), true);
    assert.equal(
      decodeBody(noDeclaration, 'utf-8'),
      '<rss><title>Relação e escândalo</title></rss>',
    );
    // Real UTF-8 (even with one stray byte) is left as UTF-8.
    const utf8 = new TextEncoder().encode('Açaí — São Paulo');
    assert.equal(isMislabelledSingleByte(utf8), false);
    assert.equal(decodeBody(utf8, 'UTF-8'), 'Açaí — São Paulo');
    const mixed = Uint8Array.from([...utf8, 0xe9]);
    assert.equal(isMislabelledSingleByte(mixed), false);
    assert.match(decodeBody(mixed, 'utf-8'), /^Açaí — São Paulo/);
    // Plain ASCII is unaffected.
    assert.equal(isMislabelledSingleByte(new TextEncoder().encode('<rss/>')), false);
  });

  it('fetchText decodes a Latin-1 feed served as plain text/xml (Folha)', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(latin1Feed, { headers: { 'content-type': 'text/xml' } });
    try {
      const xml = await fetchText('https://feeds.example/rss.xml');
      assert.match(xml, /Relação e escândalo/);
      const utf8 = new TextEncoder().encode('<rss><title>Açaí — São Paulo</title></rss>');
      globalThis.fetch = async () =>
        new Response(utf8, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
      assert.match(await fetchText('https://feeds.example/utf8.xml'), /Açaí — São Paulo/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('fallback summary', () => {
  it('produces valid fields without inventing content', () => {
    const out = heuristicSummary({
      countryCode: 'ID',
      countryName: 'Indonesia',
      articles: [
        {
          publisherName: 'Antara',
          publisherDomain: 'antaranews.com',
          title: 'Bank Indonesia Pertahankan Suku Bunga',
          snippet: '',
          publishedAt: hoursAgo(2),
        },
        {
          publisherName: 'CNBC Indonesia',
          publisherDomain: 'cnbcindonesia.com',
          title: 'Bank Indonesia Tahan Suku Bunga Acuan',
          snippet: '',
          publishedAt: hoursAgo(1),
        },
      ],
      metrics: { viralScore: 55, publishers: 2, velocity: 60, search: 0, trendKeyword: null },
    });
    assert.equal(out.categorySlug, 'economy-business');
    assert.equal(out.aiSummaryBullets.length, 2);
    assert.ok(out.aiSummaryBullets[0]!.startsWith('Antara reports:'));
    assert.ok(out.seoTitle.length <= 60 && out.metaDescription.length <= 158);
    assert.deepEqual(out.entityTags, ['Bank Indonesia', 'Suku Bunga']); // recurring phrases, longest/most frequent first
  });

  it('leads the meta description with the story, so equal metrics never collide', () => {
    const metrics = {
      viralScore: 95,
      publishers: 4,
      velocity: 80,
      search: 60,
      trendKeyword: 'delhi high court',
    };
    const describe = (title: string) =>
      heuristicSummary({
        countryCode: 'IN',
        countryName: 'India',
        articles: [
          {
            publisherName: 'NDTV',
            publisherDomain: 'ndtv.com',
            title,
            snippet: '',
            publishedAt: hoursAgo(1),
          },
        ],
        metrics,
      }).metaDescription;
    const a = describe('Kerala High Court quashes suspension of Sanskrit varsity students');
    const b = describe('Tensions rise over Karthigai Deepam lighting in Tamil Nadu');
    assert.notEqual(a, b);
    assert.ok(
      a.startsWith('Kerala High Court quashes suspension of Sanskrit varsity students. Several '),
    );
  });
});

describe('utilities', () => {
  it('computes the next WIB 3-hour boundary', () => {
    // 2026-11-06 10:20 WIB = 03:20Z → next boundary 12:00 WIB = 05:00Z
    assert.equal(
      nextWibBoundary(new Date('2026-11-06T03:20:00Z')).toISOString(),
      '2026-11-06T05:00:00.000Z',
    );
    // exactly on a boundary → the following one
    assert.equal(
      nextWibBoundary(new Date('2026-11-05T17:00:00Z')).toISOString(),
      '2026-11-05T20:00:00.000Z',
    );
  });
  it('slugifies to ASCII and truncates on word boundaries', () => {
    assert.equal(slugify('São Paulo Floods: What We Know'), 'sao-paulo-floods-what-we-know');
    assert.equal(truncate('one two three four five six', 15), 'one two three…');
    assert.deepEqual(tokenize('東京 の ニュース').length > 0, true);
  });
});

describe('AI providers (fetch stubbed)', async () => {
  const { createSummarizer } = await import('./intelligence/generateAiSummaries.ts');
  const input = {
    countryCode: 'ID',
    countryName: 'Indonesia',
    articles: [
      {
        publisherName: 'Antara',
        publisherDomain: 'antaranews.com',
        title: 'Bank Indonesia holds benchmark rate at 5.75 percent',
        snippet: '',
        publishedAt: hoursAgo(1),
      },
    ],
    metrics: { viralScore: 70, publishers: 3, velocity: 80, search: 0, trendKeyword: null },
  };
  const good = {
    headline: 'Bank Indonesia Holds Benchmark Rate Steady Amid Rupiah Pressure',
    seoTitle: 'Bank Indonesia Holds Benchmark Rate Steady',
    metaDescription:
      'Bank Indonesia kept its benchmark interest rate unchanged, according to three outlets, as markets watched the rupiah and inflation outlook closely.',
    slug: 'bank-indonesia-holds-benchmark-rate',
    aiSummaryBullets: [
      'Bank Indonesia kept its policy rate unchanged.',
      'Outlets linked the decision to currency stability.',
      'Analysts discussed the outlook for lending.',
    ],
    aiContextParagraph:
      'Bank Indonesia announced its monthly policy decision, keeping the benchmark rate unchanged according to the outlets in this cluster. '.repeat(
        3,
      ),
    whyItIsViral:
      'Three outlets covered the decision within hours, giving it a fast coverage pace.',
    categorySlug: 'economy-business',
    entityTags: ['Bank Indonesia', 'Rupiah'],
  };
  const realFetch = globalThis.fetch;
  const stub = (body: unknown, capture: Array<{ url: string; init: RequestInit }>) =>
    (async (url: string, init: RequestInit) => {
      capture.push({ url, init });
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

  it('parses a Gemini responseSchema reply and sends the key in a header, not the URL', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = stub(
      { candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] } }] },
      calls,
    );
    try {
      const r = await createSummarizer('gemini').summarize(input);
      assert.equal(r.usedAi, true);
      assert.equal(r.output.categorySlug, 'economy-business');
      assert.ok(!calls[0]!.url.includes('test-key'));
      assert.equal(
        (calls[0]!.init.headers as Record<string, string>)['x-goog-api-key'],
        'test-key',
      );
      // Default model is gemini-3.1-flash-lite, called without a custom temperature.
      assert.match(calls[0]!.url, /\/models\/gemini-3\.1-flash-lite:generateContent$/);
      const body = JSON.parse(String(calls[0]!.init.body));
      assert.equal(body.generationConfig.temperature, undefined);
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });

  describe('failover from Gemini to OpenAI', async () => {
    const { geminiBreakerOpen, resetQuotaStops, resolveFailover, setGeminiLimits } =
      await import('./intelligence/generateAiSummaries.ts');
    const dailyQuota = {
      error: {
        code: 429,
        message: 'You exceeded your current quota.',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
          },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0.001s' },
        ],
      },
    };
    // Gemini answers with `gemini`, OpenAI with `openai`; counts requests per provider.
    const route = (
      gemini: { status: number; body: unknown },
      openai: { status: number; body: unknown },
      count: { gemini: number; openai: number },
    ) =>
      (async (url: string) => {
        const which = url.includes('googleapis.com') ? 'gemini' : 'openai';
        count[which]++;
        const r = which === 'gemini' ? gemini : openai;
        return new Response(JSON.stringify(r.body), {
          status: r.status,
          headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof fetch;
    const openAiGood = {
      status: 200,
      body: { choices: [{ message: { content: JSON.stringify(good) } }] },
    };
    const withKeys = async (fn: () => Promise<void>) => {
      process.env.GEMINI_API_KEY = 'g-key';
      process.env.OPENAI_API_KEY = 'o-key';
      try {
        await fn();
      } finally {
        resetQuotaStops();
        globalThis.fetch = realFetch;
        delete process.env.GEMINI_API_KEY;
        delete process.env.OPENAI_API_KEY;
      }
    };

    describe('summaries that come back in another language', async () => {
      const { isFallbackSummary, setLanguageRetryBudget } =
        await import('./intelligence/generateAiSummaries.ts');
      const indonesian = {
        ...good,
        headline: 'Bank Indonesia Tahan Suku Bunga Acuan di Tengah Tekanan Rupiah',
        aiSummaryBullets: [
          'Bank Indonesia menahan suku bunga acuan pada level yang sama.',
          'Media mengaitkan keputusan itu dengan stabilitas nilai tukar.',
          'Analis membahas prospek penyaluran kredit ke depan.',
        ],
        aiContextParagraph:
          'Bank Indonesia mengumumkan keputusan kebijakan bulanan dan menahan suku bunga acuan, menurut media yang ada dalam klaster ini. '.repeat(
            3,
          ),
      };
      const gemini = (body: unknown) => ({
        status: 200,
        body: { candidates: [{ content: { parts: [{ text: JSON.stringify(body) }] } }] },
      });
      const openAi = (body: unknown) => ({
        status: 200,
        body: { choices: [{ message: { content: JSON.stringify(body) } }] },
      });

      it('asks once more for English and uses that draft', () =>
        withKeys(async () => {
          setLanguageRetryBudget(5);
          let n = 0;
          globalThis.fetch = (async () => {
            n++;
            return Response.json(gemini(n === 1 ? indonesian : good).body);
          }) as unknown as typeof fetch;
          const r = await createSummarizer('gemini').summarize(input);
          assert.equal(r.usedAi, true);
          assert.equal(r.language, 'fixed');
          assert.equal(r.output.headline, good.headline);
          assert.equal(n, 2);
        }));

      it('fails over to OpenAI when Gemini answers in Indonesian twice', () =>
        withKeys(async () => {
          setLanguageRetryBudget(5);
          const count = { gemini: 0, openai: 0 };
          globalThis.fetch = route(gemini(indonesian), openAi(good), count);
          const r = await createSummarizer('gemini', 'openai').summarize(input);
          assert.equal(r.usedAi, true);
          assert.equal(r.language, 'fixed');
          assert.equal(r.failover?.from.category, 'language');
          assert.equal(r.output.headline, good.headline);
          assert.deepEqual(count, { gemini: 2, openai: 1 });
        }));

      it('uses the non-AI fallback when no provider writes English', () =>
        withKeys(async () => {
          setLanguageRetryBudget(5);
          const count = { gemini: 0, openai: 0 };
          globalThis.fetch = route(gemini(indonesian), openAi(indonesian), count);
          const r = await createSummarizer('gemini', 'openai').summarize(input);
          assert.equal(r.usedAi, false);
          assert.equal(r.language, 'rejected');
          assert.equal(r.error?.category, 'language');
          assert.ok(isFallbackSummary(r.output));
        }));

      it('rejects without a retry once the retry budget is spent', () =>
        withKeys(async () => {
          setLanguageRetryBudget(0);
          const count = { gemini: 0, openai: 0 };
          globalThis.fetch = route(gemini(indonesian), openAi(good), count);
          const r = await createSummarizer('gemini').summarize(input);
          assert.equal(r.usedAi, false);
          assert.equal(r.language, 'rejected');
          assert.deepEqual(count, { gemini: 1, openai: 0 });
          setLanguageRetryBudget(15);
        }));
    });

    it('fails over only for an automatically chosen Gemini with an OpenAI key', () =>
      withKeys(async () => {
        assert.equal(resolveFailover(undefined, 'gemini'), 'openai');
        assert.equal(resolveFailover('gemini', 'gemini'), null); // explicit provider: that one only
        assert.equal(resolveFailover(undefined, 'openai'), null);
        delete process.env.OPENAI_API_KEY;
        assert.equal(resolveFailover(undefined, 'gemini'), null);
      }));

    it('writes the summary with OpenAI once Gemini hits its daily quota, then skips Gemini', () =>
      withKeys(async () => {
        const count = { gemini: 0, openai: 0 };
        globalThis.fetch = route({ status: 429, body: dailyQuota }, openAiGood, count);
        const summarizer = createSummarizer('gemini', 'openai');
        assert.deepEqual(summarizer.failover, { provider: 'openai', model: 'gpt-6-luna' });

        const first = await summarizer.summarize(input);
        assert.equal(first.usedAi, true);
        assert.equal(first.error, undefined);
        assert.equal(first.output.headline, good.headline);
        assert.equal(first.failover?.ok, true);
        assert.equal(first.failover?.from.category, 'rate-limit');
        assert.deepEqual(count, { gemini: 3, openai: 1 }); // Gemini: 3 attempts

        const second = await summarizer.summarize(input);
        assert.equal(second.usedAi, true);
        assert.deepEqual(count, { gemini: 3, openai: 2 }); // no Gemini request after the daily stop
      }));

    it('skips Gemini for the rest of the run after 3 server errors in a row', () =>
      withKeys(async () => {
        const count = { gemini: 0, openai: 0 };
        let geminiUp = false;
        globalThis.fetch = (async (url: string) => {
          if (!url.includes('googleapis.com')) {
            count.openai++;
            return Response.json(openAiGood.body);
          }
          count.gemini++;
          if (geminiUp) {
            return Response.json({
              candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] } }],
            });
          }
          return new Response(JSON.stringify({ error: { code: 503, message: 'high demand' } }), {
            status: 503,
            headers: { 'content-type': 'application/json', 'retry-after': '0' },
          });
        }) as unknown as typeof fetch;
        const summarizer = createSummarizer('gemini', 'openai');

        for (let i = 0; i < 3; i++) {
          const r = await summarizer.summarize(input);
          assert.equal(r.usedAi, true);
          assert.equal(r.failover?.from.category, 'server-error');
        }
        assert.deepEqual(count, { gemini: 9, openai: 3 }); // 3 attempts per story
        assert.equal(geminiBreakerOpen(), true);

        geminiUp = true; // the breaker is open: Gemini is not asked again this run
        const r = await summarizer.summarize(input);
        assert.equal(r.usedAi, true);
        assert.match(r.failover?.from.detail ?? '', /3 calls in a row/);
        assert.deepEqual(count, { gemini: 9, openai: 4 });

        resetQuotaStops(); // a new run tries Gemini again
        assert.equal(geminiBreakerOpen(), false);
        const next = await summarizer.summarize(input);
        assert.equal(next.failover, undefined);
        assert.deepEqual(count, { gemini: 10, openai: 4 });
      }));

    // Gemini that answers, but slowly, or hangs: counted like an outage.
    const slowGemini = (count: { gemini: number; openai: number }, delayMs: number) =>
      (async (url: string, init?: RequestInit) => {
        if (!url.includes('googleapis.com')) {
          count.openai++;
          return Response.json(openAiGood.body);
        }
        count.gemini++;
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delayMs);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(init.signal!.reason);
          });
        });
        return Response.json({
          candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] } }],
        });
      }) as unknown as typeof fetch;

    it('opens the breaker after 3 slow Gemini answers in a row', () =>
      withKeys(async () => {
        setGeminiLimits({ timeoutMs: 2_000, slowMs: 30 });
        try {
          const count = { gemini: 0, openai: 0 };
          globalThis.fetch = slowGemini(count, 60);
          const summarizer = createSummarizer('gemini', 'openai');
          for (let i = 0; i < 3; i++) {
            const r = await summarizer.summarize(input);
            assert.equal(r.usedAi, true);
            assert.equal(r.failover, undefined); // slow, but Gemini wrote it
          }
          assert.equal(geminiBreakerOpen(), true);
          const r = await summarizer.summarize(input);
          assert.match(r.failover?.from.detail ?? '', /failed or was slow 3 calls in a row/);
          assert.deepEqual(count, { gemini: 3, openai: 1 });
        } finally {
          setGeminiLimits();
        }
      }));

    it('a fast answer resets the count; a hung call times out once, without retries', () =>
      withKeys(async () => {
        setGeminiLimits({ timeoutMs: 80, slowMs: 30 });
        try {
          const count = { gemini: 0, openai: 0 };
          const summarizer = createSummarizer('gemini', 'openai');
          globalThis.fetch = slowGemini(count, 60);
          await summarizer.summarize(input);
          await summarizer.summarize(input); // 2 slow in a row
          globalThis.fetch = slowGemini(count, 0);
          await summarizer.summarize(input); // fast: count back to 0
          assert.equal(geminiBreakerOpen(), false);

          globalThis.fetch = slowGemini(count, 5_000); // hangs past the 80 ms timeout
          const before = count.gemini;
          const r = await summarizer.summarize(input);
          assert.equal(r.failover?.from.category, 'timeout');
          assert.equal(r.usedAi, true); // written by OpenAI
          assert.equal(count.gemini - before, 1); // not retried
        } finally {
          setGeminiLimits();
        }
      }));

    it('fails over on a bad Gemini reply too, and falls back to non-AI text if OpenAI fails', () =>
      withKeys(async () => {
        const count = { gemini: 0, openai: 0 };
        const badGemini = {
          status: 200,
          body: { candidates: [{ content: { parts: [{ text: '{}' }] } }] },
        };
        globalThis.fetch = route(
          badGemini,
          { status: 400, body: { error: { message: 'Bad' } } },
          count,
        );
        const r = await createSummarizer('gemini', 'openai').summarize(input);
        assert.equal(r.usedAi, false);
        assert.equal(r.failover?.from.category, 'schema');
        assert.equal(r.failover?.ok, false);
        assert.equal(r.error?.category, 'http-error'); // the failover provider's failure
        assert.ok(r.output.aiContextParagraph.includes('without an AI model'));
        assert.deepEqual(count, { gemini: 1, openai: 1 });
      }));

    it('never calls OpenAI when Gemini succeeds or no failover is set', () =>
      withKeys(async () => {
        const count = { gemini: 0, openai: 0 };
        const geminiGood = {
          status: 200,
          body: { candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] } }] },
        };
        globalThis.fetch = route(geminiGood, openAiGood, count);
        const ok = await createSummarizer('gemini', 'openai').summarize(input);
        assert.equal(ok.usedAi, true);
        assert.equal(ok.failover, undefined);

        globalThis.fetch = route({ status: 429, body: dailyQuota }, openAiGood, count);
        const alone = await createSummarizer('gemini').summarize(input);
        assert.equal(alone.usedAi, false);
        assert.equal(alone.failover, undefined);
        assert.equal(count.openai, 0);
      }));
  });

  it('parses an OpenAI json_schema reply', async () => {
    process.env.OPENAI_API_KEY = 'test-key';
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = stub({ choices: [{ message: { content: JSON.stringify(good) } }] }, calls);
    try {
      const r = await createSummarizer('openai').summarize(input);
      assert.equal(r.usedAi, true);
      const body = JSON.parse(String(calls[0]!.init.body));
      assert.equal(body.response_format.type, 'json_schema');
      assert.equal(body.response_format.json_schema.strict, true);
      // Default model is gpt-6-luna: reasoning models reject a custom temperature.
      assert.equal(body.model, 'gpt-6-luna');
      assert.equal(body.temperature, undefined);
      assert.equal(body.reasoning_effort, 'low');
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.OPENAI_API_KEY;
    }
  });

  it('leaves temperature at the default for Gemini 3+ models', async () => {
    const { geminiRequestBody, usesDefaultTemperature } =
      await import('./intelligence/generateAiSummaries.ts');
    for (const m of ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-10-pro']) {
      assert.ok(usesDefaultTemperature(m), m);
      assert.equal('temperature' in geminiRequestBody(input, m).generationConfig, false, m);
    }
    for (const m of ['gemini-2.5-flash', 'gemini-2.0-flash-lite']) {
      assert.ok(!usesDefaultTemperature(m), m);
      assert.equal(geminiRequestBody(input, m).generationConfig.temperature, 0.2, m);
    }
  });

  it('sends temperature only to non-reasoning OpenAI models', async () => {
    const { openAiRequestBody, isReasoningModel } =
      await import('./intelligence/generateAiSummaries.ts');
    for (const m of [
      'gpt-5-mini',
      'gpt-5',
      'gpt-5.1-mini',
      'gpt-6-luna',
      'gpt-6.1-terra',
      'gpt-10',
      'o4-mini',
    ])
      assert.ok(isReasoningModel(m), m);
    for (const m of ['gpt-4o-mini', 'gpt-4.1-mini']) assert.ok(!isReasoningModel(m), m);
    assert.equal(openAiRequestBody(input, 'gpt-4o-mini').temperature, 0.2);
    assert.equal('reasoning_effort' in openAiRequestBody(input, 'gpt-4o-mini'), false);
  });

  it('asks for English when the previous headline or URL words are in another language', async () => {
    const { openAiRequestBody } = await import('./intelligence/generateAiSummaries.ts');
    const prompt = (extra: { previousHeadline?: string; storySlug?: string }) =>
      JSON.stringify(openAiRequestBody({ ...input, ...extra }, 'gpt-5-mini'));
    const note =
      /may be in another language: write the new headline and every other field in English/;
    assert.match(
      prompt({
        previousHeadline: 'Polri dan Imigrasi Perkuat Pengawasan Buronan Internasional',
        storySlug: 'polri-dan-imigrasi-perkuat-pengawasan-buronan',
      }),
      note,
    );
    assert.match(
      prompt({ previousHeadline: 'Kasatgas PRR Tito Karnavian Dorong Pemulihan Aceh Tenggara' }),
      note,
    );
    assert.doesNotMatch(
      prompt({
        previousHeadline: 'Floods Hit Jakarta as Rivers Burst Their Banks',
        storySlug: 'floods-hit-jakarta-rivers',
      }),
      note,
    );
  });

  it('falls back to the non-AI summary when the model returns invalid output', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    globalThis.fetch = stub(
      {
        candidates: [
          { content: { parts: [{ text: JSON.stringify({ ...good, categorySlug: 'weather' }) }] } },
        ],
      },
      [],
    );
    try {
      const r = await createSummarizer('gemini').summarize(input);
      assert.equal(r.usedAi, false);
      assert.equal(r.error?.category, 'schema');
      assert.match(r.error?.detail ?? '', /categorySlug/);
      assert.ok(r.output.aiSummaryBullets[0]!.startsWith('Antara reports:'));
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });
});

describe('per-country story cap', async () => {
  const { selectTopPerCountry } = await import('./intelligence/selectStories.ts');
  const { mergeRetired, redirectsFile } = await import('./builders/writeStaticJson.ts');
  const item = (countryCode: string, viralScore: number, isExisting: boolean, id: string) => ({
    countryCode,
    viralScore,
    isExisting,
    id,
  });

  it('keeps the top N per country, ranking existing and new stories together', () => {
    const items = [
      item('ID', 90, true, 'id-old-hot'),
      item('ID', 40, true, 'id-old-cold'),
      item('ID', 70, false, 'id-new-hot'),
      item('ID', 30, false, 'id-new-cold'),
      item('US', 50, false, 'us-new'),
    ];
    const { kept, dropped } = selectTopPerCountry(items, 2);
    assert.deepEqual(kept.map((x) => x.id).sort(), ['id-new-hot', 'id-old-hot', 'us-new']);
    assert.deepEqual(dropped.map((x) => x.id).sort(), ['id-new-cold', 'id-old-cold']);
  });

  it('prefers existing stories on a tie (no URL churn) and treats 0 as no cap', () => {
    const items = [item('ID', 60, false, 'new'), item('ID', 60, true, 'old')];
    assert.deepEqual(
      selectTopPerCountry(items, 1).kept.map((x) => x.id),
      ['old'],
    );
    assert.equal(selectTopPerCountry(items, 0).kept.length, 2);
  });

  it('merges redirects: newest wins, live paths and expired entries are dropped', () => {
    const at = new Date('2026-11-07T00:00:00Z');
    const merged = mergeRetired(
      [
        {
          path: '/news/id/a/',
          redirectTo: '/country/indonesia/',
          retiredAt: '2026-11-01T00:00:00Z',
        },
        {
          path: '/news/id/old/',
          redirectTo: '/country/indonesia/',
          retiredAt: '2026-01-01T00:00:00Z',
        },
        {
          path: '/news/id/back/',
          redirectTo: '/country/indonesia/',
          retiredAt: '2026-11-02T00:00:00Z',
        },
      ],
      [
        {
          path: '/news/us/b/',
          redirectTo: '/country/united-states/',
          retiredAt: '2026-11-06T00:00:00Z',
        },
      ],
      new Set(['/news/id/back/']),
      at,
    );
    assert.deepEqual(
      merged.map((r) => r.path),
      ['/news/us/b/', '/news/id/a/'],
    );
    assert.match(redirectsFile(merged), /^\/news\/us\/b\/ \/country\/united-states\/ 301$/m);
  });
});

describe('trend-only stories', async () => {
  const { oneTrendOnlyPerKeyword } = await import('./intelligence/selectStories.ts');
  const item = (
    id: string,
    country: string,
    publishers: number,
    keyword: string | null,
    viralScore: number,
  ) => ({
    id,
    cluster: { countryCode: country },
    score: { viralScore, publishers, matchedTrend: keyword ? { keyword } : null },
  });

  it('one single-outlet story per trend keyword and country: the highest-scoring', () => {
    // 2026-12-30: the trend "houthis" published one attack as three single-source stories.
    const items = [
      item('cna', 'SA', 1, 'houthis', 39),
      item('detik', 'SA', 1, 'houthis', 37),
      item('aljazeera', 'SA', 1, 'Houthis ', 40),
    ];
    const { kept, dropped } = oneTrendOnlyPerKeyword(items, 2);
    assert.deepEqual(
      kept.map((x) => x.id),
      ['aljazeera'],
    );
    assert.deepEqual(dropped.map((x) => x.id).sort(), ['cna', 'detik']);
  });

  it('stories with enough outlets, other keywords and other countries are kept', () => {
    const items = [
      item('multi', 'SA', 3, 'houthis', 60),
      item('lone', 'SA', 1, 'houthis', 30),
      item('other-trend', 'SA', 1, 'ramadan', 35),
      item('other-country', 'YE', 1, 'houthis', 35),
      item('no-trend', 'SA', 2, null, 50),
    ];
    const { kept, dropped } = oneTrendOnlyPerKeyword(items, 2);
    assert.deepEqual(
      kept.map((x) => x.id),
      items.map((x) => x.id),
    );
    assert.equal(dropped.length, 0);
  });
});

describe('story retention', async () => {
  const { retireOldest } = await import('./intelligence/selectStories.ts');
  const { mergeRetired } = await import('./builders/writeStaticJson.ts');
  const story = (id: string, lastUpdatedAt: string) => ({ id, lastUpdatedAt });

  it('retires the stories with the oldest coverage when over budget, keeping input order', () => {
    const items = [
      story('new', '2026-11-16T00:00:00Z'),
      story('oldest', '2026-11-01T00:00:00Z'),
      story('mid', '2026-11-10T00:00:00Z'),
    ];
    const { kept, dropped } = retireOldest(items, 2);
    assert.deepEqual(
      kept.map((x) => x.id),
      ['new', 'mid'],
    );
    assert.deepEqual(
      dropped.map((x) => x.id),
      ['oldest'],
    );
  });

  it('keeps everything within budget or with no limit, and drops all with a zero budget', () => {
    const items = [story('a', '2026-11-01T00:00:00Z'), story('b', '2026-11-02T00:00:00Z')];
    assert.equal(retireOldest(items, 5).kept.length, 2);
    assert.equal(retireOldest(items, Infinity).kept.length, 2);
    assert.equal(retireOldest(items, 0).dropped.length, 2);
  });

  it('re-points a redirect to a story at the country hub once that story is gone', () => {
    const at = new Date('2026-11-16T00:00:00Z');
    const dup = {
      path: '/news/id/event-2/',
      redirectTo: '/news/id/event/',
      retiredAt: '2026-11-15T00:00:00Z',
    };
    const live = mergeRetired([dup], [], new Set(['/news/id/event/']), at);
    assert.equal(live[0]!.redirectTo, '/news/id/event/');
    const gone = mergeRetired([dup], [], new Set(), at);
    assert.equal(gone[0]!.redirectTo, '/country/indonesia/');
  });
});

describe('score claims in "why it is viral"', async () => {
  const { hasScoreClaim, describeAttention } =
    await import('./intelligence/generateAiSummaries.ts');

  it('flags quoted score figures', () => {
    assert.ok(hasScoreClaim('It reached a viral activity score of 71/100.'));
    assert.ok(hasScoreClaim('High interest, reflected by an 84/100 search signal score.'));
    assert.ok(hasScoreClaim('The story has reached a viral activity score of 52 today.'));
  });

  it('accepts metric descriptions without figures', () => {
    assert.ok(!hasScoreClaim('Four independent outlets are covering this story within hours.'));
    const sentence = describeAttention({
      countryName: 'Indonesia',
      metrics: { publishers: 3, velocity: 80, search: 70, viralScore: 75, trendKeyword: 'banjir' },
    });
    assert.ok(!hasScoreClaim(sentence), sentence);
  });
});

describe('AI failure classification', async () => {
  const { createSummarizer, classifyAiError } =
    await import('./intelligence/generateAiSummaries.ts');
  const { HttpError, suggestedRetryMs } = await import('./http.ts');
  const input = {
    countryCode: 'ID',
    countryName: 'Indonesia',
    articles: [
      {
        publisherName: 'Antara',
        publisherDomain: 'antaranews.com',
        title: 'A headline long enough to keep',
        snippet: '',
        publishedAt: hoursAgo(1),
      },
    ],
    metrics: { viralScore: 50, publishers: 1, velocity: 50, search: 0, trendKeyword: null },
  };
  const realFetch = globalThis.fetch;
  const reply = (status: number, body: unknown) =>
    (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

  it('labels HTTP errors with the provider message and never leaks the key', () => {
    const f = classifyAiError(
      new HttpError(
        429,
        'https://x/models/m:generateContent',
        JSON.stringify({ error: { message: 'Quota exceeded' } }),
      ),
    );
    assert.deepEqual(f, { category: 'rate-limit', detail: 'HTTP 429: Quota exceeded' });
    assert.equal(classifyAiError(new HttpError(503, 'u', '')).category, 'server-error');
    assert.equal(classifyAiError(new HttpError(404, 'u', '{}')).category, 'http-error');
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    assert.equal(classifyAiError(timeout).category, 'timeout');
  });

  it('names the exceeded Gemini quota and stops calling after a per-day one', async () => {
    const { resetQuotaStops } = await import('./intelligence/generateAiSummaries.ts');
    const quotaReply = (quotaId: string) => ({
      error: {
        code: 429,
        message: 'You exceeded your current quota, please check your plan and billing details.',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0.001s' },
        ],
      },
    });
    process.env.GEMINI_API_KEY = 'test-key';
    let calls = 0;
    const counted = (body: unknown) =>
      (async () => {
        calls++;
        return new Response(JSON.stringify(body), { status: 429 });
      }) as unknown as typeof fetch;
    try {
      // Per-minute: reported with its quota name, later calls still go out.
      globalThis.fetch = counted(
        quotaReply('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'),
      );
      const minute = await createSummarizer('gemini').summarize(input);
      assert.equal(minute.error?.category, 'rate-limit');
      assert.match(minute.error?.detail ?? '', /^HTTP 429 \[GenerateRequestsPerMinute/);
      await createSummarizer('gemini').summarize(input);
      assert.equal(calls, 6); // 3 attempts each

      // Per-day: the next story is skipped without a request.
      calls = 0;
      globalThis.fetch = counted(quotaReply('GenerateRequestsPerDayPerProjectPerModel-FreeTier'));
      await createSummarizer('gemini').summarize(input);
      assert.equal(calls, 3);
      const skipped = await createSummarizer('gemini').summarize(input);
      assert.equal(calls, 3);
      assert.equal(skipped.error?.category, 'rate-limit');
      assert.match(skipped.error?.detail ?? '', /skipped: daily quota GenerateRequestsPerDay/);
    } finally {
      resetQuotaStops();
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });

  it("one Gemini model's daily quota or outage does not stop another model", async () => {
    const { resetQuotaStops, requestModelJson, geminiBreakerOpen, geminiCheckModel } =
      await import('./intelligence/generateAiSummaries.ts');
    const { sourceCheckPrompt } = await import('./intelligence/verifySources.ts');
    const prompt = sourceCheckPrompt([{ story: 'S', title: 'T', publisherDomain: 'x.com' }]);
    const daily = {
      error: {
        code: 429,
        message: 'You exceeded your current quota',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
          },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0.001s' },
        ],
      },
    };
    const ok = { candidates: [{ content: { parts: [{ text: '{"answers":[]}' }] } }] };
    const seen: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const model = decodeURIComponent(/models\/([^:]+):/.exec(url)![1]!);
      seen.push(model);
      if (model === 'check-model') return new Response(JSON.stringify(daily), { status: 429 });
      if (model === 'down-model') return new Response('{}', { status: 503 });
      return new Response(JSON.stringify(ok), { status: 200 });
    }) as unknown as typeof fetch;
    const creds = (model: string) => ({ apiKey: 'k', model });
    try {
      // The check model runs out of its daily quota: later check calls are skipped...
      await assert.rejects(requestModelJson('gemini', prompt, creds('check-model')));
      const before = seen.length;
      await assert.rejects(
        requestModelJson('gemini', prompt, creds('check-model')),
        /daily quota GenerateRequestsPerDay.*\(check-model\)/,
      );
      assert.equal(seen.length, before);
      // ...but the summary model still gets its request.
      assert.deepEqual(await requestModelJson('gemini', prompt, creds('summary-model')), {
        answers: [],
      });
      assert.equal(seen.at(-1), 'summary-model');

      // An outage on one model opens only that model's breaker.
      for (let i = 0; i < 3; i++)
        await assert.rejects(requestModelJson('gemini', prompt, creds('down-model')));
      assert.equal(geminiBreakerOpen('down-model'), true);
      assert.equal(geminiBreakerOpen('summary-model'), false);
      await requestModelJson('gemini', prompt, creds('summary-model'));
      assert.equal(seen.at(-1), 'summary-model');
    } finally {
      resetQuotaStops();
      globalThis.fetch = realFetch;
    }
    // Default check model differs from the default summary model; the variable overrides it.
    assert.notEqual(geminiCheckModel(), 'gemini-3.1-flash-lite');
    process.env.GEMINI_CHECK_MODEL = ' other ';
    assert.equal(geminiCheckModel(), 'other');
    delete process.env.GEMINI_CHECK_MODEL;
  });

  it('stops calling OpenAI for the run once the account has no credits', async () => {
    const { resetQuotaStops, isOpenAiOutOfCredits } =
      await import('./intelligence/generateAiSummaries.ts');
    const noCredits = {
      error: {
        message:
          'You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.',
        type: 'insufficient_quota',
        code: 'insufficient_quota',
      },
    };
    assert.equal(isOpenAiOutOfCredits(JSON.stringify(noCredits)), true);
    assert.equal(
      isOpenAiOutOfCredits(
        JSON.stringify({
          error: { message: 'Rate limit reached for gpt-5-mini', code: 'rate_limit_exceeded' },
        }),
      ),
      false,
    );
    process.env.OPENAI_API_KEY = 'test-key';
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify(noCredits), { status: 429 });
    }) as unknown as typeof fetch;
    try {
      const first = await createSummarizer('openai').summarize(input);
      assert.equal(calls, 1); // no retries: waiting doesn't add credits
      assert.equal(first.usedAi, false);
      assert.equal(first.error?.category, 'rate-limit');
      assert.match(first.error?.detail ?? '', /no credits remaining/);
      const second = await createSummarizer('openai').summarize(input);
      assert.equal(calls, 1); // skipped without a request
      assert.match(second.error?.detail ?? '', /skipped: OpenAI account has no credits/);
    } finally {
      resetQuotaStops();
      globalThis.fetch = realFetch;
      delete process.env.OPENAI_API_KEY;
    }
  });

  it('cancels AI calls and retry waits once the AI time budget runs out', async () => {
    const { setAiDeadline, aiTimeUp } = await import('./intelligence/generateAiSummaries.ts');
    process.env.GEMINI_API_KEY = 'test-key';
    let calls = 0;
    // Deadline timers are unref'd; a real request's socket keeps the process alive, a mock doesn't.
    const keepAlive = setTimeout(() => {}, 10_000);
    try {
      // A call in flight: Gemini hangs (overloaded), and the budget ends 50 ms in.
      globalThis.fetch = ((_url: string, init: RequestInit) => {
        calls++;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
      }) as unknown as typeof fetch;
      setAiDeadline(Date.now() + 50);
      const t0 = Date.now();
      const cut = await createSummarizer('gemini').summarize(input);
      assert.ok(Date.now() - t0 < 2_000, 'returns at the deadline, not after the 60 s timeout');
      assert.equal(calls, 1);
      assert.equal(cut.usedAi, false);
      assert.equal(cut.error?.category, 'time-budget');

      // A retry wait (server-suggested 30 s after a 503) is cut short too.
      calls = 0;
      globalThis.fetch = (async () => {
        calls++;
        return new Response('{"error":{"message":"high demand"}}', {
          status: 503,
          headers: { 'retry-after': '30' },
        });
      }) as unknown as typeof fetch;
      setAiDeadline(Date.now() + 50);
      const t1 = Date.now();
      const waited = await createSummarizer('gemini').summarize(input);
      assert.ok(Date.now() - t1 < 2_000, 'does not sit out the retry wait');
      assert.equal(calls, 1);
      assert.equal(waited.error?.category, 'time-budget');

      // Past the deadline: no request at all.
      assert.equal(aiTimeUp(), true);
      calls = 0;
      const skipped = await createSummarizer('gemini').summarize(input);
      assert.equal(calls, 0);
      assert.match(skipped.error?.detail ?? '', /AI time budget for this run is used up/);
    } finally {
      clearTimeout(keepAlive);
      setAiDeadline(null);
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });

  it('counts the AI time budget as used up once a call is cut off, even if the clock lags', async () => {
    const { setAiDeadline, aiTimeUp } = await import('./intelligence/generateAiSummaries.ts');
    process.env.GEMINI_API_KEY = 'test-key';
    const realNow = Date.now;
    const keepAlive = setTimeout(() => {}, 10_000);
    try {
      globalThis.fetch = ((_url: string, init: RequestInit) => {
        // The cancel timer is already set. From here Date.now() lags, so when the timer fires
        // the clock still says the deadline is ahead, as when it fires a millisecond early (CI).
        Date.now = () => realNow() - 60_000;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
      }) as unknown as typeof fetch;
      setAiDeadline(realNow() + 30);
      const cut = await createSummarizer('gemini').summarize(input);
      assert.equal(cut.error?.category, 'time-budget');
      assert.equal(aiTimeUp(), true);
      // A new budget starts fresh.
      Date.now = realNow;
      setAiDeadline(realNow() + 60_000);
      assert.equal(aiTimeUp(), false);
    } finally {
      Date.now = realNow;
      clearTimeout(keepAlive);
      setAiDeadline(null);
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });

  it('reports an empty Gemini reply with its finish reason', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    globalThis.fetch = reply(200, {
      candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }],
    });
    try {
      const r = await createSummarizer('gemini').summarize(input);
      assert.equal(r.usedAi, false);
      assert.equal(r.error?.category, 'empty');
      assert.match(r.error?.detail ?? '', /SAFETY/);
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });

  it('reports invalid JSON and OpenAI refusals', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    globalThis.fetch = reply(200, {
      candidates: [{ content: { parts: [{ text: '{not json' }] } }],
    });
    try {
      assert.equal(
        (await createSummarizer('gemini').summarize(input)).error?.category,
        'invalid-json',
      );
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
    process.env.OPENAI_API_KEY = 'test-key';
    globalThis.fetch = reply(200, {
      choices: [{ message: { content: null, refusal: 'I cannot help' } }],
    });
    try {
      const r = await createSummarizer('openai').summarize(input);
      assert.deepEqual(r.error, { category: 'refusal', detail: 'I cannot help' });
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.OPENAI_API_KEY;
    }
  });

  it("honours Retry-After and Google's retryDelay, capped at 60 s", () => {
    assert.equal(suggestedRetryMs('7', ''), 7000);
    assert.equal(suggestedRetryMs(null, '{"error":{"details":[{"retryDelay":"37s"}]}}'), 37000);
    assert.equal(suggestedRetryMs(null, '{"retryDelay": "600s"}'), 60000);
    assert.equal(suggestedRetryMs(null, '{}'), null);
  });
});

describe('fallback detection', async () => {
  const { heuristicSummary, isFallbackSummary } =
    await import('./intelligence/generateAiSummaries.ts');
  it('recognises stored non-AI summaries, and only those', () => {
    const fallback = heuristicSummary({
      countryCode: 'ID',
      countryName: 'Indonesia',
      articles: [
        {
          publisherName: 'Antara',
          publisherDomain: 'antaranews.com',
          title: 'A headline long enough to keep',
          snippet: '',
          publishedAt: hoursAgo(1),
        },
      ],
      metrics: { viralScore: 50, publishers: 1, velocity: 50, search: 0, trendKeyword: null },
    });
    assert.ok(isFallbackSummary(fallback));
    assert.ok(
      !isFallbackSummary({ aiContextParagraph: 'Bank Indonesia kept its rate unchanged.' }),
    );
  });
});

describe('headline language', () => {
  it('recognises English, including names in other languages', () => {
    for (const t of [
      'Real Madrid striker Endrick ruled out with thigh injury',
      'Military Police Operation In Rio De Janeiro Disrupts Key Roadways',
    ]) {
      assert.ok(looksEnglish(t), t);
      assert.ok(!looksForeign(t), t);
    }
  });

  it('recognises Portuguese, Indonesian, Malay, French and non-Latin headlines as foreign', () => {
    for (const t of [
      'Endrick sofre lesão na coxa direita e desfalca o Real Madrid',
      'Menhan Sjafrie: Tak Ada Rencana Pergantian Panglima TNI',
      'Polis siasat penemuan bungkusan naskhah di tepi jalan di Ulu Tiram',
      'Guerre au Moyen-Orient : palestinien tué en Cisjordanie',
      '中国神舟飞船发射成功',
    ]) {
      assert.ok(looksForeign(t), t);
      assert.ok(!looksEnglish(t), t);
    }
  });

  it('leaves headlines without function words undecided', () => {
    for (const t of [
      'Matildas keeper reveals career-threatening health scare',
      'Bek Bali United Ketar-ketir Hadapi Trio Maut Persib',
    ]) {
      assert.ok(!looksEnglish(t) && !looksForeign(t), t);
    }
  });
});

describe('fallback headline language', () => {
  const summarise = (titles: Array<[string, string]>) =>
    heuristicSummary({
      countryCode: 'ES',
      countryName: 'Spain',
      articles: titles.map(([publisherName, title]) => ({
        publisherName,
        publisherDomain: `${publisherName.toLowerCase().replace(/\W+/g, '')}.example`,
        title,
        snippet: '',
        publishedAt: hoursAgo(1),
      })),
      metrics: {
        viralScore: 50,
        publishers: titles.length,
        velocity: 0,
        search: 0,
        trendKeyword: null,
      },
    });

  it('uses an English source headline when the central one is foreign', () => {
    const out = summarise([
      ['Globo', 'Endrick sofre lesão na coxa e desfalca o Real Madrid'],
      ['UOL', 'Endrick tem lesão na coxa e desfalca o Real Madrid contra o Barcelona'],
      ['ESPN', 'Real Madrid striker Endrick ruled out with thigh injury'],
    ]);
    assert.equal(out.headline, 'Real Madrid striker Endrick ruled out with thigh injury');
    assert.ok(out.aiSummaryBullets[0]!.startsWith('ESPN reports: Real Madrid striker'));
    assert.ok(out.metaDescription.startsWith('Real Madrid striker Endrick'));
  });

  it('keeps the central headline when it is not foreign, or nothing is English', () => {
    const english = summarise([
      ['ABC', 'Matildas keeper reveals career-threatening health scare'],
      ['SBS', 'Matildas keeper health scare revealed'],
      ['Guardian', 'Coach says the squad is behind the Matildas keeper'],
    ]);
    assert.equal(english.headline, 'Matildas keeper reveals career-threatening health scare');
    const portuguese = summarise([
      ['Globo', 'Endrick sofre lesão na coxa e desfalca o Real Madrid'],
      ['UOL', 'Endrick tem lesão na coxa e desfalca o Real Madrid'],
    ]);
    assert.match(portuguese.headline, /^Endrick (sofre|tem) lesão/);
  });
});

describe('failed AI call on a stored story', () => {
  const fallback = heuristicSummary({
    countryCode: 'IN',
    countryName: 'India',
    articles: [
      {
        publisherName: 'NDTV',
        publisherDomain: 'ndtv.com',
        title: 'Tensions rise over Karthigai Deepam lighting in Tamil Nadu',
        snippet: '',
        publishedAt: hoursAgo(1),
      },
    ],
    metrics: { viralScore: 95, publishers: 4, velocity: 80, search: 0, trendKeyword: null },
  });
  const aiText = {
    headline: 'Protests Over Karthigai Deepam Lamp Lighting in Tamil Nadu',
    aiSummaryBullets: ['Protests broke out over the lamp lighting at the hill.'],
    aiContextParagraph:
      'Protests broke out over the lamp lighting. Police said that the crowd was dispersed by the evening and that talks with the temple trust were planned.',
  };

  it('keeps stored AI text instead of the non-AI fallback', () => {
    assert.ok(keepsStoredAiText({ isNew: false, existing: aiText }, fallback));
  });

  it('still replaces it with a new AI summary', () => {
    const fresh = { aiContextParagraph: 'Police detained activists at the hill.' };
    assert.ok(!keepsStoredAiText({ isNew: false, existing: aiText }, fresh));
  });

  it('uses the fallback for new and repaired stories and for stored fallback text', () => {
    assert.ok(!keepsStoredAiText({ isNew: true }, fallback));
    assert.ok(!keepsStoredAiText({ isNew: true, existing: aiText }, fallback)); // repaired
    assert.ok(!keepsStoredAiText({ isNew: false, existing: fallback }, fallback));
  });

  it('uses the fallback rather than keep stored AI text in another language', () => {
    const indonesian = {
      headline: 'Polisi Bubarkan Massa Usai Ricuh Penyalaan Lampu di Bukit',
      aiSummaryBullets: ['Polisi membubarkan massa yang berkumpul di bukit tersebut.'],
      aiContextParagraph:
        'Polisi membubarkan massa usai terjadi kericuhan terkait penyalaan lampu di bukit. Aparat menyatakan bahwa situasi sudah kembali kondusif pada malam hari dan dialog dengan pengelola kuil akan dilakukan.',
    };
    assert.ok(!keepsStoredAiText({ isNew: false, existing: indonesian }, fallback));
  });
});

describe('model environment variables', async () => {
  const { createSummarizer } = await import('./intelligence/generateAiSummaries.ts');
  it('treats an empty GEMINI_MODEL / OPENAI_MODEL (unset GitHub variable) as unset', () => {
    process.env.GEMINI_API_KEY = 'k';
    process.env.OPENAI_API_KEY = 'k';
    process.env.GEMINI_MODEL = '';
    process.env.OPENAI_MODEL = '  ';
    try {
      assert.equal(createSummarizer('gemini').model, 'gemini-3.1-flash-lite');
      assert.equal(createSummarizer('openai').model, 'gpt-6-luna');
      process.env.GEMINI_MODEL = 'gemini-custom';
      assert.equal(createSummarizer('gemini').model, 'gemini-custom');
    } finally {
      for (const k of ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'GEMINI_MODEL', 'OPENAI_MODEL'])
        delete process.env[k];
    }
  });
});

describe('model output normalisation', async () => {
  const { normalizeModelOutput, createSummarizer } =
    await import('./intelligence/generateAiSummaries.ts');
  const longTag = 'The Extraordinarily Long Name Of A Government Programme';
  const base = {
    headline: 'Bank Indonesia Holds Benchmark Rate Steady Amid Rupiah Pressure',
    seoTitle: 'Bank Indonesia Holds Benchmark Rate Steady',
    metaDescription:
      'Bank Indonesia kept its benchmark interest rate unchanged, according to three outlets, as markets watched the rupiah.',
    slug: 'bank-indonesia-holds-benchmark-rate',
    aiSummaryBullets: ['Bank Indonesia kept its policy rate.', 'Outlets linked it to the rupiah.'],
    aiContextParagraph:
      'Bank Indonesia announced its monthly policy decision, according to outlets. '.repeat(4),
    whyItIsViral: 'Three outlets covered the decision within hours.',
    categorySlug: 'economy-business',
    entityTags: ['Bank Indonesia', 'Rupiah'],
  };

  it('drops over-long tags but keeps the rest', () => {
    const out = normalizeModelOutput({
      ...base,
      entityTags: [longTag, 'Bank Indonesia'],
    }) as typeof base;
    assert.deepEqual(out.entityTags, ['Bank Indonesia']);
  });

  it('shortens the first tag when every tag is too long, and caps tags at 4', () => {
    const one = normalizeModelOutput({ ...base, entityTags: [longTag, longTag] }) as typeof base;
    assert.equal(one.entityTags.length, 1);
    assert.ok(one.entityTags[0]!.length <= 40);
    const many = normalizeModelOutput({
      ...base,
      entityTags: ['A1', 'B2', 'C3', 'D4', 'E5', 'F6'],
    }) as typeof base;
    assert.equal(many.entityTags.length, 4);
  });

  it('truncates over-long text and extra bullets; leaves short text for validation to reject', () => {
    const out = normalizeModelOutput({
      ...base,
      headline: 'Word '.repeat(40),
      aiSummaryBullets: [
        'First bullet text here.',
        'Second bullet text.',
        'Third one here.',
        'Fourth one.',
        'Fifth one.',
      ],
    }) as typeof base;
    assert.ok(out.headline.length <= 110);
    assert.equal(out.aiSummaryBullets.length, 4);
    const short = normalizeModelOutput({ ...base, headline: 'Too short' }) as typeof base;
    assert.equal(short.headline, 'Too short');
  });

  it('a reply with one over-long tag is now accepted as an AI summary', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ ...base, entityTags: [longTag, 'Rupiah'] }) }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;
    try {
      const r = await createSummarizer('gemini').summarize({
        countryCode: 'ID',
        countryName: 'Indonesia',
        articles: [
          {
            publisherName: 'Antara',
            publisherDomain: 'antaranews.com',
            title: 'Bank Indonesia holds rate',
            snippet: '',
            publishedAt: hoursAgo(1),
          },
        ],
        metrics: { viralScore: 60, publishers: 2, velocity: 60, search: 0, trendKeyword: null },
      });
      assert.equal(r.usedAi, true, r.error?.detail);
      assert.deepEqual(r.output.entityTags, ['Rupiah']);
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });
});

describe('batch schedule', async () => {
  const { readFile } = await import('node:fs/promises');
  const { VAS } = await import('../../src/lib/scoring.ts');

  it('next scheduled batch is the next 3-hour WIB slot plus the cron minute', () => {
    // 03:20Z (10:20 WIB) → next slot 12:17 WIB = 05:17Z
    assert.equal(
      nextScheduledBatch(new Date('2026-11-06T03:20:00Z')).toISOString(),
      '2026-11-06T05:17:00.000Z',
    );
    // A run that starts at 05:17:30Z (slightly late) → the following slot, 08:17Z
    assert.equal(
      nextScheduledBatch(new Date('2026-11-06T05:17:30Z')).toISOString(),
      '2026-11-06T08:17:00.000Z',
    );
    // A manual run at 05:05Z, before the slot's minute → still today's 05:17Z
    assert.equal(
      nextScheduledBatch(new Date('2026-11-06T05:05:00Z')).toISOString(),
      '2026-11-06T05:17:00.000Z',
    );
  });

  it('the workflow cron minute matches VAS.batchCronMinute', async () => {
    const yml = await readFile(
      new URL('../../.github/workflows/update-viral-batch.yml', import.meta.url),
      'utf8',
    );
    const cron = /cron: '(\d+) 2-23\/3 \* \* \*'/.exec(yml);
    assert.ok(cron, 'batch cron not found');
    assert.equal(Number(cron[1]), VAS.batchCronMinute);
  });
});

// Cases from Search Console (Nov 2026): page-1 stories whose updated titles lost the names
// people searched for ("gayo lues regency floods", "giring ganesha") and got no clicks.
describe('story names in titles', () => {
  const output = (seoTitle: string, headline: string, entityTags: string[] = []) =>
    ({ ...heuristicSummary(input), seoTitle, headline, entityTags }) as ReturnType<
      typeof heuristicSummary
    >;
  const input = {
    countryCode: 'ID',
    countryName: 'Indonesia',
    articles: [
      {
        publisherName: 'A',
        publisherDomain: 'a.example',
        title: 'Banjir bandang di Gayo Lues',
        snippet: '',
        publishedAt: '2026-11-08T08:00:00Z',
      },
    ],
    metrics: { viralScore: 50, publishers: 1, velocity: 10, search: 0, trendKeyword: null },
  };

  it('anchors are entity names whose words are all in the slug', () => {
    const slug = 'giring-ganesha-resigns-from-psi-party';
    assert.deepEqual(
      storyAnchors(slug, ['Partai Solidaritas Indonesia', 'Giring Ganesha', 'Raja Juli Antoni']),
      ['Giring Ganesha'],
    );
    assert.deepEqual(
      storyAnchors('flash-floods-damage-gayo-lues-aceh', ['BPBD', 'Aceh', 'Bengkulu', 'Flooding']),
      ['Aceh'],
    );
  });

  it('matches whole words, folding plurals and accents', () => {
    assert.ok(namesAnchor('Floods Hit Gayo Lues, Aceh', ['Gayo Lues']));
    assert.ok(namesAnchor('São Paulo Metro Strike', ['Sao Paulo']));
    assert.ok(!namesAnchor('Acehnese Families Displaced', ['Aceh']));
    assert.ok(!namesAnchor('Ganesha Statue Unveiled', ['Giring Ganesha']));
  });

  it('a generalised update title falls back to a headline that keeps the name', () => {
    const previous = {
      slug: 'giring-ganesha-resigns-from-psi-party',
      seoTitle: 'Three Senior PSI Officials Resign From Party',
      entityTags: ['Giring Ganesha', 'Raja Juli Antoni'],
    };
    const r = keepStoryNames(
      output(
        'Three Senior PSI Officials Resign From Party',
        'Giring Ganesha and Two Others Quit PSI',
      ),
      previous,
    );
    assert.equal(r.check, 'headline');
    assert.equal(r.output.seoTitle, 'Giring Ganesha and Two Others Quit PSI');
  });

  it('then to the previous title when only it has the name', () => {
    const r = keepStoryNames(
      output(
        'Flash Floods Impact Multiple Regions Across Indonesia',
        'Flash Floods Impact Thousands of Families Across Several Indonesian Provinces',
        ['BPBD', 'Aceh'],
      ),
      {
        slug: 'flash-floods-damage-gayo-lues-aceh',
        seoTitle: 'Flash Floods Damage Homes in Gayo Lues, Aceh',
        entityTags: ['Gayo Lues', 'BPBD'],
      },
    );
    assert.equal(r.check, 'previous');
    assert.equal(r.output.seoTitle, 'Flash Floods Damage Homes in Gayo Lues, Aceh');
  });

  it('leaves titles that keep a name, and stories without anchors, alone', () => {
    const previous = {
      slug: 'senior-politician-panda-nababan-passes-away',
      seoTitle: 'Panda Nababan Dies at 82',
      entityTags: ['Panda Nababan', 'PDIP'],
    };
    const kept = output('Panda Nababan Funeral Details Announced', 'Funeral Set For Panda Nababan');
    assert.equal(keepStoryNames(kept, previous).check, 'kept');
    assert.equal(keepStoryNames(kept, previous).output, kept);
    const none = keepStoryNames(output('Markets Fall Sharply', 'Markets Fall Sharply'), {
      slug: 'stock-markets-fall-sharply',
      seoTitle: 'Markets Fall',
      entityTags: ['Jakarta Composite Index'],
    });
    assert.equal(none.check, 'no-anchor');
  });

  it('a raw outlet headline in another language is not a title to keep (2026-12-27)', () => {
    const story = {
      seoTitle: 'Queda de balão provoca incêndio em terminal de ônibus na…',
      sources: [
        {
          articleTitle: 'Queda de balão provoca incêndio em terminal de ônibus na zona leste de SP',
        },
      ],
    };
    assert.equal(isRawForeignTitle(story), true);
    // An English title, or a foreign title the outlets didn't use verbatim, is kept as before.
    assert.equal(
      isRawForeignTitle({ ...story, seoTitle: 'Bus Terminal Fire In São Paulo' }),
      false,
    );
    assert.equal(isRawForeignTitle({ ...story, sources: [{ articleTitle: 'Other' }] }), false);
    // With no usable previous title, the AI title only has to name the slug's anchors.
    const ai = output(
      'São Mateus Bus Terminal Fire After Balloon Falls',
      'Balloon Fall Sparks Fire at São Mateus Bus Terminal, São Paulo',
    );
    const r = keepStoryNames(ai, {
      slug: 'queda-de-balao-provoca-incendio-em-terminal-de-onibus',
      seoTitle: '',
      entityTags: ['São Mateus', 'Balão'],
    });
    assert.notEqual(r.check, 'previous');
    assert.equal(r.output.seoTitle, ai.seoTitle);
  });

  it('never drops a name the current title has, even when another survives', () => {
    const previous = {
      slug: 'federal-police-investigates-threats-deputy-ana-elisa',
      seoTitle: 'Federal Police Investigate Threats Against Ana Elisa',
      entityTags: ['Federal Police', 'Ana Elisa', 'Andrei Rodrigues'],
    };
    const r = keepStoryNames(
      output(
        'Senator Claims Federal Police Interference',
        'Senator Claims Interference by Andrei Rodrigues in Federal Police',
      ),
      previous,
    );
    assert.equal(r.check, 'previous');
    assert.equal(r.output.seoTitle, previous.seoTitle);
    const both = output('Federal Police Protect Deputy Ana Elisa', 'Ana Elisa Gets Protection');
    assert.equal(keepStoryNames(both, previous).check, 'kept');
  });

  it('reports a title it cannot repair', () => {
    const r = keepStoryNames(output('Party Officials Resign', 'Party Officials Resign'), {
      slug: 'giring-ganesha-resigns-from-psi-party',
      seoTitle: 'PSI Officials Resign',
      entityTags: ['Giring Ganesha'],
    });
    assert.equal(r.check, 'missing');
    assert.equal(r.output.seoTitle, 'Party Officials Resign');
  });
});

describe('sourcing policy (robots.txt)', () => {
  it('counts the AI companies whose agents are blocked from the whole site', () => {
    const txt = `User-agent: *
Disallow: /admin/

User-agent: GPTBot
User-agent: ChatGPT-User
Disallow: /

User-agent: ClaudeBot
Disallow: / # no AI

User-agent: Google-Extended
Allow: /

User-agent: CCBot
Disallow: /private/`;
    assert.deepEqual(aiCompaniesBlocked(txt), ['OpenAI', 'Anthropic']);
    assert.ok(isAiOptOut(aiCompaniesBlocked(txt)));
  });

  it('one company, or none, is not an opt-out', () => {
    assert.ok(!isAiOptOut(aiCompaniesBlocked('User-agent: GPTBot\nDisallow: /')));
    assert.ok(!isAiOptOut(aiCompaniesBlocked('User-agent: *\nDisallow: /search')));
    assert.deepEqual(aiCompaniesBlocked(''), []);
  });

  it('an explicit Allow: / for the agent wins', () => {
    const txt = 'User-agent: ClaudeBot\nDisallow: /\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /';
    assert.deepEqual(aiCompaniesBlocked(txt), ['OpenAI']);
  });

  it('source ids are unique and every country keeps a source that allows AI', () => {
    const ids = RSS_SOURCES.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    const countries = new Set(RSS_SOURCES.map((s) => s.homeCountry).filter(Boolean));
    for (const cc of countries)
      assert.ok(
        RSS_SOURCES.some((s) => s.homeCountry === cc && !s.aiOptOut),
        `${cc} relies only on aiOptOut sources`,
      );
  });
});

describe('mapLimit', () => {
  it('keeps input order and widens the pool when the limit function grows', async () => {
    let limit = 2;
    let inFlight = 0;
    const peaks: number[] = [];
    const out = await mapLimit(
      [...Array(12).keys()],
      () => limit,
      async (n) => {
        inFlight++;
        peaks.push(inFlight);
        if (n === 3) limit = 4; // e.g. the Gemini breaker opened mid-run
        await new Promise((r) => setTimeout(r, 5 + ((n * 7) % 5)));
        inFlight--;
        return n * 10;
      },
    );
    assert.deepEqual(
      out,
      [...Array(12).keys()].map((n) => n * 10),
    );
    assert.equal(Math.max(...peaks.slice(0, 3)), 2);
    assert.equal(Math.max(...peaks), 4);
  });

  it('rejects when a task fails, and handles an empty list', async () => {
    await assert.rejects(
      mapLimit([1, 2], 2, async (n) => {
        if (n === 2) throw new Error('boom');
        return n;
      }),
      /boom/,
    );
    assert.deepEqual(await mapLimit([], 3, async (n: number) => n), []);
  });
});

describe('English story check', async () => {
  const { isEnglishStory, looksEnglishProse } = await import('../../src/lib/language.ts');
  const prose = (text: string) => ({ aiSummaryBullets: [text], aiContextParagraph: text });

  it('accepts English text with foreign names in the headline and prose', () => {
    const cases: Array<[string, string]> = [
      [
        'Netflix Announces Os Crentes, A New Brazilian Comedy Special',
        'Netflix is developing a new Brazilian sitcom titled Os Crentes, which the streaming service said will premiere next year.',
      ],
      [
        'Colombian President De La Espriella Blames FARC For Car Bomb',
        'President De La Espriella blamed FARC rebels for the car bomb, and the police said that two people were injured in the attack.',
      ],
      [
        'Câmara dos Deputados Approves Fiscal Package With Big Tech Tax',
        "Brazil's Câmara dos Deputados approved the base text of the fiscal package with 361 votes, and the bill now goes to the Senate.",
      ],
      [
        'Vietnam Flooding Cuts Roads Around Hà Nội',
        'Floods cut several roads around Hà Nội on Tuesday, and officials said that the water was expected to recede by the weekend.',
      ],
    ];
    for (const [headline, text] of cases)
      assert.ok(isEnglishStory({ headline, ...prose(text) }), headline);
  });

  it('rejects Indonesian and Portuguese text, and a foreign headline over English prose', () => {
    const indonesian =
      'Presiden Prabowo Subianto meresmikan pabrik baterai kendaraan listrik di Karawang, dan pemerintah menyatakan bahwa proyek ini akan menyerap ribuan tenaga kerja.';
    const portuguese =
      'A Câmara dos Deputados aprovou o texto-base do projeto de ajuste fiscal com 361 votos, e o texto segue para o Senado.';
    assert.ok(!looksEnglishProse(indonesian));
    assert.ok(!looksEnglishProse(portuguese));
    assert.ok(
      !isEnglishStory({
        headline: 'Prabowo Opens EV Battery Plant in Karawang',
        ...prose(indonesian),
      }),
    );
    assert.ok(!isEnglishStory({ headline: 'Câmara Aprova Ajuste Fiscal', ...prose(portuguese) }));
    assert.ok(
      !isEnglishStory({
        headline: 'Ahmad Irfan Ditemukan Lemas Di Sungai Lubuk Sejuk',
        ...prose(
          'Ahmad Irfan, aged 17, was found dead in Sungai Lubuk Sejuk, and the police said that the case is being investigated.',
        ),
      }),
    );
  });
});

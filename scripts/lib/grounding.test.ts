/** Grounding check for AI summaries (scripts/lib/intelligence/grounding.ts + generateAiSummaries.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { dropSentences, ungroundedTerms } from './intelligence/grounding.ts';
import { stripUngrounded, summaryFlags } from './intelligence/generateAiSummaries.ts';
import type { SummaryInput, SummaryOutput } from './intelligence/generateAiSummaries.ts';

const input = {
  countryCode: 'ID',
  countryName: 'Indonesia',
  articles: [
    {
      publisherName: 'CNN Indonesia',
      publisherDomain: 'cnnindonesia.com',
      title: 'Polisi: 62 Tewas dan 11 Ribu Orang Mengungsi Imbas Kerusuhan Papua',
      snippet:
        'Warga terdampak kerusuhan di Wamena diungsikan ke Jayapura. Total 11.111 pengungsi.',
      publishedAt: '2026-12-04T07:00:00Z',
    },
    {
      publisherName: 'The Guardian',
      publisherDomain: 'theguardian.com',
      title: 'Truck tyre catches fire in Fujian tunnel',
      snippet: 'France will halve the number of visas.',
      publishedAt: '2026-12-05T07:00:00Z',
    },
  ],
  metrics: { viralScore: 80, publishers: 2, velocity: 50, search: 0, trendKeyword: null },
} satisfies SummaryInput;

describe('grounding check', () => {
  test('numbers must be in the input; rounding, "ribu" and "half" are understood', () => {
    const u = ungroundedTerms(
      'Police said 62 people died and more than 11,000 fled; 11,111 were counted. France cuts visas by 50 percent. It was the deadliest since 1999, with 64 dead and 7 hurt.',
      input,
    );
    assert.deepEqual(u.numbers, ['1999', '64']);
  });

  test('mid-sentence names must be in the input; sentence starts, titles and demonyms are fine', () => {
    const u = ungroundedTerms(
      'Residents of Wamena moved to Jayapura, police said. According to Papuan officials, the Governor met them. The rescue used a Saronic Corsair boat near Pyongyang. Indonesian police and the National Police agreed.',
      input,
    );
    assert.deepEqual(u.names, ['Saronic', 'Corsair', 'Pyongyang']);
  });

  test('translated institution words are allowed; added names and places are not', () => {
    // Sources in Indonesian or Malay name these institutions in their own language
    // ("Bomba", "Kehutanan", "Imigrasi"); the English summary has to translate them.
    const u = ungroundedTerms(
      'Officials said so. The Fire and Rescue Department, the Civil Defence Force, the Forestry and Immigration offices, the Procurement Agency and the Executive and Election bodies all spoke in English. On Dec 5 and Wed 4 Nov they met. Later, President Prabowo Subianto spoke in Moscow.',
      input,
    );
    assert.deepEqual(u.names, ['Prabowo', 'Subianto', 'Moscow']);
  });

  test('parliament, sport and programme words pass; local place names and acronyms map to English', () => {
    const local = {
      ...input,
      articles: [
        {
          publisherName: 'Detik',
          title: 'Ketua MPR dan BJP bahas pemilu, banjir di Jawa Timur',
          snippet: 'Sidang di Senayan.',
          publishedAt: '2026-12-07T07:00:00Z',
        },
      ],
    };
    const u = ungroundedTerms(
      "Officials said so. The People's Consultative Assembly and the House of Representatives met, the Bharatiya Janata Party spoke, floods hit East Java and the Women's Cup final and the Cancer Task Force went ahead. Later, the Aam Aadmi Party and officials in Sumatra and Negeri responded.",
      local,
    );
    assert.deepEqual(u.names, ['Aam', 'Aadmi', 'Sumatra', 'Negeri']);
  });

  test('translations of local-language words and simple plurals pass; invented details do not', () => {
    const local = {
      ...input,
      articles: [
        {
          publisherName: 'Detik',
          title: 'Polri cek kesiapan Pelabuhan Merak jelang Nataru, lapas dan narkoba dijaga',
          snippet: 'Tarif tol naik. Câmara aprova programa. Timnas lolos ke Piala Asia U17 Cup.',
          publishedAt: '2026-12-17T07:00:00Z',
        },
      ],
    };
    const u = ungroundedTerms(
      'Officials said so. Police readied Merak port ahead of Christmas and New Year, guarding Correctional facilities and Narcotics routes. The Toll rise and the Chamber vote followed two Cups. Later, a Russian-made drone and the Kremlin appeared.',
      local,
    );
    assert.deepEqual(u.names, ['Russian-made', 'Kremlin']);
  });

  test('dropping sentences keeps the rest intact', () => {
    assert.equal(
      dropSentences('A fire broke out. It was the deadliest since 1999. Crews put it out.', [
        '1999',
      ]),
      'A fire broke out. Crews put it out.',
    );
  });

  const output: SummaryOutput = {
    headline: 'Sixty-Two Dead In Papua Unrest As Thousands Flee Wamena',
    seoTitle: 'Papua Unrest: 62 Dead',
    metaDescription: 'Police report 62 deaths and 11,111 people displaced after unrest in Papua.',
    slug: 'papua-unrest-deaths',
    aiSummaryBullets: [
      'Police reported 62 deaths in Papua.',
      'More than 11,000 people fled, many to Jayapura.',
      'Officials compared it with unrest in 1998.',
    ],
    aiContextParagraph:
      'Police in Indonesia reported that 62 people died in unrest in Papua. More than 11,000 residents were displaced, and many people from Wamena were moved to Jayapura. Officials said it was the worst unrest since 1998. The police also counted 11,111 displaced people in total across the affected areas.',
    whyItIsViral: 'Covered by 12 outlets with strong momentum.',
    categorySlug: 'politics-government',
    entityTags: ['Papua', 'Wamena'],
  };

  test('summary flags cover the prose, not the metric sentence', () => {
    assert.deepEqual(summaryFlags(output, input), ['1998']);
  });

  test('flagged sentences and bullets are cut while the summary stays valid', () => {
    const { output: fixed, dropped, unresolved } = stripUngrounded(output, ['1998']);
    assert.equal(fixed.aiSummaryBullets.length, 2);
    assert.doesNotMatch(fixed.aiContextParagraph, /1998/);
    assert.equal(dropped, 2);
    assert.deepEqual(unresolved, []);
  });

  test('a cut that would break the summary keeps the text and reports the term', () => {
    const short = {
      ...output,
      aiContextParagraph: `Short context mentioning 1998 only. ${'x'.repeat(190)}`,
    };
    const { output: fixed, unresolved } = stripUngrounded(short, ['1998']);
    assert.match(fixed.aiContextParagraph, /1998/);
    assert.deepEqual(unresolved, ['1998']);
  });
});

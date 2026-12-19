/** Framing notes (scripts/lib/intelligence/generateFramingNotes.ts, PLAN.md T2.1 step 2). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  countryHeadlines,
  framingEvents,
  framingPrompt,
  generateFramingNotes,
  planFramingNotes,
  rejectNote,
  type FramingEvent,
} from './intelligence/generateFramingNotes.ts';
import type { FramingNote, ViralClusterStaticRecord } from '../../src/lib/types.ts';

const T0 = Date.parse('2026-12-17T00:00:00Z');
let n = 0;

function story(countryCode: string, headline: string, titles: string[], hours = 0) {
  n++;
  return {
    id: `${countryCode.toLowerCase()}-${n}`,
    countryCode,
    countryName: countryCode === 'BR' ? 'Brazil' : countryCode,
    canonicalPath: `/news/${countryCode.toLowerCase()}/story-${n}/`,
    headline,
    viralScore: 60,
    firstDetectedAt: new Date(T0 + hours * 3_600_000).toISOString(),
    entityTags: [
      { name: 'Jeffrey Epstein', slug: 'jeffrey-epstein' },
      { name: 'US Congress', slug: 'us-congress' },
    ],
    sources: titles.map((articleTitle, i) => ({
      publisherName: `${countryCode} Outlet ${i}`,
      publisherDomain: `${countryCode.toLowerCase()}${i}.example`,
      articleTitle,
      articleUrl: `https://${countryCode.toLowerCase()}${i}.example/${n}`,
      publishedAt: new Date(T0 + (hours + i) * 3_600_000).toISOString(),
    })),
  } as unknown as ViralClusterStaticRecord;
}

const us = story('US', 'US Congress Overrides Trump Veto On Epstein Files', [
  'Congress overrides Trump veto on Epstein files bill',
  'Trump says he has nothing to hide after Epstein veto override',
  'Epstein survivor reacts to Congress override of Trump veto',
]);
const br = story(
  'BR',
  'US Congress Overrides Trump Veto On Disclosure Of Epstein Files',
  [
    'Congresso dos EUA derruba veto de Trump sobre arquivos de Epstein',
    'Mais de 2 milhões de arquivos sobre Epstein ainda não foram divulgados',
    'Apoio de Lula não garante reeleição de Motta',
  ],
  2,
);
const fr = story(
  'FR',
  'US House Votes To Override Trump Veto On Epstein Files',
  [
    'Affaire Epstein : la Chambre des représentants se dresse contre Trump',
    'Epstein : le Congrès américain passe outre le veto de Trump',
  ],
  3,
);
const event: FramingEvent = { id: us.id, stories: [us, br, fr], outlets: 8 };

describe('framing notes: inputs', () => {
  test('a country sees only its own on-topic headlines', () => {
    const titles = countryHeadlines(br, event).map((h) => h.articleTitle);
    assert.ok(titles.some((t) => t.includes('2 milhões')));
    assert.ok(!titles.some((t) => t.includes('Lula')), 'off-topic headline left out');
    const prompt = framingPrompt(br, event).user;
    assert.ok(!prompt.includes('nothing to hide'), "no other country's headlines");
  });

  test('events need three countries and eight outlets', () => {
    // Three countries but only 8 sources in total across them: qualifies at exactly 8.
    assert.equal(framingEvents([us, br, fr]).length, 1);
    assert.equal(framingEvents([us, br]).length, 0);
  });
});

describe('framing notes: checks', () => {
  test('a grounded, descriptive note passes', () => {
    assert.equal(
      rejectNote(
        'Headlines emphasise the override of the Trump veto and over 2 million undisclosed Epstein files.',
        br,
        event,
      ),
      null,
    );
  });

  test('names or numbers from outside the country headlines are rejected', () => {
    assert.equal(
      rejectNote('Headlines focus on Donald Trump and the Epstein files.', br, event)?.reason,
      'ungrounded',
    );
    assert.equal(
      rejectNote('Headlines report 300 pages of Epstein files.', br, event)?.reason,
      'ungrounded',
    );
  });

  test('judgement words, other openings, long notes and empty notes are rejected', () => {
    assert.equal(
      rejectNote('Headlines downplay the Epstein files.', br, event)?.reason,
      'judgement',
    );
    assert.equal(
      rejectNote('Brazilian outlets focus on the Epstein files.', br, event)?.reason,
      'opening',
    );
    assert.equal(
      rejectNote(`Headlines ${'report the Epstein files '.repeat(8)}.`, br, event)?.reason,
      'length',
    );
    assert.equal(rejectNote('  ', br, event)?.reason, 'empty');
  });
});

describe('framing notes: planning and storage', () => {
  const note = (storyId: string, text = 'Headlines report the Epstein files.'): FramingNote => ({
    storyId,
    eventId: us.id,
    note: text,
    generatedAt: '2026-12-18T00:00:00Z',
    model: 'gemini:test',
  });

  test('only stories without a stored note (an empty one counts) are planned', () => {
    const plan = planFramingNotes([event], [note(us.id), note(br.id, '')]);
    assert.deepEqual(
      plan.map((p) => p.story.id),
      [fr.id],
    );
  });

  test('without a provider, notes are kept for live stories and dropped for retired ones', async () => {
    const res = await generateFramingNotes({
      clusters: [us, br, fr],
      previous: [note(us.id), note('retired-story')],
      provider: 'none',
      now: new Date('2026-12-19T00:00:00Z'),
      maxCalls: 12,
    });
    assert.deepEqual(
      res.notes.map((x) => x.storyId),
      [us.id],
    );
    assert.equal(res.stats.calls, 0);
  });
});

/**
 * Framing notes (PLAN.md T2.1 step 2): for an event EarthViral tracks in several countries, a
 * short AI-written note per country on what that country's headlines emphasise, shown next to
 * those headlines in "How the world covers it".
 *
 * Misframing a country's press is the risk, so:
 * - one call per country, which sees only that country's headlines (and its own EarthViral
 *   headline): with every country in one call, the model moved a fact from Indonesia's
 *   headlines (Huang's reinstatement) into Brazil's note;
 * - only on-topic headlines: those sharing a word with another country's coverage of the event
 *   (a noisy cluster's unrelated headlines stay out);
 * - each note is checked: every name and number must appear in that country's headlines
 *   (grounding.ts; stored stories keep headlines, not snippets), it starts with "Headlines",
 *   uses no judgement words (bias, propaganda, downplay, ...), has at most MAX_WORDS words and
 *   no score claims. A failing note gets one retry with the flagged terms, then is dropped.
 * Notes are stored in framing-notes.json by story id and kept across batches. A story is
 * written once; a failed one is stored empty so it is not retried every batch. MAX_CALLS per
 * batch, biggest events first. Pages show notes only when MIN_NOTES rows of a comparison have one.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'astro/zod';
import {
  coverageComparison,
  MIN_COUNTRIES,
  MIN_FRAMING_NOTES,
} from '../../../src/lib/coverageComparison.ts';
import { countedSources } from '../../../src/lib/publisherPolicy.ts';
import type { FramingNote, ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { mapLimit } from '../http.ts';
import { flaggedTerms, ungroundedTerms } from './grounding.ts';
import { tokenize } from './text.ts';
import {
  aiCredentials,
  classifyAiError,
  hasScoreClaim,
  requestModelJson,
  type AiFailure,
  type AiProviderName,
  type JsonPrompt,
  type ProviderName,
} from './generateAiSummaries.ts';

type Story = ViralClusterStaticRecord;

export const FRAMING_NOTES_FILE = 'framing-notes.json';
export const FRAMING_NOTES_PATH = join('src', 'data', 'generated', FRAMING_NOTES_FILE);
/** Events need at least this many outlets across their countries (PLAN.md: >= 8). */
export const MIN_EVENT_OUTLETS = 8;
/** AI calls per batch (one per country, retries included). */
export const MAX_CALLS = 12;
export const MAX_WORDS = 25;
/** Headlines per country in the prompt. */
export const HEADLINES_PER_COUNTRY = 6;
/** Pages show a comparison's notes only when at least this many of its rows have one. */
/**
 * A country's headline is on the event's topic when it shares this many words with other
 * countries' headlines, or one word of the event's entity tags (a name: other languages share
 * little else, as in Brazil's "Mais de 2 milhões de arquivos sobre Epstein…"). One ordinary word
 * was not enough: Nigeria's "Power outage hits FCT, Nasarawa, Niger, Kogi communities" shares
 * only "outage" with the Meta outage coverage.
 */
export const ON_TOPIC_WORDS = 2;
export const MIN_NOTES = MIN_FRAMING_NOTES;

/** Words that judge a press rather than describe it: notes using them are dropped. */
const JUDGEMENT =
  /\b(bias(ed)?|propaganda|spin|slant(ed)?|downplay\w*|play(s|ed)? down|ignor\w*|sensational\w*|misleading|distort\w*|censor\w*|whitewash\w*|agenda|narrative|framing|mouthpiece|state[- ]controlled|fake|lies|lying)\b/i;

export const framingNoteSchema = z.object({
  storyId: z.string().min(1),
  eventId: z.string().min(1),
  /** Empty: tried, and no note passed the checks. */
  note: z.string(),
  generatedAt: z.string(),
  model: z.string(),
  inputKey: z.string().optional(),
});

export async function loadFramingNotes(root: string): Promise<FramingNote[]> {
  try {
    return z
      .array(framingNoteSchema)
      .parse(JSON.parse(await readFile(join(root, FRAMING_NOTES_PATH), 'utf8')));
  } catch {
    return [];
  }
}

export async function writeFramingNotes(root: string, notes: readonly FramingNote[]) {
  await writeFile(join(root, FRAMING_NOTES_PATH), `${JSON.stringify(notes, null, 2)}\n`);
}

// ── Events ──────────────────────────────────────────────────────────────────

export interface FramingEvent {
  /** The story the comparison is built around. */
  id: string;
  /** One story per country, in the order coverage started. */
  stories: Story[];
  outlets: number;
}

const outletNames = (c: Story) => countedSources(c.sources).map((s) => s.publisherName);

/**
 * Events for notes: the "How the world covers it" comparison of a story, in MIN_COUNTRIES+
 * countries with MIN_EVENT_OUTLETS+ outlets. Seeds go biggest first and a story joins one
 * event at most, so each country's story gets one note.
 */
export function framingEvents(
  all: readonly Story[],
  minOutlets = MIN_EVENT_OUTLETS,
): FramingEvent[] {
  const outletsOf = (stories: Story[]) => new Set(stories.flatMap(outletNames)).size;
  const seeds = [...all]
    .map((c) => ({ c, stories: coverageComparison(c, all).map((r) => r.story) }))
    .filter(({ stories }) => stories.length >= MIN_COUNTRIES)
    .map((e) => ({ ...e, outlets: outletsOf(e.stories) }))
    .filter((e) => e.outlets >= minOutlets)
    .sort(
      (a, b) =>
        b.outlets - a.outlets || b.c.viralScore - a.c.viralScore || a.c.id.localeCompare(b.c.id),
    );
  const assigned = new Set<Story>();
  const events: FramingEvent[] = [];
  for (const { c, stories, outlets } of seeds) {
    if (stories.some((s) => assigned.has(s))) continue;
    stories.forEach((s) => assigned.add(s));
    events.push({ id: c.id, stories, outlets });
  }
  return events;
}

const words = (text: string) => new Set(tokenize(text).filter((t) => t.length >= 3));

/**
 * A country's on-topic headlines, earliest first: those sharing a word with another
 * country's headlines in the event. Names cross languages ("Infantino", "Nvidia"), so a noisy
 * cluster's unrelated headlines (Brazilian politics in the FIFA story) stay out.
 */
export function countryHeadlines(story: Story, event?: FramingEvent) {
  const seen = new Set<string>();
  const own = [...countedSources(story.sources)]
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt))
    .filter((s) => !seen.has(s.articleTitle) && seen.add(s.articleTitle));
  if (!event) return own.slice(0, HEADLINES_PER_COUNTRY);
  const others = new Set(
    event.stories
      .filter((s) => s !== story)
      .flatMap((s) => countedSources(s.sources).flatMap((x) => [...words(x.articleTitle)])),
  );
  const names = new Set(
    event.stories.flatMap((s) => s.entityTags.flatMap((t) => [...words(t.name)])),
  );
  return own
    .filter((h) => {
      const shared = [...words(h.articleTitle)].filter((w) => others.has(w));
      return shared.length >= ON_TOPIC_WORDS || shared.some((w) => names.has(w));
    })
    .slice(0, HEADLINES_PER_COUNTRY);
}

// ── Prompt ──────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You describe how one country's news outlets headline an event, for a news site that compares coverage across countries.

You get that country's outlets' original headlines (in any language) and the site's own English headline for that country's story. Write one sentence describing what these headlines emphasise: which aspect, people, places, numbers or consequences they put first.

Rules:
- Use ONLY what these headlines say. Never add facts, context, first names, titles, motives or outcomes. Every name and number must appear in the headlines.
- Describe; do not judge. Never say or imply that outlets are biased, misleading, ignoring or downplaying anything, and never use words such as bias, propaganda, spin, narrative or agenda. Do not characterise feelings or tone.
- Start with "Headlines" and write at most ${MAX_WORDS} words, in English, neutral, without praise or blame. Never quote a score.
- If the headlines give too little to describe, return an empty note.`;

export function framingPrompt(story: Story, event: FramingEvent, feedback = ''): JsonPrompt {
  const lines = countryHeadlines(story, event)
    .map((h) => `- ${h.articleTitle} (${h.publisherName})`)
    .join('\n');
  const schema = { required: ['note'], properties: { note: { type: 'string' } } };
  return {
    name: 'framing_note',
    system: SYSTEM_PROMPT,
    user: `Country: ${story.countryName}\nEarthViral headline: ${story.headline}\n\nHeadlines:\n${lines}${feedback}\n\nReturn the JSON object.`,
    openAiSchema: { type: 'object', additionalProperties: false, ...schema },
    geminiSchema: { type: 'OBJECT', required: ['note'], properties: { note: { type: 'STRING' } } },
  };
}

// ── Checks ──────────────────────────────────────────────────────────────────

export type NoteRejection = 'empty' | 'length' | 'opening' | 'judgement' | 'score' | 'ungrounded';

/** Why a note fails the checks for this country's story, or null when it passes. */
export function rejectNote(
  note: string,
  story: Story,
  event?: FramingEvent,
): { reason: NoteRejection; detail?: string } | null {
  const text = note.replace(/\s+/g, ' ').trim();
  if (!text) return { reason: 'empty' };
  if (text.split(' ').length > MAX_WORDS) return { reason: 'length' };
  if (!/^Headlines\b/.test(text)) return { reason: 'opening' };
  const judged = text.match(JUDGEMENT);
  if (judged) return { reason: 'judgement', detail: judged[0] };
  if (hasScoreClaim(text)) return { reason: 'score' };
  const terms = flaggedTerms(
    ungroundedTerms(text, {
      countryName: story.countryName,
      articles: [
        { title: story.headline, snippet: '', publishedAt: '', publisherName: '' },
        ...countryHeadlines(story, event).map((h) => ({
          title: h.articleTitle,
          snippet: '',
          publishedAt: '',
          publisherName: h.publisherName,
        })),
      ],
    }),
  );
  return terms.length ? { reason: 'ungrounded', detail: terms.join(', ') } : null;
}

const outputSchema = z.object({ note: z.string() });

// ── Batch step ──────────────────────────────────────────────────────────────

export interface FramingNotesResult {
  notes: FramingNote[];
  stats: {
    events: number;
    calls: number;
    written: number;
    kept: number;
    pending: number;
    failed: number;
    retried: number;
    /** Notes the checks dropped (after the retry), by reason. */
    dropped: Partial<Record<NoteRejection, number>>;
  };
  failures: AiFailure[];
  rejected: Array<{ storyId: string; note: string; reason: NoteRejection; detail?: string }>;
  failovers: Array<{ from: AiFailure; ok: boolean }>;
}

/** Stories without a stored note, in events biggest first. */
/** Fingerprint of the headlines a story's note is written from (see FramingNote.inputKey). */
export function noteInputKey(story: Story, event: FramingEvent): string {
  const titles = countryHeadlines(story, event).map((h) => h.articleTitle);
  return createHash('sha1').update(titles.join('\n')).digest('hex').slice(0, 12);
}

/** Stories in a current event without a note written from their current headlines. */
export function planFramingNotes(events: FramingEvent[], previous: readonly FramingNote[]) {
  const have = new Map(previous.map((n) => [n.storyId, n.inputKey]));
  return events.flatMap((event) =>
    event.stories
      .filter((s) => have.get(s.id) === undefined || have.get(s.id) !== noteInputKey(s, event))
      .map((story) => ({ story, event })),
  );
}

export async function generateFramingNotes(opts: {
  clusters: readonly Story[];
  previous: readonly FramingNote[];
  provider: ProviderName;
  failover?: AiProviderName | null;
  now: Date;
  maxCalls: number;
  concurrency?: number;
  log?: (msg: string) => void;
}): Promise<FramingNotesResult> {
  const { now, log = () => {} } = opts;
  const events = framingEvents(opts.clusters);
  const plan = planFramingNotes(events, opts.previous);
  const needed = opts.provider === 'none' ? [] : plan;
  // A retry can double a story's calls: plan for one call each, stop at the budget.
  let budget = Math.max(0, opts.maxCalls);
  const todo = needed.slice(0, budget);

  const written = new Map<string, FramingNote>();
  const failures: AiFailure[] = [];
  const rejected: FramingNotesResult['rejected'] = [];
  const failovers: FramingNotesResult['failovers'] = [];
  const dropped: FramingNotesResult['stats']['dropped'] = {};
  let calls = 0;
  let retried = 0;
  if (opts.provider !== 'none' && todo.length) {
    const routes = [opts.provider, opts.failover]
      .filter((p): p is AiProviderName => Boolean(p))
      .filter((p, i, all) => all.indexOf(p) === i)
      .map((p) => ({ provider: p, credentials: aiCredentials(p) }));

    type Answer = { note: string; model: string } | { error: AiFailure };
    const ask = async (story: Story, event: FramingEvent, feedback: string): Promise<Answer> => {
      let error: AiFailure = { category: 'other', detail: 'not attempted' };
      for (const [i, route] of routes.entries()) {
        calls++;
        budget--;
        try {
          const raw = await requestModelJson(
            route.provider,
            framingPrompt(story, event, feedback),
            route.credentials,
          );
          const parsed = outputSchema.safeParse(raw);
          if (!parsed.success) throw Object.assign(new Error('schema'), { category: 'schema' });
          if (i > 0) failovers.push({ from: error, ok: true });
          return { note: parsed.data.note, model: `${route.provider}:${route.credentials.model}` };
        } catch (err) {
          if (i > 0) failovers.push({ from: error, ok: false });
          error = classifyAiError(err);
        }
      }
      return { error };
    };

    await mapLimit(todo, opts.concurrency ?? 2, async ({ story, event }) => {
      let answer = await ask(story, event, '');
      if ('error' in answer) {
        failures.push(answer.error);
        log(
          `  ! framing note failed (${story.id}) [${answer.error.category}]: ${answer.error.detail}`,
        );
        return;
      }
      let why = rejectNote(answer.note, story, event);
      if (why && why.reason !== 'empty' && budget > 0) {
        retried++;
        const feedback = `\n\nYour previous note was rejected (${why.reason}${why.detail ? `: ${why.detail}` : ''}). Write it again following every rule${why.detail && why.reason === 'ungrounded' ? `; do not use: ${why.detail}` : ''}.`;
        const again = await ask(story, event, feedback);
        if (!('error' in again)) {
          answer = again;
          why = rejectNote(answer.note, story, event);
        }
      }
      if (why) {
        dropped[why.reason] = (dropped[why.reason] ?? 0) + 1;
        rejected.push({ storyId: story.id, note: answer.note, ...why });
      }
      written.set(story.id, {
        storyId: story.id,
        eventId: event.id,
        note: why ? '' : answer.note.replace(/\s+/g, ' ').trim(),
        generatedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
        model: answer.model,
        inputKey: noteInputKey(story, event),
      });
    });
  }

  // Kept: notes for stories still in a qualifying event, written from their current headlines.
  // Others are removed, so a page never shows a note for coverage it no longer compares (an
  // event that lost countries or outlets, or rows the matcher no longer links).
  const stale = new Set(plan.map((n) => n.story.id));
  const inEvent = new Set(events.flatMap((e) => e.stories.map((s) => s.id)));
  const kept = opts.previous.filter(
    (n) => inEvent.has(n.storyId) && !stale.has(n.storyId) && !written.has(n.storyId),
  );
  const notes = [...kept, ...written.values()].sort((a, b) => a.storyId.localeCompare(b.storyId));
  return {
    notes,
    stats: {
      events: events.length,
      calls,
      written: [...written.values()].filter((n) => n.note).length,
      kept: kept.length,
      pending: needed.length - todo.length + failures.length,
      failed: failures.length,
      retried,
      dropped,
    },
    failures,
    rejected,
    failovers,
  };
}

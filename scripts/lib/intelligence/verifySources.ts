/**
 * Same-event check on new sources (AI), before a story is published or updated.
 *
 * Title-similarity clustering attaches many reports of other events to a story: in December
 * 2026 two AI judges (Gemini, OpenAI; 92.5% agreement) found 79 of 200 randomly sampled stored
 * sources were about a different event (an envoy's appointment on a T20 series story, a
 * Klarna settlement on Google's), and 58 of 119 in stories with 15+ sources. Tightening the
 * word rules (#52, #55, the specific-token rule) left this rate. So every article that would
 * join a published story is checked by the model first:
 *  - a new story: each article against the story's founding article (its first report);
 *  - a stored story: each new article against its headline and summary.
 * An article the model does not confirm (a "no", a missing answer, a failed call) is not
 * attached: a story with fewer sources is better than one with wrong ones.
 */
import type { JsonPrompt } from './generateAiSummaries.ts';

export interface SourceCheck {
  /** What the story is about: the founding headline, or the stored headline and summary. */
  story: string;
  title: string;
  publisherDomain: string;
}

/** Articles per model call. */
export const CHECK_CHUNK = 10;

const SYSTEM =
  'You check news clustering. For each item decide whether the ARTICLE reports the SAME ' +
  'specific news event as the STORY: the same incident, announcement, match, decision or ' +
  'development, including direct follow-ups and reactions to it. Answer false when they only ' +
  'share a topic, a person, an organisation or a country. Headlines may be in any language. ' +
  'Answer for every id.';

export function sourceCheckPrompt(items: readonly SourceCheck[]): JsonPrompt {
  return {
    name: 'same_event',
    system: SYSTEM,
    user: items
      .map(
        (c, i) =>
          `#${i}\nSTORY: ${c.story.slice(0, 500)}\nARTICLE (${c.publisherDomain}): ${c.title}`,
      )
      .join('\n\n'),
    openAiSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['answers'],
      properties: {
        answers: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'same'],
            properties: { id: { type: 'integer' }, same: { type: 'boolean' } },
          },
        },
      },
    },
    geminiSchema: {
      type: 'OBJECT',
      required: ['answers'],
      properties: {
        answers: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['id', 'same'],
            properties: { id: { type: 'INTEGER' }, same: { type: 'BOOLEAN' } },
          },
        },
      },
    },
  };
}

/** The model's verdicts in item order: true only for an explicit "same event". */
export function parseVerdicts(reply: unknown, count: number): boolean[] {
  const answers = (reply as { answers?: unknown } | null)?.answers;
  const same = new Map<number, boolean>();
  if (Array.isArray(answers))
    for (const a of answers as Array<{ id?: unknown; same?: unknown }>)
      if (Number.isInteger(a?.id) && typeof a?.same === 'boolean')
        same.set(a.id as number, a.same as boolean);
  return Array.from({ length: count }, (_, i) => same.get(i) === true);
}

export interface CheckStats {
  checked: number;
  rejected: number;
  /** Items whose call failed on every provider (rejected too). */
  failed: number;
  calls: number;
}

/**
 * Verdicts for every item. `ask` sends one prompt to the model (with any failover); a chunk
 * whose call throws gets all-false verdicts and is marked `unchecked` (the caller decides:
 * a new article is not attached, a stored source is kept).
 */
export async function checkSources(
  items: readonly SourceCheck[],
  ask: (prompt: JsonPrompt) => Promise<unknown>,
  concurrency = 4,
): Promise<{ same: boolean[]; unchecked: boolean[]; stats: CheckStats }> {
  const same: boolean[] = new Array(items.length).fill(false);
  const unchecked: boolean[] = new Array(items.length).fill(false);
  const stats: CheckStats = { checked: items.length, rejected: 0, failed: 0, calls: 0 };
  const chunks: number[] = [];
  for (let i = 0; i < items.length; i += CHECK_CHUNK) chunks.push(i);
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const start = chunks[next++]!;
      const part = items.slice(start, start + CHECK_CHUNK);
      stats.calls++;
      try {
        parseVerdicts(await ask(sourceCheckPrompt(part)), part.length).forEach((v, k) => {
          same[start + k] = v;
        });
      } catch {
        stats.failed += part.length;
        for (let k = 0; k < part.length; k++) unchecked[start + k] = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  stats.rejected = same.filter((v) => !v).length;
  return { same, unchecked, stats };
}

/** Headlines per group call: a new story's reports, checked against each other. */
export const GROUP_MAX = 40;

const GROUP_SYSTEM =
  'You check news clustering. The numbered headlines were grouped as one news story. Name ' +
  'the specific event most of them report (an incident, announcement, match, decision or ' +
  'development), then for each id say whether that headline reports this event, including ' +
  'direct follow-ups and reactions. Answer false for headlines that only share a topic, a ' +
  'person, an organisation or a country. Headlines may be in any language. Answer for every id.';

export function groupCheckPrompt(titles: readonly { title: string; publisherDomain: string }[]) {
  const base = sourceCheckPrompt([]);
  const answers = (base.openAiSchema as { properties: { answers: object } }).properties.answers;
  const gAnswers = (base.geminiSchema as { properties: { answers: object } }).properties.answers;
  return {
    name: 'same_event_group',
    system: GROUP_SYSTEM,
    user: titles.map((t, i) => `#${i} (${t.publisherDomain}): ${t.title}`).join('\n'),
    openAiSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['event', 'answers'],
      properties: { event: { type: 'string' }, answers },
    },
    geminiSchema: {
      type: 'OBJECT',
      required: ['event', 'answers'],
      properties: { event: { type: 'STRING' }, answers: gAnswers },
    },
  } satisfies JsonPrompt;
}

/**
 * Verdicts for each group's headlines (a new story's reports): those that report the event
 * most of the group reports. A failed call rejects the whole group. Headlines past GROUP_MAX
 * are rejected unchecked.
 */
export async function checkGroups(
  groups: ReadonlyArray<ReadonlyArray<{ title: string; publisherDomain: string }>>,
  ask: (prompt: JsonPrompt) => Promise<unknown>,
  concurrency = 4,
): Promise<{ same: boolean[][]; stats: CheckStats }> {
  const same = groups.map((g) => new Array<boolean>(g.length).fill(false));
  const stats: CheckStats = {
    checked: groups.reduce((n, g) => n + g.length, 0),
    rejected: 0,
    failed: 0,
    calls: 0,
  };
  let next = 0;
  async function worker() {
    while (next < groups.length) {
      const i = next++;
      const titles = groups[i]!.slice(0, GROUP_MAX);
      stats.calls++;
      try {
        parseVerdicts(await ask(groupCheckPrompt(titles)), titles.length).forEach((v, k) => {
          same[i]![k] = v;
        });
      } catch {
        stats.failed += titles.length;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, worker));
  stats.rejected = same.flat().filter((v) => !v).length;
  return { same, stats };
}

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
import { classifyAiError, type JsonPrompt } from './generateAiSummaries.ts';

export interface SourceCheck {
  /** What the story is about: the founding headline, or the stored headline and summary. */
  story: string;
  title: string;
  publisherDomain: string;
}

/**
 * Articles per model call. Each story's text is written once, with its articles listed under
 * it, so a bigger chunk costs few extra tokens. 30 (was 10): with ~100 Gemini requests a batch
 * the free-tier daily request quota (~500 a day, measured 27 Dec 2026) ran out after ~5 batches.
 */
export const CHECK_CHUNK = 30;

/**
 * "Direct follow-ups and reactions" let a story absorb the next incident of its storyline: on
 * 29 Dec 2026 "US warship spotted off Cuba" took in 19 reports of the US strikes on Cuba and the
 * reactions to them (data-quality #173). Spelled out, the check model rejected all 19 and kept
 * all 11 sighting reports; on a 150-source sample it changed 7 verdicts, every one a fix (a
 * second Pakistani strike two weeks later, Afghanistan's retaliation, …).
 */
const SEPARATE_INCIDENTS =
  'A separate, later incident is a different event, even when the story anticipated it or it ' +
  'belongs to the same conflict or storyline (a warship sighting and a later strike, a threat ' +
  'and the attack, an arrest and the verdict), and so are reactions to that later incident. ';

const SYSTEM =
  'You check news clustering. Each numbered ARTICLE is listed under a STORY. For each id ' +
  'decide whether the ARTICLE reports the SAME specific news event as its STORY: the same ' +
  'incident, announcement, match, decision or development, including direct follow-ups and ' +
  'reactions to it. ' +
  SEPARATE_INCIDENTS +
  'Answer false when they only share a topic, a person, an organisation or ' +
  'a country. Headlines may be in any language. Answer for every id.';

const answersOpenAi = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'same'],
    properties: { id: { type: 'integer' }, same: { type: 'boolean' } },
  },
};
const answersGemini = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    required: ['id', 'same'],
    properties: { id: { type: 'INTEGER' }, same: { type: 'BOOLEAN' } },
  },
};

/** Letters for the STORY / GROUP labels of one prompt (A–Z, then AA, AB…). */
const label = (n: number): string =>
  n < 26 ? String.fromCharCode(65 + n) : label(Math.floor(n / 26) - 1) + label(n % 26);

export function sourceCheckPrompt(items: readonly SourceCheck[]): JsonPrompt {
  const blocks: string[] = [];
  let prev: string | null = null;
  items.forEach((c, i) => {
    const story = c.story.slice(0, 500);
    if (story !== prev) blocks.push(`STORY ${label(blocks.length)}: ${story}`);
    prev = story;
    blocks[blocks.length - 1] += `\n#${i} ARTICLE (${c.publisherDomain}): ${c.title}`;
  });
  return {
    name: 'same_event',
    system: SYSTEM,
    user: blocks.join('\n\n'),
    openAiSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['answers'],
      properties: { answers: answersOpenAi },
    },
    geminiSchema: {
      type: 'OBJECT',
      required: ['answers'],
      properties: { answers: answersGemini },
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

/** Headlines per group call: one or more new stories' reports, each group checked on its own. */
export const GROUP_MAX = 40;

const GROUP_SYSTEM =
  'You check news clustering. Each GROUP of numbered headlines was grouped as one news story. ' +
  'For each group, name the specific event most of its headlines report (an incident, ' +
  'announcement, match, decision or development), then for each id say whether that headline ' +
  "reports its own group's event, including direct follow-ups and reactions. " +
  SEPARATE_INCIDENTS +
  'Answer false for ' +
  'headlines that only share a topic, a person, an organisation or a country. Headlines may be ' +
  'in any language. Answer for every id.';

type Headline = { title: string; publisherDomain: string };

export function groupCheckPrompt(groups: ReadonlyArray<readonly Headline[]>) {
  let id = 0;
  const user = groups
    .map(
      (g, k) =>
        `GROUP ${label(k)}:\n` +
        g.map((t) => `#${id++} (${t.publisherDomain}): ${t.title}`).join('\n'),
    )
    .join('\n\n');
  return {
    name: 'same_event_group',
    system: GROUP_SYSTEM,
    user,
    openAiSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['events', 'answers'],
      properties: { events: { type: 'array', items: { type: 'string' } }, answers: answersOpenAi },
    },
    geminiSchema: {
      type: 'OBJECT',
      required: ['events', 'answers'],
      properties: { events: { type: 'ARRAY', items: { type: 'STRING' } }, answers: answersGemini },
    },
  } satisfies JsonPrompt;
}

/**
 * Verdicts for each group's headlines (a new story's reports): those that report the event
 * most of the group reports. Small groups share a call, up to GROUP_MAX headlines; a group of
 * one headline needs no call (it is its own event). A failed call rejects all its groups.
 * Headlines past GROUP_MAX in one group are rejected unchecked.
 */
export async function checkGroups(
  groups: ReadonlyArray<readonly Headline[]>,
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
  // Pack groups (in order) into calls of at most GROUP_MAX headlines.
  const calls: number[][] = [];
  let size = Infinity;
  groups.forEach((g, i) => {
    if (g.length === 1) {
      same[i]![0] = true;
      return;
    }
    if (g.length === 0) return;
    const n = Math.min(g.length, GROUP_MAX);
    if (size + n > GROUP_MAX) {
      calls.push([]);
      size = 0;
    }
    calls[calls.length - 1]!.push(i);
    size += n;
  });
  let next = 0;
  async function worker() {
    while (next < calls.length) {
      const members = calls[next++]!;
      const parts = members.map((i) => groups[i]!.slice(0, GROUP_MAX));
      const total = parts.reduce((n, p) => n + p.length, 0);
      stats.calls++;
      try {
        const verdicts = parseVerdicts(await ask(groupCheckPrompt(parts)), total);
        let at = 0;
        members.forEach((i, k) => {
          parts[k]!.forEach((_, j) => {
            same[i]![j] = verdicts[at + j]!;
          });
          at += parts[k]!.length;
        });
      } catch {
        stats.failed += total;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, calls.length) }, worker));
  stats.rejected = same.flat().filter((v) => !v).length;
  return { same, stats };
}

/** How the check's calls were answered when the primary provider failed. */
export interface FailoverStats {
  /** Calls the primary provider failed and the backup answered. */
  answered: number;
  /** Calls both failed (their items count as unchecked). */
  failed: number;
  /** Primary-provider failures by category, e.g. { 'rate-limit': 11 }. */
  reasons: Record<string, number>;
  /** The first primary failure's detail (names the exceeded quota on a 429). */
  firstDetail: string | null;
}

/**
 * `ask` for checkSources/checkGroups: the primary provider, then the backup on failure,
 * counting failovers so the batch log shows who answered (the summaries log theirs per story).
 */
export function askWithFailover(
  primary: (prompt: JsonPrompt) => Promise<unknown>,
  backup: ((prompt: JsonPrompt) => Promise<unknown>) | null,
): { ask: (prompt: JsonPrompt) => Promise<unknown>; stats: FailoverStats } {
  const stats: FailoverStats = { answered: 0, failed: 0, reasons: {}, firstDetail: null };
  const ask = async (prompt: JsonPrompt) => {
    try {
      return await primary(prompt);
    } catch (err) {
      const { category, detail } = classifyAiError(err);
      stats.reasons[category] = (stats.reasons[category] ?? 0) + 1;
      stats.firstDetail ??= detail;
      if (!backup) throw err;
      try {
        const reply = await backup(prompt);
        stats.answered++;
        return reply;
      } catch (err2) {
        stats.failed++;
        throw err2;
      }
    }
  };
  return { ask, stats };
}

/** Log text for FailoverStats, e.g. "0 by failover" or "11 by openai (rate-limit ×11: HTTP 429 …)". */
export function describeFailover(stats: FailoverStats, backupName: string | null): string {
  const tried = Object.values(stats.reasons).reduce((n, x) => n + x, 0);
  if (tried === 0) return '0 by failover';
  const reasons = Object.entries(stats.reasons)
    .map(([c, n]) => `${c} ×${n}`)
    .join(', ');
  const failed = stats.failed ? `, ${stats.failed} failed on both` : '';
  return `${stats.answered} by ${backupName ?? 'failover'}${failed} (primary failed ${tried}: ${reasons}; first: ${stats.firstDetail})`;
}

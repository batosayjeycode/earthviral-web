/**
 * AI review of likely duplicate stories, so a duplicate is merged by the batch instead of
 * staying live until someone merges it by hand.
 *
 * Why: every keyword rule missed real duplicates. Clustering doesn't join reports worded
 * differently or in another language, and mergeDuplicates.ts only merges near-identical
 * AI headlines, because looser rules also merge different events ("… semifinal" / "… final").
 * The data-quality check saw the Sheikh Hasina duplicates on 26, 27, 28 and 29 Dec 2026, but
 * it only reported; the issue closed after each quiet batch while the duplicates stayed live.
 *
 * So: a loose keyword rule proposes pairs (`duplicateCandidates`), the AI judges them
 * (`reviewDuplicates`), and every verdict is kept (duplicate-reviews.json):
 *   - same event, one story new this batch: the batch merges them (the new one is dropped);
 *   - same event, both published: merged (301) only when a second judge (the failover
 *     provider) agrees; otherwise the pair is "disputed" and the data-quality check reports it;
 *   - different events: never asked again, and the data-quality check stops reporting it.
 * Pairs the AI could not judge (call failed, time budget) are proposed again next batch.
 */
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { eventTokens } from './deduplicateAndCluster.ts';
import type { JsonPrompt } from './generateAiSummaries.ts';

type Story = ViralClusterStaticRecord;

export const REVIEW = {
  /** Stories first detected within this many days of each other can be duplicates. */
  windowDays: 3,
  /** At least one story of a pair has coverage this recent (older pairs are settled). */
  activeDays: 3,
  /** Shared headline / SEO title keyword stems for a pair to be proposed. */
  minShared: 2,
  /** Pairs per model call. */
  chunk: 30,
  /** Pairs judged per batch (most similar first); the rest wait for the next batch. */
  maxPairs: 150,
  /** Verdicts are kept this long, then dropped (the pair has left the window by then). */
  keepDays: 10,
} as const;

const DAY = 86_400_000;

export type Verdict = 'same' | 'different' | 'disputed';

export interface Review {
  verdict: Verdict;
  /** ISO time of the verdict. */
  at: string;
}

/** Stored verdicts, keyed by `pairKey`. */
export type Reviews = Record<string, Review>;

export interface DuplicatePair {
  a: Story;
  b: Story;
  key: string;
  /** Jaccard overlap of the two stories' headline + SEO title stems. */
  similarity: number;
}

/** Order-independent key of a pair of stories. */
export const pairKey = (a: Story, b: Story): string =>
  [a.canonicalPath, b.canonicalPath].sort().join(' | ');

const stems = (c: Story) =>
  new Set(
    [...eventTokens(c.headline, c.countryCode), ...eventTokens(c.seoTitle, c.countryCode)].map(
      (t) => t.slice(0, 5),
    ),
  );

/**
 * Same-country pairs whose AI-written headlines or SEO titles share ≥ `REVIEW.minShared`
 * keyword stems, first detected within `REVIEW.windowDays`, at least one updated within
 * `REVIEW.activeDays` of `now`. Most similar first. This is deliberately loose: the AI
 * decides. AI headlines are English, so reports in other languages are compared too.
 */
export function duplicateCandidates(stories: Story[], now: Date): DuplicatePair[] {
  const t = now.getTime();
  const byCountry = new Map<string, Story[]>();
  for (const c of stories) {
    if (t - Date.parse(c.firstDetectedAt) > (REVIEW.windowDays + REVIEW.activeDays) * DAY) continue;
    byCountry.set(c.countryCode, [...(byCountry.get(c.countryCode) ?? []), c]);
  }
  const pairs: DuplicatePair[] = [];
  for (const list of byCountry.values()) {
    const s = new Map(list.map((c) => [c, stems(c)]));
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i]!, list[j]!];
        if (
          Math.abs(Date.parse(a.firstDetectedAt) - Date.parse(b.firstDetectedAt)) >
          REVIEW.windowDays * DAY
        )
          continue;
        const active = (c: Story) =>
          t - Date.parse(c.lastUpdatedBatchAt) <= REVIEW.activeDays * DAY;
        if (!active(a) && !active(b)) continue;
        const [sa, sb] = [s.get(a)!, s.get(b)!];
        const shared = [...sa].filter((x) => sb.has(x)).length;
        if (shared < REVIEW.minShared) continue;
        pairs.push({ a, b, key: pairKey(a, b), similarity: shared / (sa.size + sb.size - shared) });
      }
  }
  return pairs.sort((x, y) => y.similarity - x.similarity || x.key.localeCompare(y.key));
}

/** Verdicts still worth keeping: both stories live, verdict younger than `REVIEW.keepDays`. */
export function pruneReviews(reviews: Reviews, livePaths: Set<string>, now: Date): Reviews {
  const out: Reviews = {};
  for (const [key, r] of Object.entries(reviews)) {
    const [a, b] = key.split(' | ');
    if (!livePaths.has(a!) || !livePaths.has(b!)) continue;
    if (now.getTime() - Date.parse(r.at) > REVIEW.keepDays * DAY) continue;
    out[key] = r;
  }
  return out;
}

const SYSTEM =
  'You check a news site for duplicate stories. Each numbered PAIR lists two stories from the ' +
  'same country (headline, date first reported, summary, latest reports). For each id decide ' +
  'whether both stories report the SAME specific news event: the same incident, announcement, ' +
  'match, decision or statement, so readers would see the same news twice. Answer false when ' +
  'they only share a topic, a person, a place or an organisation, and for distinct ' +
  'developments of one storyline: an announcement and the protests it caused, a warning and ' +
  'a later strike, an arrest and a later verdict, a semifinal and the final. Answer for every id.';

/** A story as the judge sees it: headline, date, summary and a few of its reports. */
const brief = (c: Story) =>
  [
    `"${c.headline}" (first reported ${c.firstDetectedAt.slice(0, 10)})`,
    `  summary: ${(c.aiSummaryBullets.length ? c.aiSummaryBullets.slice(0, 3).join(' ') : c.metaDescription).slice(0, 400)}`,
    ...c.sources.slice(-3).map((x) => `  report: ${x.articleTitle.slice(0, 140)}`),
  ].join('\n');

export function duplicatePrompt(pairs: readonly DuplicatePair[]): JsonPrompt {
  return {
    name: 'duplicate_stories',
    system: SYSTEM,
    user: pairs.map((p, i) => `#${i} PAIR\nA: ${brief(p.a)}\nB: ${brief(p.b)}`).join('\n\n'),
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

/** Answers in pair order: true / false, or null when the model gave none for an id. */
export function parseAnswers(reply: unknown, count: number): Array<boolean | null> {
  const answers = (reply as { answers?: unknown } | null)?.answers;
  const same = new Map<number, boolean>();
  if (Array.isArray(answers))
    for (const a of answers as Array<{ id?: unknown; same?: unknown }>)
      if (Number.isInteger(a?.id) && typeof a?.same === 'boolean')
        same.set(a.id as number, a.same as boolean);
  return Array.from({ length: count }, (_, i) => same.get(i) ?? null);
}

export interface ReviewStats {
  candidates: number;
  /** Pairs already judged in an earlier batch. */
  known: number;
  judged: number;
  same: number;
  disputed: number;
  different: number;
  /** Pairs left unjudged (call failed, time budget, over `REVIEW.maxPairs`). */
  unjudged: number;
  calls: number;
}

export interface ReviewOptions {
  /** First judge. */
  ask: (prompt: JsonPrompt) => Promise<unknown>;
  /** Second judge for pairs of two published stories; null = they are never merged. */
  confirm: ((prompt: JsonPrompt) => Promise<unknown>) | null;
  /** Whether a story is new this batch (not yet published). */
  isNew: (c: Story) => boolean;
  /** Stop starting calls (AI time budget). */
  stop?: () => boolean;
}

/**
 * Judge the candidates without a stored verdict. Returns the verdicts to store (old and new)
 * and the keys of the pairs to merge now ("same").
 */
export async function reviewDuplicates(
  candidates: DuplicatePair[],
  reviews: Reviews,
  now: Date,
  { ask, confirm, isNew, stop = () => false }: ReviewOptions,
): Promise<{ reviews: Reviews; merge: Set<string>; stats: ReviewStats }> {
  const out: Reviews = { ...reviews };
  const merge = new Set<string>();
  const stats: ReviewStats = {
    candidates: candidates.length,
    known: 0,
    judged: 0,
    same: 0,
    disputed: 0,
    different: 0,
    unjudged: 0,
    calls: 0,
  };
  const at = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  // A stored "same" whose stories are both still live was not merged (e.g. the merge ran on
  // other data): merge it now. "different" and "disputed" are settled.
  const open: DuplicatePair[] = [];
  for (const p of candidates) {
    const r = reviews[p.key];
    if (!r) open.push(p);
    else {
      stats.known++;
      if (r.verdict === 'same') merge.add(p.key);
    }
  }
  const todo = open.slice(0, REVIEW.maxPairs);
  stats.unjudged = open.length - todo.length;

  const firstPass: Array<{ p: DuplicatePair; same: boolean }> = [];
  for (let i = 0; i < todo.length; i += REVIEW.chunk) {
    const part = todo.slice(i, i + REVIEW.chunk);
    if (stop()) {
      stats.unjudged += part.length;
      continue;
    }
    stats.calls++;
    let answers: Array<boolean | null>;
    try {
      answers = parseAnswers(await ask(duplicatePrompt(part)), part.length);
    } catch {
      stats.unjudged += part.length;
      continue;
    }
    part.forEach((p, k) => {
      const a = answers[k];
      if (a == null) stats.unjudged++;
      else firstPass.push({ p, same: a });
    });
  }

  // Two published stories: a merge retires a URL, so a second judge must agree.
  const needConfirm = firstPass.filter(({ p, same }) => same && !isNew(p.a) && !isNew(p.b));
  const confirmed = new Map<string, boolean | null>();
  if (needConfirm.length && confirm)
    for (let i = 0; i < needConfirm.length; i += REVIEW.chunk) {
      const part = needConfirm.slice(i, i + REVIEW.chunk).map((x) => x.p);
      if (stop()) continue;
      stats.calls++;
      try {
        const answers = parseAnswers(await confirm(duplicatePrompt(part)), part.length);
        part.forEach((p, k) => confirmed.set(p.key, answers[k] ?? null));
      } catch {
        // left unconfirmed: judged again next batch
      }
    }

  for (const { p, same } of firstPass) {
    let verdict: Verdict | null;
    if (!same) verdict = 'different';
    else if (isNew(p.a) || isNew(p.b)) verdict = 'same';
    else if (!confirm) verdict = 'disputed';
    else {
      const second = confirmed.get(p.key);
      verdict = second === true ? 'same' : second === false ? 'disputed' : null;
    }
    if (!verdict) {
      stats.unjudged++;
      continue;
    }
    out[p.key] = { verdict, at };
    stats.judged++;
    stats[verdict]++;
    if (verdict === 'same') merge.add(p.key);
  }
  return { reviews: out, merge, stats };
}

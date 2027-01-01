/**
 * AI review of proposed cross-country matches: whether two stories filed under different
 * countries report the same event (src/lib/crossCountry.ts).
 *
 * Why: the matching rules count shared headline words and entity tags, and that joined
 * different events: of the 71 December 2026 "cross-country events", about a third were
 * different stories (the RBA's rate hold with the Fed's hike, Peru's landslides with Ecuador's,
 * three cities' New Year fireworks). Those matches are shown on story pages ("Coverage in other
 * countries"), in blindspots and hub ordering, and counted in the monthly report.
 *
 * So the rules propose and the AI judges each pair once. Verdicts are kept in
 * cross-country-reviews.json while both stories are live, and a pair counts only when two
 * models (the batch's provider and its failover) both judge it the same event. Pairs the AI could not judge (call failed, time budget) stay hidden and are
 * proposed again next batch: a missing match costs less than a false one.
 */
import {
  crossCountryPairKey,
  type CrossCountryReviews,
  type CrossCountryVerdict,
} from '../../../src/lib/crossCountry.ts';
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { duplicatePrompt, parseAnswers, type DuplicatePair } from './duplicateReview.ts';
import type { JsonPrompt } from './generateAiSummaries.ts';

type Story = ViralClusterStaticRecord;

export const CROSS_COUNTRY_REVIEW = {
  /** Pairs per model call. */
  chunk: 30,
  /** Pairs judged per batch; the rest wait for the next batch. */
  maxPairs: 150,
} as const;

const SYSTEM =
  'You check a news site that files each story under one country. Each numbered PAIR lists ' +
  'two stories filed under DIFFERENT countries (headline, date first reported, summary, latest ' +
  'reports). For each id decide whether both report the SAME specific news event: the same ' +
  'incident, death, match, decision, announcement or statement, seen from two countries. A ' +
  "country's own angle on that one event still counts as the same event (its citizens among " +
  "the victims, its government's reaction to it). Answer false when they only share a topic, " +
  'a person, a team, an organisation or an occasion: two different matches of one club, two ' +
  "central banks' rate decisions, landslides in two countries, New Year celebrations in two " +
  'cities, two separate trade deals, a death and the next record holder. Answer for every id.';

export function crossCountryPrompt(pairs: ReadonlyArray<readonly [Story, Story]>): JsonPrompt {
  const base = duplicatePrompt(
    pairs.map(([a, b]): DuplicatePair => ({ a, b, key: crossCountryPairKey(a, b), similarity: 0 })),
  );
  return { ...base, name: 'cross_country_events', system: SYSTEM };
}

/** Verdicts still worth keeping: both stories live. */
export function pruneCrossCountryReviews(
  reviews: CrossCountryReviews,
  livePaths: Set<string>,
): CrossCountryReviews {
  const out: CrossCountryReviews = {};
  for (const [key, r] of Object.entries(reviews)) {
    const [a, b] = key.split(' | ');
    if (livePaths.has(a!) && livePaths.has(b!)) out[key] = r;
  }
  return out;
}

export interface CrossCountryReviewStats {
  proposed: number;
  /** Pairs judged in an earlier batch. */
  known: number;
  same: number;
  different: number;
  /** The judges disagreed: not shown, not asked again. */
  disputed: number;
  /** Pairs left unjudged (hidden until judged). */
  unjudged: number;
  calls: number;
}

export interface CrossCountryReviewOptions {
  /**
   * Two judges (the batch's provider and its failover). A pair counts as the same event only
   * when both say so: the first judge that answers decides "different"; a "same" must be
   * confirmed by the other one. With one judge nothing is confirmed, so nothing is shown.
   */
  judges: Array<(prompt: JsonPrompt) => Promise<unknown>>;
  /** Stop starting calls (AI time budget). */
  stop?: () => boolean;
}

type Pair = readonly [Story, Story];

/** Judge the proposed pairs without a stored verdict; returns every verdict to store. */
export async function reviewCrossCountry(
  pairs: ReadonlyArray<Pair>,
  reviews: CrossCountryReviews,
  now: Date,
  { judges, stop = () => false }: CrossCountryReviewOptions,
): Promise<{ reviews: CrossCountryReviews; stats: CrossCountryReviewStats }> {
  const out: CrossCountryReviews = { ...reviews };
  const stats: CrossCountryReviewStats = {
    proposed: pairs.length,
    known: 0,
    same: 0,
    different: 0,
    disputed: 0,
    unjudged: 0,
    calls: 0,
  };
  const at = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const open = pairs.filter(([a, b]) => {
    const known = !!reviews[crossCountryPairKey(a, b)];
    if (known) stats.known++;
    return !known;
  });
  const todo = open.slice(0, CROSS_COUNTRY_REVIEW.maxPairs);
  stats.unjudged = open.length - todo.length;

  /** Ask the judges in `order` until one answers: its answers, and which judge it was. */
  const ask = async (part: Pair[], order: number[]) => {
    const prompt = crossCountryPrompt(part);
    for (const j of order) {
      if (stop()) return null;
      stats.calls++;
      try {
        return { judge: j, answers: parseAnswers(await judges[j]!(prompt), part.length) };
      } catch {
        // the next judge, if any
      }
    }
    return null;
  };
  const set = (p: Pair, verdict: CrossCountryVerdict) => {
    out[crossCountryPairKey(p[0], p[1])] = { verdict, at };
    stats[verdict]++;
  };

  // First opinion; "same" pairs are grouped by the judge that gave it, for the other to confirm.
  const toConfirm = new Map<number, Pair[]>();
  for (let i = 0; i < todo.length; i += CROSS_COUNTRY_REVIEW.chunk) {
    const part = todo.slice(i, i + CROSS_COUNTRY_REVIEW.chunk);
    const first = await ask(
      part,
      judges.map((_, j) => j),
    );
    part.forEach((p, k) => {
      const same = first?.answers[k];
      if (same == null) stats.unjudged++;
      else if (!same) set(p, 'different');
      else toConfirm.set(first!.judge, [...(toConfirm.get(first!.judge) ?? []), p]);
    });
  }
  for (const [judge, list] of toConfirm) {
    const others = judges.map((_, j) => j).filter((j) => j !== judge);
    for (let i = 0; i < list.length; i += CROSS_COUNTRY_REVIEW.chunk) {
      const part = list.slice(i, i + CROSS_COUNTRY_REVIEW.chunk);
      const second = others.length ? await ask(part, others) : null;
      part.forEach((p, k) => {
        const same = second?.answers[k];
        if (same == null) stats.unjudged++;
        else set(p, same ? 'same' : 'disputed');
      });
    }
  }
  return { reviews: out, stats };
}

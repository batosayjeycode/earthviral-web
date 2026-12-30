/**
 * Data-quality checks for a batch: compares the stories a batch is about to publish with the
 * previous batch. Pure, so it is unit-tested; scripts/check-data-quality.ts does the I/O.
 *
 * Each check is the detector behind a Dec 2026 cleanup, run on every batch so a regression
 * shows up within hours instead of in Search Console weeks later:
 *   - topic jumps (#52/#53): a published story's headline rewritten to another event. The
 *     pipeline's keepsStoryEvent guard should make this zero;
 *   - unrelated new sources (#55/#56): articles attached this batch that share nothing with
 *     the story ("2,800-year-old Serbian burial" on a solar three-wheeler story);
 *   - likely duplicates (#54): two live stories in the same country with close headlines that
 *     the batch's AI duplicate review hasn't settled (duplicateReview.ts).
 */
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';
import {
  eventTokens,
  keepsStoryEvent,
  keywordStems,
} from './intelligence/deduplicateAndCluster.ts';
import { duplicateCandidates, type Reviews } from './intelligence/duplicateReview.ts';

type Story = ViralClusterStaticRecord;

export interface QualityThresholds {
  /** Any topic jump alerts: the guard should prevent all of them. */
  maxTopicJumps: number;
  /** Unrelated new sources per batch before alerting (a few slip through the loose join). */
  maxUnrelatedSources: number;
  /** Unsettled likely-duplicate pairs before alerting: any (the AI review settles the rest). */
  maxDuplicates: number;
}

export const DEFAULT_THRESHOLDS: QualityThresholds = {
  maxTopicJumps: 0,
  maxUnrelatedSources: 5,
  maxDuplicates: 0,
};

/** A keyword used in at most this many stories is a name, strong evidence on its own. */
const RARE_KEYWORD_STORIES = 15;
/** Headline keyword overlap at which two same-country stories are reported as likely duplicates. */
const DUPLICATE_SIMILARITY = 0.5;

export interface QualityResult {
  alert: boolean;
  summary: string;
  report: string;
  topicJumps: Array<{ path: string; from: string; to: string }>;
  unrelatedSources: Array<{ path: string; headline: string; title: string }>;
  /** `disputed`: the AI judges disagreed; otherwise not judged yet. */
  duplicates: Array<{ a: string; b: string; ha: string; hb: string; disputed?: boolean }>;
}

/** Number of stories each keyword appears in (headline + source titles). */
function keywordDf(stories: Story[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const c of stories) {
    const seen = new Set<string>();
    for (const t of [c.headline, ...c.sources.map((s) => s.articleTitle)])
      for (const k of keywordStems(t, c.countryCode)) seen.add(k);
    for (const k of seen) df.set(k, (df.get(k) ?? 0) + 1);
  }
  return df;
}

/**
 * Indexes of a story's sources not related to it: not reachable from its identity (slug,
 * headline, SEO title, tags) through ≥ 2 shared keywords or 1 rare one, directly or via
 * another related source. Null when nothing matches the identity (can't be judged).
 */
export function unrelatedSourceIndexes(c: Story, df: Map<string, number>): number[] | null {
  const identity = keywordStems(
    [c.slug.replaceAll('-', ' '), c.headline, c.seoTitle, ...c.entityTags.map((t) => t.name)].join(
      ' ',
    ),
    c.countryCode,
  );
  const ks = c.sources.map((s) => keywordStems(s.articleTitle, c.countryCode));
  const linked = (a: Set<string>, b: Set<string>) => {
    const shared = [...a].filter((t) => b.has(t));
    return shared.length >= 2 || shared.some((t) => (df.get(t) ?? 0) <= RARE_KEYWORD_STORIES);
  };
  const related = new Set<number>();
  ks.forEach((k, i) => linked(identity, k) && related.add(i));
  if (related.size === 0) return null;
  for (let grew = true; grew;) {
    grew = false;
    ks.forEach((k, i) => {
      if (!related.has(i) && [...related].some((j) => linked(ks[j]!, k))) {
        related.add(i);
        grew = true;
      }
    });
  }
  return ks.map((_, i) => i).filter((i) => !related.has(i));
}

const headlineKeywords = (c: Story) =>
  new Set(eventTokens(c.headline, c.countryCode).map((t) => t.slice(0, 5)));

export function evaluateDataQuality(
  previous: Story[],
  current: Story[],
  thresholds: QualityThresholds = DEFAULT_THRESHOLDS,
  /** The batch's AI duplicate verdicts (duplicate-reviews.json). */
  reviews: Reviews = {},
): QualityResult {
  const before = new Map(previous.map((c) => [c.canonicalPath, c]));

  const topicJumps: QualityResult['topicJumps'] = [];
  for (const c of current) {
    const p = before.get(c.canonicalPath);
    if (p && p.headline !== c.headline && !keepsStoryEvent(p, c))
      topicJumps.push({ path: c.canonicalPath, from: p.headline, to: c.headline });
  }

  const df = keywordDf(current);
  const unrelatedSources: QualityResult['unrelatedSources'] = [];
  for (const c of current) {
    const known = new Set(before.get(c.canonicalPath)?.sources.map((s) => s.articleUrl));
    if (c.sources.every((s) => known.has(s.articleUrl))) continue;
    for (const i of unrelatedSourceIndexes(c, df) ?? []) {
      const s = c.sources[i]!;
      if (!known.has(s.articleUrl))
        unrelatedSources.push({
          path: c.canonicalPath,
          headline: c.headline,
          title: s.articleTitle,
        });
    }
  }

  // Every live likely-duplicate pair the batch's AI review hasn't settled as two different
  // events, not only pairs this batch touched: until 29 Dec 2026 a pair was reported once, the
  // issue closed after the next quiet batch, and the Sheikh Hasina duplicates stayed live for
  // four days. A pair judged "same" was merged, so what remains is unjudged or disputed.
  const now = new Date(Math.max(0, ...current.map((c) => Date.parse(c.lastUpdatedBatchAt))));
  const duplicates: QualityResult['duplicates'] = [];
  for (const { a, b, key } of duplicateCandidates(current, now)) {
    const verdict = reviews[key]?.verdict;
    if (verdict === 'different') continue;
    const [ka, kb] = [headlineKeywords(a), headlineKeywords(b)];
    const shared = [...ka].filter((t) => kb.has(t)).length;
    if (shared >= 3 && shared / (ka.size + kb.size - shared) >= DUPLICATE_SIMILARITY)
      duplicates.push({
        a: a.canonicalPath,
        b: b.canonicalPath,
        ha: a.headline,
        hb: b.headline,
        ...(verdict === 'disputed' ? { disputed: true } : {}),
      });
  }

  const problems: string[] = [];
  if (topicJumps.length > thresholds.maxTopicJumps)
    problems.push(`${topicJumps.length} topic jumps`);
  if (unrelatedSources.length > thresholds.maxUnrelatedSources)
    problems.push(`${unrelatedSources.length} unrelated new sources`);
  if (duplicates.length > thresholds.maxDuplicates)
    problems.push(`${duplicates.length} likely duplicates`);
  const alert = problems.length > 0;
  const summary = alert
    ? problems.join(', ')
    : `ok (${topicJumps.length} topic jumps, ${unrelatedSources.length} unrelated new sources, ${duplicates.length} likely duplicates)`;

  const section = (title: string, limit: number, lines: string[], help: string) =>
    [
      `### ${title}: ${lines.length} (alert above ${limit})`,
      lines.length ? lines.slice(0, 30).join('\n') : '_None._',
      lines.length > 30 ? `\n…and ${lines.length - 30} more.` : '',
      lines.length > limit ? `\n${help}` : '',
    ].join('\n');
  const report = [
    `Data-quality check for this batch, compared with the previous one.`,
    '',
    section(
      'Topic jumps (published story rewritten to another event)',
      thresholds.maxTopicJumps,
      topicJumps.map((t) => `- \`${t.path}\`: "${t.from}" → "${t.to}"`),
      'The `keepsStoryEvent` guard in generate-viral-batch.ts should block these: check it still runs on every AI rewrite.',
    ),
    '',
    section(
      'Unrelated new sources',
      thresholds.maxUnrelatedSources,
      unrelatedSources.map((u) => `- \`${u.path}\` (${u.headline}) ← ${u.title}`),
      'Look for a word these headlines share with their stories (a new language, a generic word): it belongs in the stopwords in scripts/lib/intelligence/text.ts. Clean up with the review-list pattern of scripts/prune-unrelated-sources.ts.',
    ),
    '',
    section(
      'Likely duplicates (same country, close headlines)',
      thresholds.maxDuplicates,
      duplicates.map(
        (d) =>
          `- \`${d.a}\` "${d.ha}"\n  \`${d.b}\` "${d.hb}"${d.disputed ? '\n  _AI judges disagree: needs a person._' : "\n  _Not judged yet: the next batch's AI review settles it._"}`,
      ),
      'The batch merges pairs the AI judges to be one event and stops reporting pairs it judges different. Disputed pairs need a person: merge real duplicates with scripts/merge-duplicate-stories.ts, or add a "different" verdict to src/data/generated/duplicate-reviews.json.',
    ),
  ].join('\n');

  return { alert, summary, report, topicJumps, unrelatedSources, duplicates };
}

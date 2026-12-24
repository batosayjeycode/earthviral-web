/**
 * Story country backfill (PLAN.md T2.4). The about-country is decided when the AI writes a
 * story's text, so live stories whose text is never rewritten stayed filed as their feed
 * country's own news (one labelled story of 2,500 after #135). Each batch asks the AI about a
 * few of them, once each: live stories without a label whose coverage could support one.
 */
import { derivableArticles } from '../../../src/lib/publisherPolicy.ts';
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { COUNTRY_BY_CODE } from '../countries.ts';
import { countryEvidence, resolveAboutCountry, WORLD } from './aboutCountry.ts';
import type { SummaryInput } from './generateAiSummaries.ts';

/**
 * Version of the evidence rules (aboutCountry.ts, countryNames.ts). Raise it when they change
 * enough to label stories they turned down: each live story checked under older rules is asked
 * once more. 2: other-language names and untracked countries (December 2026).
 */
export const ABOUT_RULES_VERSION = 2;

/** AI calls per batch for the backfill. */
export const ABOUT_BACKFILL_PER_BATCH = 10;
/** Only stories updated this recently are shown as live news, so only they are worth a call. */
const LIVE_MS = 48 * 3_600_000;

export const evidenceArticles = (record: ViralClusterStaticRecord) =>
  record.sources.map((s) => ({ title: s.articleTitle, snippet: s.snippet ?? '' }));

/** Could the coverage support any label, whatever the AI says? Then a call is worth it. */
export function couldBeForeign(record: ViralClusterStaticRecord): boolean {
  const articles = evidenceArticles(record);
  const home = record.countryCode;
  const codes = [...countryEvidence(articles).keys()].filter((c) => c !== home);
  return [...codes, WORLD].some((c) => resolveAboutCountry(c, home, articles).about);
}

/** Asked under the current rules (a check before versions were stored was version 1). */
export const checkedUnderCurrentRules = (r: ViralClusterStaticRecord): boolean =>
  !!r.aboutCheckedAt && (r.aboutCheckedRules ?? 1) >= ABOUT_RULES_VERSION;

/**
 * Live, unlabelled, not yet asked under the current rules, coverage that could support a
 * label: most viral first.
 */
export function aboutBackfillCandidates(
  records: readonly ViralClusterStaticRecord[],
  nowIso: string,
  limit = ABOUT_BACKFILL_PER_BATCH,
): ViralClusterStaticRecord[] {
  const now = Date.parse(nowIso);
  return records
    .filter(
      (r) =>
        !r.aboutCountry &&
        !checkedUnderCurrentRules(r) &&
        now - Date.parse(r.lastUpdatedBatchAt) < LIVE_MS &&
        couldBeForeign(r),
    )
    .sort((a, b) => b.viralScore - a.viralScore)
    .slice(0, limit);
}

/** The summariser input for a stored story: same publisher policy as summaryInput.ts. */
export function recordSummaryInput(record: ViralClusterStaticRecord): SummaryInput | null {
  const country = COUNTRY_BY_CODE.get(record.countryCode);
  const articles = derivableArticles(record.sources)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, 12)
    .map((s) => ({
      publisherName: s.publisherName,
      publisherDomain: s.publisherDomain,
      title: s.articleTitle,
      snippet: s.snippet ?? '',
      publishedAt: s.publishedAt,
    }));
  if (!country || !articles.length) return null;
  return {
    countryCode: country.code,
    countryName: country.name,
    articles,
    metrics: {
      viralScore: record.viralScore,
      publishers: record.signalBreakdown.verifiedPublisherCount,
      velocity: record.signalBreakdown.coverageVelocityScore,
      search: record.signalBreakdown.publicSearchSignalScore,
      trendKeyword: null,
    },
    previousHeadline: record.headline,
    storySlug: record.slug,
  };
}

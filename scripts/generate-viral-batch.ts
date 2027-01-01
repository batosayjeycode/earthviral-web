/**
 * EarthViral 3-hour AI batch generator (plan §7.2, Phase 3).
 *
 *   npm run update:viral                      # full run, writes static JSON
 *   npm run update:viral -- --dry-run         # fetch + cluster + score, print, write nothing
 *   npm run update:viral -- --provider none   # no AI calls (deterministic summaries)
 *
 * Flags:
 *   --provider gemini|openai|none   default: gemini if GEMINI_API_KEY, else openai if OPENAI_API_KEY, else none.
 *                          With the default and both keys, a failed Gemini call is retried with
 *                          OpenAI (e.g. once Gemini's free daily quota is used up); an explicit
 *                          --provider uses that provider only.
 *   --max-new <n>          new clusters per batch (default 60)
 *   --max-per-country <n>  new clusters per country per batch (default 8)
 *   --max-stories-per-country <n>  live (active) stories per country (default 10, env
 *                          MAX_STORIES_PER_COUNTRY; 0 = no cap). Only limits which new
 *                          stories are admitted; existing stories are never removed by it.
 *   --max-stored-stories <n>  stories kept on the site in total (default 2500, env
 *                          MAX_STORED_STORIES; 0 = no limit). Beyond it the stories with the
 *                          oldest coverage are removed and 301-redirect to their country page.
 *   --max-ai <n>           LLM calls per batch (default 80)
 *   --resummarize-fallback re-summarise kept stories that still have non-AI fallback text
 *                          (e.g. from runs without an API key); counts toward --max-ai
 *   --auto-resummarize <n> otherwise, retry up to n such stories per batch with AI calls left
 *                          over after new/updated stories (default 10, 0 = off)
 *   --ai-minutes <n>       AI time budget, in minutes from the end of the feed fetch (default 10, env
 *                          AI_TIME_BUDGET_MINUTES; 0 = none). Past it no AI call starts and calls
 *                          in flight are cancelled: updated stories keep their text, new ones get
 *                          non-AI text. Keeps a bad provider night under the CI job's timeout.
 *   --ai-concurrency <n>   parallel LLM calls (default 2, env AI_CONCURRENCY); keep low on free
 *                          tiers, which rate-limit per minute
 *   --failover-concurrency <n>  parallel LLM calls once Gemini's circuit breaker has opened and
 *                          every story goes to the failover provider (default 4, env
 *                          AI_FAILOVER_CONCURRENCY); its slower calls need more in flight
 *   --no-trends            skip Google Trends      --no-gdelt   skip GDELT
 *   --dry-run              don't write files
 *   --snapshot <file>      also save the batch's input articles + trend signals as JSON
 *                          (CI uploads it as an artifact so clustering can be replayed)
 *
 * Env: GEMINI_API_KEY, GEMINI_MODEL (default gemini-3.1-flash-lite), OPENAI_API_KEY, OPENAI_MODEL (default gpt-6-luna)
 *      SITE_ENV=staging  staging batch: fetches staging-only feeds too, and makes no AI calls
 *                        unless --provider is given explicitly (never inferred from keys)
 *
 * Publisher content policies (src/lib/publisherPolicy.ts) are enforced at ingestion,
 * summary input, story selection and publication — see the plan's Phase 4.
 */
import { applyReviewedSources, loadReviewedSources } from './lib/builders/reviewedSources.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { categoryBySlug } from '../src/lib/taxonomy.ts';
import { VAS } from '../src/lib/scoring.ts';
import { dynamicHubs } from '../src/lib/hubs.ts';
import { capSources, withListedFirstDetected } from '../src/lib/spread.ts';
import { publisherNames, withPublisherName } from './lib/intelligence/publisherNames.ts';
import { withoutOutletCounts } from './lib/intelligence/outletCounts.ts';
import { TitleEvidence } from './lib/intelligence/editorialChecks.ts';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';
import { resolveSiteEnvironment } from '../src/lib/environment.ts';
import {
  countOutlets,
  countedSources,
  hasDerivableCoverage,
  outletKey,
} from '../src/lib/publisherPolicy.ts';
import { COUNTRIES, COUNTRY_BY_CODE } from './lib/countries.ts';
import { mapLimit } from './lib/http.ts';
import { activeSources } from './lib/fetchers/rssSources.ts';
import {
  applyIngestionPolicy,
  cleanStoredStories,
  removeUnvettedSources,
} from './lib/policy/applyContentPolicy.ts';
import { isFeedOutlet, isVettedOutlet } from './lib/fetchers/vettedOutlets.ts';
import { summaryInput } from './lib/intelligence/summaryInput.ts';
import { fetchAllRss, type RawArticle } from './lib/fetchers/fetchRss.ts';
import { fetchGoogleTrends, type TrendSignal } from './lib/fetchers/fetchGoogleTrends.ts';
import { fetchGdelt } from './lib/fetchers/fetchGdelt.ts';
import { detectCountry } from './lib/intelligence/detectCountry.ts';
import {
  clusterArticles,
  genericStems,
  keepsStoryEvent,
  textOffSources,
  newArticleCount,
  newOutletCount,
  type ClusterArticle,
  type CountryArticle,
  type WorkingCluster,
} from './lib/intelligence/deduplicateAndCluster.ts';
import {
  askWithFailover,
  checkGroups,
  checkSources,
  describeFailover,
} from './lib/intelligence/verifySources.ts';
import {
  computeViralScore,
  searchQueryFor,
  usesSearchTerms,
  type ViralScore,
} from './lib/intelligence/computeViralScore.ts';
import {
  aiTimeUp,
  createSummarizer,
  setAiDeadline,
  setGroundingRetryBudget,
  setTitleEvidence,
  editorialIssues,
  removeTitles,
  isFallbackSummary,
  keepsStoredAiText,
  resolveFailover,
  resolveProvider,
  type AiFailure,
  aiCredentials,
  geminiBreakerOpen,
  geminiCheckModel,
  type AiFailureCategory,
  type SummaryOutput,
  requestModelJson,
  type JsonPrompt,
} from './lib/intelligence/generateAiSummaries.ts';
import { buildInternalLinks } from './lib/intelligence/buildInternalLinks.ts';
import {
  oneTrendOnlyPerKeyword,
  retireOldest,
  selectTopPerCountry,
  summaryQueue,
} from './lib/intelligence/selectStories.ts';
import { isDuplicate, mergeDuplicateStories } from './lib/intelligence/mergeDuplicates.ts';
import {
  duplicateCandidates,
  pairKey,
  pruneReviews,
  reviewDuplicates,
} from './lib/intelligence/duplicateReview.ts';
import { MAX_REFILES_PER_BATCH, refileMisfiled } from './lib/intelligence/refileStories.ts';
import {
  isRawForeignTitle,
  keepStoryNames,
  type TitleNameCheck,
} from './lib/intelligence/storyNames.ts';
import {
  generateDigestSummaries,
  loadDigestSummaries,
} from './lib/intelligence/generateDigestSummaries.ts';
import { slugify, truncate } from './lib/intelligence/text.ts';
import {
  generateFramingNotes,
  loadFramingNotes,
  writeFramingNotes,
} from './lib/intelligence/generateFramingNotes.ts';
import { countryEvidence, resolveAboutCountry } from './lib/intelligence/aboutCountry.ts';
import {
  aboutBackfillCandidates,
  evidenceArticles,
  recordSummaryInput,
  ABOUT_RULES_VERSION,
} from './lib/intelligence/aboutBackfill.ts';
import {
  loadMonthlyStats,
  updateMonthlyStats,
  writeMonthlyStats,
} from './lib/builders/monthlyStats.ts';
import { isEnglishStory } from '../src/lib/language.ts';
import {
  RETENTION_DAYS,
  ROOT,
  isActive,
  iso,
  loadBatchMeta,
  loadExistingClusters,
  loadCrossCountryReviews,
  loadDuplicateReviews,
  loadRetiredStories,
  loadUsUkHeadlines,
  livePagePaths,
  mergeRetired,
  removedHubPages,
  retiredDigestDays,
  nextScheduledBatch,
  writeCrossCountryReviews,
  writeDuplicateReviews,
  writeStaticJson,
  writeUsUkHeadlines,
} from './lib/builders/writeStaticJson.ts';
import { findUsUkCoverage, indexPool, updatePool } from '../src/lib/referenceCoverage.ts';
import { proposedCrossCountryPairs, useCrossCountryReviews } from '../src/lib/crossCountry.ts';
import {
  pruneCrossCountryReviews,
  reviewCrossCountry,
} from './lib/intelligence/crossCountryReview.ts';
import { REFERENCE_COUNTRIES, isReferenceOutlet } from '../src/lib/blindspots.ts';

// ── CLI ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};
const intOption = (name: string, fallback: number) => {
  const raw = option(name);
  const n = raw === undefined ? fallback : Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a non-negative integer`);
  return n;
};

const ENVIRONMENT = resolveSiteEnvironment(process.env.SITE_ENV);
const RSS_SOURCES = activeSources(ENVIRONMENT);

// Staging never infers an AI provider from whatever keys are present: AI is opt-in there.
// (No failover either: resolveFailover returns null for 'none' or an explicit --provider.)
const provider =
  ENVIRONMENT === 'staging' && !option('provider') ? 'none' : resolveProvider(option('provider'));
const OPTS = {
  provider,
  failover: resolveFailover(option('provider'), provider),
  dryRun: flag('dry-run'),
  snapshot: option('snapshot'),
  maxNew: intOption('max-new', 60),
  maxPerCountry: intOption('max-per-country', 8),
  maxStoriesPerCountry: intOption(
    'max-stories-per-country',
    process.env.MAX_STORIES_PER_COUNTRY?.trim()
      ? Number.parseInt(process.env.MAX_STORIES_PER_COUNTRY, 10)
      : VAS.maxStoriesPerCountry,
  ),
  maxStoredStories: intOption(
    'max-stored-stories',
    process.env.MAX_STORED_STORIES?.trim()
      ? Number.parseInt(process.env.MAX_STORED_STORIES, 10)
      : VAS.maxStoredStories,
  ),
  maxAi: intOption('max-ai', 80),
  /** Stored stories whose text matches none of their sources, rewritten per batch. */
  maxRealign: intOption('max-realign', 8),
  groundingRetries: intOption('grounding-retries', 10),
  resummarizeFallback: flag('resummarize-fallback'),
  autoResummarize: intOption('auto-resummarize', 10),
  /** AI-written daily digest intros per batch (new days and recent days whose top stories changed). */
  maxDigestAi: intOption('max-digest-ai', 4),
  /** AI calls for framing notes per batch (one per country, PLAN.md T2.1 step 2). */
  maxFramingAi: intOption('max-framing-ai', 12),
  aiMinutes: intOption(
    'ai-minutes',
    process.env.AI_TIME_BUDGET_MINUTES?.trim()
      ? Number.parseInt(process.env.AI_TIME_BUDGET_MINUTES, 10)
      : 10,
  ),
  aiConcurrency: Math.max(
    1,
    intOption(
      'ai-concurrency',
      process.env.AI_CONCURRENCY?.trim() ? Number.parseInt(process.env.AI_CONCURRENCY, 10) : 2,
    ),
  ),
  failoverConcurrency: Math.max(
    1,
    intOption(
      'failover-concurrency',
      process.env.AI_FAILOVER_CONCURRENCY?.trim()
        ? Number.parseInt(process.env.AI_FAILOVER_CONCURRENCY, 10)
        : 4,
    ),
  ),
  trends: !flag('no-trends'),
  gdelt: !flag('no-gdelt'),
};

/** GDELT is slow (rate-limited, sequential); query only the highest-priority markets. */
const GDELT_COUNTRIES = ['ID', 'US', 'GB', 'IN', 'AU', 'MY', 'SG', 'JP'];
const MAX_SOURCES_PER_CLUSTER = 30;
const HOUR = 3_600_000;

const log = (msg: string) => console.log(msg);

// ── Helpers ─────────────────────────────────────────────────────────────────

function assignCountries(articles: RawArticle[]): CountryArticle[] {
  const out: CountryArticle[] = [];
  for (const a of articles) {
    const code = detectCountry(a.title, a.snippet, a.homeCountry);
    if (!code || !COUNTRY_BY_CODE.has(code)) continue;
    out.push({
      countryCode: code,
      url: a.url,
      title: a.title,
      snippet: a.snippet,
      publishedAt: a.publishedAt,
      publisherName: a.publisherName,
      publisherDomain: a.publisherDomain,
    });
  }
  return out;
}

function uniqueSlug(base: string, taken: Set<string>): string {
  const root = slugify(base) || 'viral-story';
  let slug = root;
  for (let n = 2; taken.has(slug); n++) slug = `${root}-${n}`;
  taken.add(slug);
  return slug;
}

function sourcesOf(cluster: WorkingCluster): ViralClusterStaticRecord['sources'] {
  const oldestFirst = [...cluster.articles].sort(
    (a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt),
  );
  // The earliest article stays so "First reported by" remains true; the rest are the newest.
  return capSources(oldestFirst, MAX_SOURCES_PER_CLUSTER, outletKey).map((a) => ({
    publisherName: a.publisherName,
    publisherDomain: a.publisherDomain,
    articleTitle: a.title,
    articleUrl: a.url,
    publishedAt: a.publishedAt.replace(/\.\d{3}Z$/, 'Z'),
    // Kept so a later re-summary sees the same input, and summaries can be audited.
    ...(a.snippet.trim() ? { snippet: a.snippet.trim() } : {}),
  }));
}

function applyText(record: ViralClusterStaticRecord, summary: SummaryOutput) {
  const text = withoutOutletCounts(summary);
  const category = categoryBySlug(text.categorySlug)!;
  record.headline = truncate(text.headline, 110);
  record.seoTitle = truncate(text.seoTitle, 60);
  record.metaDescription = truncate(text.metaDescription, 158);
  record.aiSummaryBullets = text.aiSummaryBullets.slice(0, 3).map((b) => truncate(b, 260));
  record.aiContextParagraph = text.aiContextParagraph.trim();
  record.whyItIsViral = text.whyItIsViral.trim();
  record.categorySlug = category.slug;
  record.categoryName = category.name;
  const tags = new Map<string, { name: string; slug: string }>();
  for (const name of text.entityTags) {
    const slug = slugify(name, 6);
    if (slug && !tags.has(slug)) tags.set(slug, { name: name.trim(), slug });
  }
  record.entityTags = [...tags.values()].slice(0, 4);
}

/**
 * The stored outlet count is the stored source list's (countOutlets), so it matches every page
 * that shows the story; the Viral Score still counts all the coverage the batch has seen.
 */
function syncOutletCount(record: ViralClusterStaticRecord) {
  const outlets = countOutlets(record.sources);
  record.signalBreakdown.verifiedPublisherCount = outlets;
  record.signalBreakdown.confidenceLabel =
    outlets >= 3 ? 'Verified Multi-Source' : 'Emerging Coverage';
}

function applyScore(record: ViralClusterStaticRecord, score: ViralScore) {
  record.viralScore = score.viralScore;
  record.intensityTier = score.intensityTier;
  record.signalBreakdown = {
    verifiedPublisherCount: score.publishers,
    coverageVelocityScore: score.velocity,
    publicSearchSignalScore: score.search,
    confidenceLabel: score.publishers >= 3 ? 'Verified Multi-Source' : 'Emerging Coverage',
  };
}

// ── Main ────────────────────────────────────────────────────────────────────

/** Share of the AI time budget (from the end of the feed fetch) the same-event check may use. */
const SOURCE_CHECK_BUDGET_SHARE = 0.5;

async function main() {
  const started = Date.now();
  const now = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const batchId = `batch-${iso(now).slice(0, 16).replace(/[-T:]/g, '')}`;
  const summarizer = createSummarizer(OPTS.provider, OPTS.failover);
  setGroundingRetryBudget(OPTS.groundingRetries);
  // Cross-country matches count only with an AI "same" verdict (crossCountryReview.ts):
  // everything computed before this batch's review uses the stored verdicts.
  let crossCountryReviews = await loadCrossCountryReviews();
  useCrossCountryReviews(crossCountryReviews);

  log(
    `▶ EarthViral batch ${batchId}${OPTS.dryRun ? ' (dry run)' : ''} [${ENVIRONMENT} environment]`,
  );
  log(
    `  provider: ${summarizer.provider}${summarizer.model ? ` (${summarizer.model})` : ''}${
      summarizer.failover
        ? `, failover: ${summarizer.failover.provider} (${summarizer.failover.model})`
        : ''
    }${summarizer.provider === 'gemini' ? `, same-event check: gemini (${geminiCheckModel()})` : ''}${OPTS.aiMinutes > 0 ? `, AI time budget ${OPTS.aiMinutes} min` : ''}`,
  );
  if (summarizer.provider === 'none') {
    log(
      '  ! No GEMINI_API_KEY / OPENAI_API_KEY — summaries will be deterministic, not AI-written.',
    );
  }

  // 1. Previous state ────────────────────────────────────────────────────────
  const previousMeta = await loadBatchMeta();
  let existing = await loadExistingClusters();
  if (previousMeta?.isSeed) {
    log(`  previous data is the SAMPLE seed — discarding ${existing.length} sample clusters`);
    existing = [];
  }
  const reviewedSources = loadReviewedSources();
  {
    const { removed } = applyReviewedSources(existing, reviewedSources);
    if (removed.size)
      log(
        `  reviewed unrelated sources removed: ${[...removed].map(([p, n]) => `${p} −${n}`).join(', ')}`,
      );
  }
  // As published before this batch, so digest days that drop out can be redirected.
  const previousClusters = existing;
  const retentionCutoff = now.getTime() - RETENTION_DAYS * 24 * HOUR;
  const expired = existing.filter((c) => Date.parse(c.lastUpdatedBatchAt) < retentionCutoff);
  existing = existing.filter((c) => !expired.includes(c));
  // Publisher policies on stored data: removed publishers' sources are deleted, and stories
  // left without publishable coverage are withdrawn (→ 301 to their country page).
  const policy = cleanStoredStories(existing);
  existing = policy.kept;
  // Only our feeds and vetted outlets may be cited (vettedOutlets.ts).
  const beforeVetting = new Set(existing);
  const vetted = removeUnvettedSources(existing, isVettedOutlet);
  existing = vetted.kept;
  for (const c of existing) if (!beforeVetting.has(c)) syncOutletCount(c);
  const withdrawn = [...policy.unpublishable, ...vetted.unpublishable];
  if (policy.removedSources > 0 || policy.unpublishable.length > 0) {
    log(
      `  content policy: ${policy.removedSources} stored sources of removed publishers deleted; ${policy.unpublishable.length} stories withdrawn`,
    );
  }
  if (vetted.removedSources > 0 || vetted.unpublishable.length > 0) {
    log(
      `  vetted outlets: ${vetted.removedSources} stored sources of unvetted outlets deleted; ${vetted.unpublishable.length} stories withdrawn`,
    );
  }
  // Stories whose every source now files under another country move there (refileStories.ts).
  const feedHome = new Map(RSS_SOURCES.map((f) => [f.publisherDomain, f.homeCountry ?? null]));
  const refiled = refileMisfiled(existing, (domain) => feedHome.get(domain));
  existing = refiled.records;
  for (const m of refiled.moved)
    log(`  refiled: ${m.from.canonicalPath} → ${m.to.canonicalPath} (every source files there)`);
  if (refiled.held > 0)
    log(
      `  ⚠ refiling held: ${refiled.held} stories would move (cap ${MAX_REFILES_PER_BATCH}); review the country rule before raising it`,
    );
  log(
    `  existing clusters: ${existing.length} kept, ${expired.length} expired (> ${RETENTION_DAYS} days)`,
  );

  // 2. Signals ───────────────────────────────────────────────────────────────
  log('▶ Fetching signals…');
  const trendGeos = COUNTRIES.filter((c) => c.trendsGeo).map((c) => ({
    code: c.code,
    geo: c.trendsGeo!,
  }));
  const gdeltTargets = GDELT_COUNTRIES.map((code) => ({
    code,
    gdeltName: COUNTRY_BY_CODE.get(code)!
      .name.toLowerCase()
      .replace(/[^a-z]/g, ''),
  }));
  const [rss, trends, gdelt] = await Promise.all([
    fetchAllRss(RSS_SOURCES, now),
    OPTS.trends
      ? fetchGoogleTrends(trendGeos)
      : Promise.resolve({ signals: [] as TrendSignal[], failed: [] as string[] }),
    OPTS.gdelt
      ? fetchGdelt(gdeltTargets)
      : Promise.resolve({ articles: [] as RawArticle[], failed: [] as string[] }),
  ]);
  const feedsFailed = [...rss.failed, ...trends.failed, ...gdelt.failed];
  log(`  RSS: ${rss.articles.length} articles from ${rss.ok.length}/${RSS_SOURCES.length} feeds`);
  log(`  Google Trends: ${trends.signals.length} trending searches`);
  log(`  GDELT: ${gdelt.articles.length} articles${OPTS.gdelt ? '' : ' (skipped)'}`);
  for (const f of feedsFailed) log(`  ! ${f}`);

  // Publisher policies at ingestion (RSS and GDELT alike): removed publishers dropped,
  // descriptions blanked for headline-only publishers.
  // One name per outlet: GDELT names an article by its bare domain (publisherNames.ts).
  const names = publisherNames(existing.flatMap((c) => c.sources));
  let renamedSources = 0;
  for (const c of existing)
    c.sources = c.sources.map((s) => {
      const named = withPublisherName(s, names);
      if (named !== s) renamedSources++;
      return named;
    });
  if (renamedSources > 0)
    log(`  publisher names: ${renamedSources} stored sources renamed from their bare domain`);
  // GDELT returns any outlet it indexed: only vetted ones are kept (vettedOutlets.ts).
  const gdeltVetted = gdelt.articles.filter((a) => isVettedOutlet(a.publisherDomain));
  if (gdeltVetted.length < gdelt.articles.length)
    log(
      `  GDELT: ${gdelt.articles.length - gdeltVetted.length} articles from unvetted outlets dropped`,
    );
  const articles = assignCountries(
    applyIngestionPolicy([...rss.articles, ...gdeltVetted]).map((a) => withPublisherName(a, names)),
  );
  log(`  ${articles.length} articles attributed to a tracked country`);
  if (OPTS.snapshot) {
    // Raw inputs aren't otherwise kept (stories store only their own sources), so without
    // this a batch's clustering can't be reproduced.
    await mkdir(dirname(OPTS.snapshot), { recursive: true });
    await writeFile(
      OPTS.snapshot,
      JSON.stringify({
        batchId,
        generatedAt: iso(now),
        feedsFailed,
        trends: trends.signals,
        articles,
      }),
    );
    log(`  Snapshot: ${articles.length} articles → ${OPTS.snapshot}`);
  }

  // 3. Cluster + score ───────────────────────────────────────────────────────
  // The AI time budget starts here, once the feeds are in: the fetch alone takes ~4.3 min
  // (GDELT and slow feeds wait for their timeouts), and counted from the run's start it left the
  // same-event check ~40 s of its 5-minute share (on 2026-12-29 06:03 it was cut off and 30
  // articles went unchecked). The CI job's timeout allows for fetch + the full budget.
  const aiStarted = Date.now();
  setAiDeadline(OPTS.aiMinutes > 0 ? aiStarted + OPTS.aiMinutes * 60_000 : null);
  log('▶ Clustering & scoring…');
  const working = clusterArticles(articles, existing);
  const genericIn = genericStems(working);
  const scored = working.map((cluster) => ({
    cluster,
    score: computeViralScore(cluster, trends.signals, now),
  }));

  const fresh = scored
    .filter(
      ({ cluster, score }) =>
        !cluster.existing &&
        (score.publishers >= VAS.minPublishers || score.matchedTrend) &&
        // Never publish a story covered only by headline-only publishers.
        hasDerivableCoverage(cluster.articles) &&
        // A new story needs a report from one of our curated feeds' outlets, not GDELT alone.
        cluster.articles.some((a) => isFeedOutlet(a.publisherDomain)),
    )
    .sort((a, b) => b.score.viralScore - a.score.viralScore);
  // One trend-only (single outlet + Google Trends) new story per trend keyword and country.
  const trendOnly = oneTrendOnlyPerKeyword(fresh, VAS.minPublishers);
  for (const { cluster, score } of trendOnly.dropped)
    log(
      `  trend-only story held back: "${cluster.articles[0]?.title.slice(0, 80)}" (trend "${score.matchedTrend!.keyword}" already has one)`,
    );
  const perCountry = new Map<string, number>();
  const candidatesNew = trendOnly.kept
    .filter(({ cluster }) => {
      const n = perCountry.get(cluster.countryCode) ?? 0;
      if (n >= OPTS.maxPerCountry) return false;
      perCountry.set(cluster.countryCode, n + 1);
      return true;
    })
    .slice(0, OPTS.maxNew);

  // Admission: new candidates compete with each country's *active* stories on current score;
  // only the top N per country are admitted — decided before summarising so no AI call is
  // wasted. Existing stories are never dropped here: published URLs stay up as archive pages.
  const existingScored = scored.filter(({ cluster }) => cluster.existing);
  const { kept } = selectTopPerCountry(
    [
      ...existingScored
        .filter(({ cluster }) => isActive(cluster.existing!, now))
        .map((x) => ({ ...x, isExisting: true })),
      ...candidatesNew.map((x) => ({ ...x, isExisting: false })),
    ].map((x) => ({ ...x, countryCode: x.cluster.countryCode, viralScore: x.score.viralScore })),
    OPTS.maxStoriesPerCountry,
  );
  let selectedNew = kept.filter((x) => !x.isExisting);

  /** Stored stories whose every source passed the story check this batch. */
  const fullyChecked = new Set<WorkingCluster>();
  let sourceCheckRan = false;
  // Same-event check (verifySources.ts): an article the model doesn't confirm is about the
  // story's event is not attached. A new story's reports are checked against each other (the
  // event most of them report); a stored story's new articles against its headline and summary.
  if (summarizer.provider !== 'none') {
    // The check gets at most a share of the run's AI time budget, so the summaries always get
    // the rest: after ten hours of failed batches on 2026-12-27 the check's backlog (450
    // articles, 67 calls) used the whole budget and every new story went out on fallback text.
    // Checks it doesn't reach fail like any failed call: new articles are not attached (their
    // outlets' feeds offer them again next batch), stored sources are kept.
    if (OPTS.aiMinutes > 0)
      setAiDeadline(aiStarted + OPTS.aiMinutes * 60_000 * SOURCE_CHECK_BUDGET_SHARE);
    const primary = summarizer.provider;
    const backup = summarizer.failover?.provider;
    // On Gemini the check uses its own model, so it has its own daily quota (see geminiCheckModel).
    const checkCredentials =
      primary === 'gemini' ? { ...aiCredentials('gemini'), model: geminiCheckModel() } : undefined;
    const { ask, stats: failover } = askWithFailover(
      (prompt) => requestModelJson(primary, prompt, checkCredentials),
      backup ? (prompt) => requestModelJson(backup, prompt) : null,
    );
    const rejected = new Set<ClusterArticle>();
    const samples: string[] = [];
    sourceCheckRan = true;

    const groups = await checkGroups(
      selectedNew.map(({ cluster }) =>
        cluster.articles.map((a) => ({ title: a.title, publisherDomain: a.publisherDomain })),
      ),
      ask,
      OPTS.aiConcurrency,
    );
    selectedNew.forEach(({ cluster }, i) =>
      cluster.articles.forEach((a, k) => {
        if (groups.same[i]![k]) return;
        rejected.add(a);
        if (samples.length < 8) samples.push(`new story: "${a.title}"`);
      }),
    );

    // A story published after a group check gets every source checked against the headline
    // and summary it now has: the stronger test (see verifySources.ts).
    const toCheck = existingScored.flatMap(({ cluster }) => {
      const e = cluster.existing!;
      const story = `${e.headline}. ${(e.aiSummaryBullets ?? []).join(' ')}`;
      const all = e.sourcesChecked === 'group';
      if (all) fullyChecked.add(cluster);
      return cluster.articles
        .filter((a) => all || a.isNew)
        .map((article) => ({ cluster, article, story }));
    });
    const singles = await checkSources(
      toCheck.map((x) => ({
        story: x.story,
        title: x.article.title,
        publisherDomain: x.article.publisherDomain,
      })),
      ask,
      OPTS.aiConcurrency,
    );
    toCheck.forEach((x, i) => {
      if (singles.same[i]) return;
      if (!x.article.isNew) {
        // A stored source is only removed on an explicit "no"; a failed call keeps it and
        // the story is checked again next batch.
        if (singles.unchecked[i]) {
          fullyChecked.delete(x.cluster);
          return;
        }
        x.cluster.pruned++; // its text is rewritten from the sources that remain
      }
      rejected.add(x.article);
      if (samples.length < 8) samples.push(`"${x.article.title}" ✗ "${x.story.slice(0, 70)}"`);
    });

    for (const x of [...selectedNew, ...existingScored]) {
      const keep = x.cluster.articles.map((a) => !rejected.has(a));
      if (keep.every(Boolean)) continue;
      x.cluster.vectors = x.cluster.vectors.filter((_, i) => keep[i]);
      x.cluster.articles = x.cluster.articles.filter((_, i) => keep[i]);
      x.score = computeViralScore(x.cluster, trends.signals, now);
    }
    // A new story left below the publishing bar is not published.
    const before = selectedNew.length;
    selectedNew = selectedNew.filter(
      ({ cluster, score }) =>
        cluster.articles.length > 0 &&
        (score.publishers >= VAS.minPublishers || score.matchedTrend) &&
        hasDerivableCoverage(cluster.articles),
    );
    // Rejected articles can leave a story trend-only: the one-per-keyword limit applies again.
    selectedNew = oneTrendOnlyPerKeyword(selectedNew, VAS.minPublishers).kept;
    const st = [groups.stats, singles.stats];
    const sum = (k: keyof (typeof st)[0]) => st.reduce((n, x) => n + x[k], 0);
    log(
      `  same-event check: ${sum('checked')} articles, ${sum('rejected')} not attached (${sum('failed')} unchecked: call failed), ${sum('calls')} calls (${groups.stats.calls} group, ${singles.stats.calls} single), ${describeFailover(failover, backup ?? null)}; ${before - selectedNew.length} new stories fell below the publishing bar`,
    );
    for (const line of samples) log(`    not attached: ${line}`);
    if (aiTimeUp())
      log(
        `  ! same-event check stopped at its share of the AI time budget (${Math.round(SOURCE_CHECK_BUDGET_SHARE * 100)}%): the rest is left to the summaries`,
      );
    setAiDeadline(OPTS.aiMinutes > 0 ? aiStarted + OPTS.aiMinutes * 60_000 : null);
  } else {
    log('  same-event check: skipped (no AI provider)');
  }
  // Site size budget: new stories take their slots first; the stories with the oldest
  // coverage are retired (→ 301 to their country page) when over the limit.
  const budgetForExisting =
    OPTS.maxStoredStories > 0 ? OPTS.maxStoredStories - selectedNew.length : Infinity;
  const { kept: carriedAll, dropped: overBudget } = retireOldest(
    existingScored.map((x) => {
      // New coverage this batch makes a story current again.
      const lastUpdatedAt =
        newArticleCount(x.cluster) > 0 ? iso(now) : x.cluster.existing!.lastUpdatedBatchAt;
      return { ...x, lastUpdatedAt };
    }),
    budgetForExisting,
  );
  // A stored story whose publishable sources were all pruned (drift repair) is withdrawn too.
  const carried = carriedAll.filter(({ cluster }) => hasDerivableCoverage(cluster.articles));
  const lostCoverage = carriedAll.filter((x) => !carried.includes(x));
  const retiredNow = overBudget.map((x) => x.cluster.existing!);
  const updated = carried.filter(({ cluster }) => newArticleCount(cluster) > 0);
  log(
    `  ${working.length - existing.length} candidate new clusters → ${selectedNew.length} selected; ${updated.length} existing clusters received new coverage`,
  );
  log(
    `  live cap ${OPTS.maxStoriesPerCountry || 'off'} per country; site budget ${OPTS.maxStoredStories || 'off'} stories: ${retiredNow.length} oldest retired (→ 301 to country page)`,
  );

  // Stories whose stored sources had drifted onto other events were pruned while clustering;
  // their text describes the wrong event, so it is always rewritten.
  const repaired = carried.filter(({ cluster }) => cluster.pruned > 0);
  // Incident-date validation dropped reports of other, later incidents (see TIMELINE). The
  // text may have been written from them, so it is rewritten from the sources that remain,
  // checked against the URL's event like a drift repair. Keeping it left
  // /news/cn/residential-building-fire-in-shanxi-china/ describing a Fujian tunnel fire.
  const trimmed = carried.filter(
    ({ cluster }) => cluster.timelinePruned > 0 && cluster.pruned === 0,
  );
  // Safety net for text left behind by any other path: the headline matches none of the
  // story's sources while its URL does. Each story is tried once (realignedAt); a few per
  // batch, so the backlog can't crowd out new stories.
  const offSources = carried
    .filter(
      ({ cluster }) =>
        cluster.pruned === 0 &&
        cluster.timelinePruned === 0 &&
        !cluster.existing!.realignedAt &&
        !isFallbackSummary(cluster.existing!) &&
        textOffSources(
          cluster.existing!,
          cluster.articles.map((a) => `${a.title} ${a.snippet}`),
          genericIn(cluster.countryCode),
        ),
    )
    .slice(0, OPTS.maxRealign);
  // Rewritten from their sources and checked against the URL's event (keepsStoryEvent).
  const realign = [...trimmed, ...offSources];
  const fromSources = new Set([...repaired, ...realign].map((x) => x.cluster));
  const realignTried = new Set<WorkingCluster>();
  if (offSources.length > 0)
    log(
      `  text vs sources: ${offSources.length} stories whose headline matches none of their sources queued for a rewrite: ${offSources
        .slice(0, 5)
        .map((x) => x.cluster.existing!.canonicalPath)
        .join(', ')}`,
    );
  if (trimmed.length > 0)
    log(
      `  timeline check: ${trimmed.length} stories dropped ${trimmed.reduce((n, { cluster }) => n + cluster.timelinePruned, 0)} reports of other incidents`,
    );
  if (repaired.length > 0) {
    log(
      `  repaired ${repaired.length} drifted stories (${repaired.reduce((n, { cluster }) => n + cluster.pruned, 0)} unrelated sources pruned)`,
    );
  }

  // 4. Summarise (within the AI budget, highest scores first) ─────────────────
  // New and repaired clusters always need text; existing ones are re-summarised after ≥ 2 new
  // articles, or — with --resummarize-fallback and an AI provider — when they still have
  // non-AI text.
  // Kept stories still showing non-AI fallback text (an AI call failed or was over budget), or
  // AI text that came out in another language (noindex until rewritten in English).
  // --resummarize-fallback queues all of them; otherwise a few are retried every batch with
  // leftover AI calls (see summaryQueue).
  const fallbackKept = carried.filter(
    ({ cluster }) =>
      summarizer.provider !== 'none' &&
      newArticleCount(cluster) < 2 &&
      cluster.pruned === 0 &&
      (isFallbackSummary(cluster.existing!) ||
        !isEnglishStory(cluster.existing!) ||
        isRawForeignTitle(cluster.existing!)),
  );
  const { queue: needsText, retried } = summaryQueue(
    [
      ...selectedNew.map((x) => ({ ...x, isNew: true })),
      ...repaired.map((x) => ({ ...x, isNew: true })),
      // Kept on a failed call (isNew false): a false match must not end with template text.
      ...realign.map((x) => ({ ...x, isNew: false })),
      ...updated
        .filter(
          ({ cluster }) =>
            newArticleCount(cluster) >= 2 && cluster.pruned === 0 && !fromSources.has(cluster),
        )
        .map((x) => ({ ...x, isNew: false })),
    ],
    fallbackKept.map((x) => ({ ...x, isNew: false })),
    { all: OPTS.resummarizeFallback, auto: OPTS.autoResummarize },
  );
  if (OPTS.resummarizeFallback) {
    log(
      `  --resummarize-fallback: ${retried.length} kept stories with non-AI or non-English text queued`,
    );
  } else if (fallbackKept.length) {
    log(
      `  auto re-summarise: ${retried.length} of ${fallbackKept.length} stories with non-AI or non-English text queued (uses leftover budget)`,
    );
  }

  {
    const matched = needsText.filter((x) => x.score.matchedTrend);
    const usable = matched
      .map((x) => searchQueryFor(x.cluster, x.score.matchedTrend))
      .filter((q) => q !== null);
    log(
      `  ${matched.length} of ${needsText.length} stories match a Google Trends search; ${usable.length} usable as a title target${
        usable.length
          ? `: ${usable
              .slice(0, 6)
              .map((q) => `"${q}"`)
              .join(', ')}`
          : ''
      }`,
    );
  }
  // Titles a story's own sources leave out may still be backed by recent coverage of other
  // stories ("President Xi Jinping"): the last two weeks of stored and new articles.
  setTitleEvidence(
    new TitleEvidence(
      [
        ...existing.flatMap((c) =>
          countedSources(c.sources).map((s) => ({
            text: `${s.articleTitle} ${s.snippet ?? ''}`,
            outlet: outletKey(s),
            publishedAt: s.publishedAt,
          })),
        ),
        ...articles.map((a) => ({
          text: `${a.title} ${a.snippet}`,
          outlet: a.publisherDomain,
          publishedAt: a.publishedAt,
        })),
      ],
      now,
    ),
  );
  log(
    `▶ Summarising ${needsText.length} clusters (budget ${OPTS.maxAi} AI calls, ${OPTS.aiConcurrency} at a time)…`,
  );
  let aiCalls = 0;
  const aiFailures = new Map<AiFailureCategory, number>();
  const aiFailureSamples: AiFailure[] = [];
  // Summaries whose text named numbers or names absent from their input (see grounding.ts).
  const grounding = { flagged: 0, retried: 0, fixedByRetry: 0, dropped: 0, unresolved: 0 };
  const groundingSamples: Array<{ story: string; terms: string[] }> = [];
  // Contested figures and unsupported titles (editorialChecks.ts), for `npm run health`.
  const editorial = {
    flagged: 0,
    retried: 0,
    fixedByRetry: 0,
    titlesRemoved: 0,
    figuresCut: 0,
    unresolved: 0,
    storedTitlesRemoved: 0,
  };
  const editorialItems: Array<{
    cluster?: WorkingCluster;
    story?: string;
    kind: 'figure' | 'title';
    detail: string;
    outcome: string;
  }> = [];
  // AI drafts that came back in another language: rewritten in English, or rejected.
  const language = { fixed: 0, rejected: 0 };
  const texts = new Map<WorkingCluster, SummaryOutput>();
  let keptAiText = 0;
  const eventGuarded: string[] = []; // stories whose AI call failed but kept their stored AI text
  let outOfTime = 0; // stories left without an AI call once the AI time budget ran out
  // Calls the primary provider failed and the failover provider retried, by the primary's
  // failure category, and how many of those the failover provider wrote.
  const failover = { tried: 0, written: 0, reasons: new Map<string, number>() };
  const countFailover = (f: { from: AiFailure; ok: boolean }) => {
    failover.tried++;
    if (f.ok) failover.written++;
    failover.reasons.set(f.from.category, (failover.reasons.get(f.from.category) ?? 0) + 1);
  };
  const titleNames: Record<TitleNameCheck, number> = {
    kept: 0,
    headline: 0,
    previous: 0,
    missing: 0,
    'no-anchor': 0,
  };
  // On a Gemini outage every story goes to the slower failover provider: widen the pool.
  let widened = false;
  const concurrency = () => {
    if (!summarizer.failover || !geminiBreakerOpen(summarizer.model ?? undefined))
      return OPTS.aiConcurrency;
    if (!widened) {
      widened = true;
      console.log(`  ⇉ failover only: ${OPTS.failoverConcurrency} AI calls at a time`);
    }
    return Math.max(OPTS.aiConcurrency, OPTS.failoverConcurrency);
  };
  await mapLimit(needsText, concurrency, async (item, i) => {
    const timeUp = summarizer.provider !== 'none' && aiTimeUp();
    if (timeUp) outOfTime++;
    const withinBudget = summarizer.provider !== 'none' && i < OPTS.maxAi && !timeUp;
    if (!withinBudget && !item.isNew) return; // keep the existing text
    const input = summaryInput(item.cluster, item.score);
    if (!withinBudget) {
      texts.set(item.cluster, (await createSummarizer('none').summarize(input)).output);
      return;
    }
    aiCalls++;
    if (realign.some((x) => x.cluster === item.cluster)) realignTried.add(item.cluster);
    const result = await summarizer.summarize(input);
    const existing = item.cluster.existing;
    // On a failed call an updated story keeps its AI text; sources and scores still update,
    // and the text is retried when more coverage arrives.
    const keepText = keepsStoredAiText({ isNew: item.isNew, existing }, result.output);
    if (result.failover) {
      countFailover(result.failover);
      if (result.failover.ok)
        log(
          `  ↪ ${summarizer.provider} failed (${item.cluster.countryCode}) [${result.failover.from.category}]: ${result.failover.from.detail} — written by ${summarizer.failover!.provider}`,
        );
    }
    if (result.language) {
      language[result.language]++;
      log(
        `  ⚐ non-English draft (${item.cluster.existing?.canonicalPath ?? item.cluster.countryCode}) — ${result.language === 'fixed' ? 'rewritten in English' : 'rejected'}`,
      );
    }
    if (result.grounding) {
      const g = result.grounding;
      grounding.flagged++;
      if (g.retried) grounding.retried++;
      if (g.remaining.length === 0) grounding.fixedByRetry++;
      grounding.dropped += g.dropped;
      if (g.unresolved.length > 0) grounding.unresolved++;
      const story = item.cluster.existing?.canonicalPath ?? item.cluster.countryCode;
      if (groundingSamples.length < 5) groundingSamples.push({ story, terms: g.flagged });
      log(
        `  ⚑ unsupported terms (${story}): ${g.flagged.join(', ')} — ${g.remaining.length === 0 ? 'fixed by retry' : `${g.dropped} sentence(s)/bullet(s) cut${g.unresolved.length ? `, kept: ${g.unresolved.join(', ')}` : ''}`}`,
      );
    }
    if (result.editorial) {
      const e = result.editorial;
      editorial.flagged++;
      if (e.retried) editorial.retried++;
      if (e.remaining.figures.length + e.remaining.titles.length === 0) editorial.fixedByRetry++;
      editorial.titlesRemoved += e.remaining.titles.length;
      editorial.figuresCut += e.remaining.figures.length - e.unresolved.length;
      editorial.unresolved += e.unresolved.length;
      const outcome = (fixed: boolean, rest: string) => (fixed ? 'fixed by retry' : rest);
      const found = [
        ...e.figures.map((f) => ({
          kind: 'figure' as const,
          detail: `${f.figure} ${f.kind} (only ${f.supportedBy[0] ?? 'no outlet'}; others: ${f.others.map((o) => `${o.figure}×${o.outlets.length}`).join(', ')})`,
          outcome: outcome(
            !e.remaining.figures.some((r) => r.figure === f.figure && r.kind === f.kind),
            e.unresolved.some((r) => r.figure === f.figure) ? 'unresolved' : 'sentence cut',
          ),
        })),
        ...e.titles.map((t) => ({
          kind: 'title' as const,
          detail: t.phrase,
          outcome: outcome(!e.remaining.titles.some((r) => r.phrase === t.phrase), 'title removed'),
        })),
      ];
      editorialItems.push(...found.map((f) => ({ ...f, cluster: item.cluster })));
      log(
        `  ⚖ editorial (${item.cluster.existing?.canonicalPath ?? item.cluster.countryCode}): ${found.map((f) => `${f.detail} — ${f.outcome}`).join('; ')}`,
      );
    }
    if (result.error) {
      const { category, detail } = result.error;
      aiFailures.set(category, (aiFailures.get(category) ?? 0) + 1);
      if (aiFailureSamples.length < 5) aiFailureSamples.push(result.error);
      log(
        `  ! AI summary failed (${item.cluster.countryCode}) [${category}]: ${detail} — ${keepText ? 'keeping the stored AI text' : 'using fallback'}`,
      );
    }
    if (keepText) {
      keptAiText++;
      return;
    }
    if (existing && !result.error && !isFallbackSummary(result.output)) {
      // An update must not drop the names the story's URL was published under.
      // Fallback text's title is an outlet's raw headline, often in another language: not a
      // title to keep names from (the new title then only has to name the slug's anchors).
      const kept = keepStoryNames(result.output, {
        slug: existing.slug,
        seoTitle:
          isFallbackSummary(existing) || isRawForeignTitle(existing) ? '' : existing.seoTitle,
        entityTags: existing.entityTags.map((t) => t.name),
      });
      titleNames[kept.check]++;
      if (kept.check !== 'kept' && kept.check !== 'no-anchor')
        log(
          `  title names (${existing.slug}) [${kept.check}]: "${result.output.seoTitle}" → "${kept.output.seoTitle}" (anchors: ${kept.anchors.join(', ')})`,
        );
      // The URL is fixed to the published event: a rewrite about another event (most new
      // sources joined from elsewhere, or the model followed them) keeps the stored text.
      if (
        !keepsStoryEvent(existing, kept.output, {
          repaired: fromSources.has(item.cluster),
          isGeneric: genericIn(existing.countryCode),
        })
      ) {
        eventGuarded.push(`${existing.canonicalPath}: "${kept.output.headline}"`);
        return;
      }
      texts.set(item.cluster, kept.output);
      return;
    }
    texts.set(item.cluster, result.output);
  });
  if (keptAiText)
    log(`  ${keptAiText} updated stories kept their stored AI text after a failed AI call`);
  if (eventGuarded.length) {
    log(
      `  ${eventGuarded.length} updated stories kept their text: the rewrite was about another event`,
    );
    for (const line of eventGuarded.slice(0, 10)) log(`    ${line}`);
  }
  if (outOfTime)
    log(
      `  ! AI time budget (${OPTS.aiMinutes} min) used up: ${outOfTime} stories left without an AI call (updated ones keep their text)`,
    );
  // Trending searches targeted in titles, and how many AI titles actually used them.
  const targeted = needsText
    .map((item) => ({ item, query: searchQueryFor(item.cluster, item.score.matchedTrend) }))
    .filter((x): x is typeof x & { query: string } => x.query !== null)
    .map(({ item, query }) => ({ item, query, out: texts.get(item.cluster) }))
    .filter(({ out }) => out && !isFallbackSummary(out));
  const trendTitles = {
    targeted: targeted.length,
    inTitle: targeted.filter(({ item, query, out }) =>
      usesSearchTerms(out!.seoTitle, query, item.cluster.countryCode),
    ).length,
  };
  if (trendTitles.targeted) {
    log(`  trending searches in titles: ${trendTitles.inTitle}/${trendTitles.targeted}`);
    for (const { query, out } of targeted.slice(0, 5)) log(`    "${query}" → ${out!.seoTitle}`);
  }

  // 5. Build records ─────────────────────────────────────────────────────────
  // Retired slugs stay reserved: a redirect for an old URL must never shadow a new story.
  const previousRetired = previousMeta?.isSeed ? [] : await loadRetiredStories();
  const takenSlugs = new Set([
    ...existing.map((c) => c.slug),
    ...withdrawn.map((c) => c.slug),
    ...previousRetired
      .filter((r) => r.path.startsWith('/news/'))
      .map((r) => r.path.split('/').filter(Boolean).at(-1)!),
  ]);
  let records: ViralClusterStaticRecord[] = [];
  const newRecords = new Set<ViralClusterStaticRecord>();
  const aboutStats = {
    proposed: 0,
    kept: { foreign: 0, world: 0, tie: 0 },
    rejected: {} as Partial<Record<string, number>>,
    /** Rejected proposals with the coverage counts behind them, to audit the rule by hand. */
    rejectedSamples: [] as string[],
  };
  const aboutSamples: string[] = [];
  // Story country vs publisher country (T2.4): the AI's answer, kept only when the coverage
  // supports it (aboutCountry.ts).
  const decideAbout = (
    record: ViralClusterStaticRecord,
    text: SummaryOutput,
    articles: ReadonlyArray<{ title: string; snippet?: string }>,
    home: string,
  ) => {
    const about = resolveAboutCountry(text.aboutCountry, home, articles);
    if (about.reason === 'missing' || about.reason === 'home') return;
    aboutStats.proposed++;
    if (about.about) {
      record.aboutCountry = about.about;
      aboutStats.kept[about.reason as 'foreign' | 'world' | 'tie']++;
      if (aboutSamples.length < 8)
        aboutSamples.push(`${record.canonicalPath} → ${about.about}: ${record.headline}`);
    } else {
      aboutStats.rejected[about.reason] = (aboutStats.rejected[about.reason] ?? 0) + 1;
      if (aboutStats.rejectedSamples.length < 10) {
        const counts = [...countryEvidence(articles)].map(([c, n]) => `${c}×${n}`).join(' ');
        aboutStats.rejectedSamples.push(
          `${record.canonicalPath} AI ${text.aboutCountry} (${about.reason}; ${articles.length} articles: ${counts || 'no country named'})`,
        );
      }
    }
  };

  // "Rising now" counts outlets with new reports since the previous batch (src/lib/rising.ts).
  // Counted from what this batch first saw, not from publishedAt: feeds often list a report
  // hours after its stated publish time, so a time window would miss it.
  const risingSince = previousMeta && !previousMeta.isSeed ? previousMeta.generatedAt : null;
  let countsRemoved = 0;
  const pathOf = new Map<WorkingCluster, string>();
  /**
   * Editorial checks on stored text the batch does not rewrite: unsupported titles are
   * removed (the name stays, so nothing becomes wrong); contested figures need a rewrite, so
   * they are listed for review (`npm run health`) and fixed when the story's text is next
   * rewritten.
   */
  const checkStoredText = (record: ViralClusterStaticRecord) => {
    const input = {
      countryCode: record.countryCode,
      countryName: record.countryName,
      articles: countedSources(record.sources).map((s) => ({
        publisherName: s.publisherName,
        publisherDomain: s.publisherDomain,
        title: s.articleTitle,
        snippet: s.snippet ?? '',
        publishedAt: s.publishedAt,
      })),
      metrics: { viralScore: 0, publishers: 0, velocity: 0, search: 0, trendKeyword: null },
    };
    const issues = editorialIssues(record as unknown as SummaryOutput, input);
    if (issues.titles.length) {
      Object.assign(record, removeTitles(record as unknown as SummaryOutput, issues.titles));
      editorial.storedTitlesRemoved += issues.titles.length;
    }
    for (const t of issues.titles)
      editorialItems.push({
        story: record.canonicalPath,
        kind: 'title',
        detail: t.phrase,
        outcome: 'title removed (stored text)',
      });
    for (const f of issues.figures)
      editorialItems.push({
        story: record.canonicalPath,
        kind: 'figure',
        detail: `${f.figure} ${f.kind} (only ${f.supportedBy[0] ?? 'no outlet'}; others: ${f.others.map((o) => `${o.figure}×${o.outlets.length}`).join(', ')})`,
        outcome: 'review (stored text)',
      });
  };
  for (const { cluster, score } of carried) {
    const record: ViralClusterStaticRecord = structuredClone(cluster.existing!);
    delete record.rising; // only ever describes the latest batch
    if (fullyChecked.has(cluster)) record.sourcesChecked = 'story';
    applyScore(record, score);
    if (cluster.pruned > 0 || cluster.timelinePruned > 0) record.sources = sourcesOf(cluster);
    if (newArticleCount(cluster) > 0) {
      record.sources = sourcesOf(cluster);
      record.lastUpdatedBatchAt = iso(now);
      // A headline-only publisher's new link isn't an outlet: no "rising" from that alone.
      const newOutlets = newOutletCount(cluster);
      if (risingSince && newOutlets > 0) record.rising = { newOutlets, since: risingSince };
    }
    if (realignTried.has(cluster)) record.realignedAt = iso(now);
    const text = texts.get(cluster);
    if (text) {
      applyText(record, text); // slug + URL are never changed for existing stories
      // Stories from before T2.4 (and any the stricter rules turned down) get their country
      // decided the first time new text is written. Only ever set, never cleared, so a story
      // moves to "foreign news" at most once.
      if (!record.aboutCountry) decideAbout(record, text, cluster.articles, cluster.countryCode);
    } else {
      // Stored text written before counts were kept out of it (outletCounts.ts).
      const cleaned = withoutOutletCounts(record);
      if (cleaned !== record) {
        Object.assign(record, cleaned);
        countsRemoved++;
      }
      if (!isFallbackSummary(record)) checkStoredText(record);
    }
    syncOutletCount(record);
    pathOf.set(cluster, record.canonicalPath);
    records.push(record);
  }

  if (countsRemoved > 0)
    log(`  outlet counts: removed from ${countsRemoved} stored summaries (outletCounts.ts)`);
  if (editorial.storedTitlesRemoved > 0 || editorialItems.some((i) => i.story))
    log(
      `  editorial (stored text): ${editorial.storedTitlesRemoved} unsupported titles removed; ${editorialItems.filter((i) => i.outcome === 'review (stored text)').length} contested figures to review`,
    );
  for (const { cluster, score } of selectedNew) {
    const country = COUNTRY_BY_CODE.get(cluster.countryCode)!;
    const text = texts.get(cluster)!;
    const slug = uniqueSlug(text.slug || text.headline, takenSlugs);
    const firstDetectedAt = cluster.articles.map((a) => a.publishedAt).sort()[0]!;
    const cc = country.code.toLowerCase();
    const record = {
      id: `${cc}-${firstDetectedAt.slice(0, 10).replaceAll('-', '')}-${slug}`,
      slug,
      canonicalPath: `/news/${cc}/${slug}/`,
      countryCode: country.code,
      countryName: country.name,
      countrySlug: country.slug,
      region: country.region,
      firstDetectedAt: firstDetectedAt.replace(/\.\d{3}Z$/, 'Z'),
      lastUpdatedBatchAt: iso(now),
      sources: sourcesOf(cluster),
      relatedInCountrySlugs: [],
      relatedInCategorySlugs: [],
      ...(sourceCheckRan ? { sourcesChecked: 'group' as const } : {}),
    } as unknown as ViralClusterStaticRecord;
    applyText(record, text);
    applyScore(record, score);
    syncOutletCount(record);
    pathOf.set(cluster, record.canonicalPath);
    // Decided once, from the first summary: the stored value is kept on later updates, so a
    // story never moves between its home country and "foreign news" from batch to batch.
    decideAbout(record, text, cluster.articles, country.code);
    records.push(record);
    newRecords.add(record);
  }
  if (aboutStats.proposed) {
    log(
      `  story country (T2.4): ${aboutStats.proposed} proposed another country; kept ${aboutStats.kept.foreign} foreign + ${aboutStats.kept.world} world + ${aboutStats.kept.tie} tie→world, rejected ${JSON.stringify(aboutStats.rejected)}`,
    );
    for (const line of aboutSamples) log(`    ${line}`);
    for (const line of aboutStats.rejectedSamples) log(`    rejected: ${line}`);
  }

  // Same event, two stories: the AI-written headlines of separately clustered reports come
  // out near-identical, so duplicates are merged here (see mergeDuplicates.ts). Published
  // duplicates redirect to the story that absorbed them.
  // Keyword rules miss duplicates worded differently or reported in another language, so the
  // AI judges loose candidate pairs too (duplicateReview.ts). Verdicts are kept: a pair is
  // judged once, and the data-quality check reports only pairs never settled.
  let duplicateReviews = pruneReviews(
    await loadDuplicateReviews(),
    new Set(records.map((r) => r.canonicalPath)),
    now,
  );
  let aiDuplicates = new Set<string>();
  if (summarizer.provider !== 'none') {
    if (aiTimeUp())
      log(
        '  duplicate review: skipped (AI time budget used up); its pairs wait for the next batch',
      );
    else {
      const primary = summarizer.provider;
      const backup = summarizer.failover?.provider;
      const checkCredentials =
        primary === 'gemini'
          ? { ...aiCredentials('gemini'), model: geminiCheckModel() }
          : undefined;
      const review = await reviewDuplicates(
        duplicateCandidates(records, now),
        duplicateReviews,
        now,
        {
          ask: (prompt) => requestModelJson(primary, prompt, checkCredentials),
          // Merging two published stories retires a URL: the other provider must agree.
          confirm: backup ? (prompt) => requestModelJson(backup, prompt) : null,
          isNew: (r) => newRecords.has(r),
          stop: aiTimeUp,
        },
      );
      duplicateReviews = review.reviews;
      aiDuplicates = review.merge;
      const st = review.stats;
      log(
        `  duplicate review: ${st.candidates} candidate pairs (${st.known} judged before), ${st.judged} judged now in ${st.calls} calls: ${st.same} same event, ${st.disputed} disputed (judges disagree), ${st.different} different; ${st.unjudged} left for the next batch`,
      );
    }
  }
  const merged = mergeDuplicateStories(
    records,
    (r) => newRecords.has(r),
    {},
    (a, b) => isDuplicate(a, b) || aiDuplicates.has(pairKey(a, b)),
  );
  records = merged.records;
  const mergedAway = merged.merges.filter((m) => m.retired);
  if (merged.merges.length > 0) {
    log(
      `  merged ${merged.merges.length} duplicate stories (${merged.merges.length - mergedAway.length} new, ${mergedAway.length} published → 301 to the surviving story)`,
    );
    for (const m of merged.merges) log(`    ${m.from.canonicalPath} → ${m.into.canonicalPath}`);
  }

  // A reviewed removal still in a feed can join its story again this batch: drop it before
  // writing, so it is never saved back.
  applyReviewedSources(records, reviewedSources);

  // Every source change is done: date each story by the earliest report it still lists.
  let redated = 0;
  for (const r of records) {
    const { firstDetectedAt } = withListedFirstDetected(r);
    if (firstDetectedAt === r.firstDetectedAt) continue;
    r.firstDetectedAt = firstDetectedAt.replace(/\.\d{3}Z$/, 'Z');
    redated++;
  }
  if (redated) log(`  first detected: ${redated} stories re-dated to their earliest listed report`);

  // Story country backfill (T2.4): live stories whose text was not rewritten this batch are
  // never decided above. Ask the AI about a few of them, once each; only the answer is used.
  const backfill = { asked: 0, labelled: 0, failed: 0 };
  if (summarizer.provider !== 'none' && !aiTimeUp()) {
    const candidates = aboutBackfillCandidates(
      records.filter((r) => !newRecords.has(r)),
      iso(now),
    );
    await mapLimit(candidates, OPTS.aiConcurrency, async (record) => {
      const input = recordSummaryInput(record);
      if (!input || aiTimeUp()) return;
      aiCalls++;
      backfill.asked++;
      const result = await summarizer.summarize(input);
      if (result.error || isFallbackSummary(result.output)) {
        backfill.failed++; // asked again next batch
        return;
      }
      record.aboutCheckedAt = iso(now);
      record.aboutCheckedRules = ABOUT_RULES_VERSION;
      decideAbout(record, result.output, evidenceArticles(record), record.countryCode);
      if (record.aboutCountry) backfill.labelled++;
    });
    if (backfill.asked)
      log(
        `  story country backfill: asked ${backfill.asked}, labelled ${backfill.labelled}${backfill.failed ? `, ${backfill.failed} failed (retried next batch)` : ''}`,
      );
  }

  // 6. Link graph + write ────────────────────────────────────────────────────
  buildInternalLinks(records, now);
  const retiredDigests = retiredDigestDays(previousClusters, records, iso(now));
  if (retiredDigests.length)
    log(
      `  ${retiredDigests.length} daily digest day(s) dropped out → 301 to /digest/: ${retiredDigests.map((r) => r.path).join(', ')}`,
    );
  const retiredHubs = removedHubPages(previousClusters, records, iso(now));
  if (retiredHubs.length)
    log(
      `  ${retiredHubs.length} hub page(s) dropped out → 301 to the nearest live hub: ${retiredHubs
        .slice(0, 10)
        .map((r) => r.path)
        .join(', ')}${retiredHubs.length > 10 ? ', …' : ''}`,
    );
  const livePaths = livePagePaths(records);
  const retired = mergeRetired(
    previousRetired,
    // Stories over the site size budget, past the retention window or withdrawn by a
    // publisher content policy redirect to their country page; merged duplicates redirect
    // to the surviving story.
    [
      ...[
        ...retiredNow,
        ...expired,
        ...withdrawn,
        ...lostCoverage.map((x) => x.cluster.existing!),
      ].map((c) => ({
        path: c.canonicalPath,
        redirectTo: `/country/${c.countrySlug}/`,
        retiredAt: iso(now),
      })),
      ...mergedAway.map((m) => ({
        path: m.from.canonicalPath,
        redirectTo: m.into.canonicalPath,
        retiredAt: iso(now),
      })),
      // Refiled stories keep their slug under the right country.
      ...refiled.moved.map((m) => ({
        path: m.from.canonicalPath,
        redirectTo: m.to.canonicalPath,
        retiredAt: iso(now),
      })),
      ...retiredDigests,
      ...retiredHubs,
    ],
    livePaths,
    now,
    new Set(dynamicHubs(records).keys()),
  );
  // Cross-country matches of the final story set: the rules propose, the AI judges each new
  // pair once. Before the framing notes, digests and stats archive, which use the matches.
  crossCountryReviews = pruneCrossCountryReviews(
    crossCountryReviews,
    new Set(records.map((r) => r.canonicalPath)),
  );
  if (summarizer.provider !== 'none') {
    const primary = summarizer.provider;
    const backup = summarizer.failover?.provider;
    const checkCredentials =
      primary === 'gemini' ? { ...aiCredentials('gemini'), model: geminiCheckModel() } : undefined;
    const review = await reviewCrossCountry(
      proposedCrossCountryPairs(records),
      crossCountryReviews,
      now,
      {
        judges: [
          (prompt) => requestModelJson(primary, prompt, checkCredentials),
          ...(backup ? [(prompt: JsonPrompt) => requestModelJson(backup, prompt)] : []),
        ],
        stop: aiTimeUp,
      },
    );
    crossCountryReviews = review.reviews;
    const st = review.stats;
    log(
      `  cross-country review: ${st.proposed} proposed matches (${st.known} judged before), ${st.same + st.different + st.disputed} judged now in ${st.calls} calls: ${st.same} same event (both judges), ${st.disputed} disputed, ${st.different} different; ${st.unjudged} hidden until judged`,
    );
  }
  useCrossCountryReviews(crossCountryReviews);
  // Daily digest intros, from the final story set (after merges and retention).
  log(`▶ Daily digest summaries (up to ${OPTS.maxDigestAi} AI calls)…`);
  const digest = await generateDigestSummaries({
    clusters: records,
    previous: previousMeta?.isSeed ? [] : await loadDigestSummaries(ROOT),
    provider: summarizer.provider,
    failover: OPTS.failover,
    now,
    maxCalls: aiTimeUp() ? 0 : OPTS.maxDigestAi,
    concurrency: OPTS.aiConcurrency,
    log,
  });
  aiCalls += digest.stats.written + digest.stats.failed;
  digest.failovers.forEach(countFailover);
  for (const f of digest.failures) {
    aiFailures.set(f.category, (aiFailures.get(f.category) ?? 0) + 1);
    if (aiFailureSamples.length < 5) aiFailureSamples.push(f);
  }
  log(
    `  digest summaries: ${digest.stats.written} written, ${digest.stats.kept} kept, ${digest.stats.pending} waiting`,
  );
  // Framing notes: how each country's headlines cover a multi-country event.
  log(`▶ Framing notes (up to ${OPTS.maxFramingAi} AI calls)…`);
  const framing = await generateFramingNotes({
    clusters: records,
    previous: await loadFramingNotes(ROOT),
    provider: summarizer.provider,
    failover: OPTS.failover,
    now,
    maxCalls: aiTimeUp() ? 0 : OPTS.maxFramingAi,
    concurrency: OPTS.aiConcurrency,
    log,
  });
  aiCalls += framing.stats.calls;
  framing.failovers.forEach(countFailover);
  for (const f of framing.failures) {
    aiFailures.set(f.category, (aiFailures.get(f.category) ?? 0) + 1);
    if (aiFailureSamples.length < 5) aiFailureSamples.push(f);
  }
  for (const r of framing.rejected.slice(0, 5))
    log(`    framing note dropped (${r.storyId}) [${r.reason}${r.detail ? `: ${r.detail}` : ''}]`);
  log(
    `  framing notes: ${framing.stats.events} events, ${framing.stats.written} written, ${framing.stats.kept} kept, ${framing.stats.pending} waiting${framing.stats.retried ? `, ${framing.stats.retried} retried` : ''}`,
  );

  const aiFailureCount = [...aiFailures.values()].reduce((a, b) => a + b, 0);
  const aiFailureSummary = [...aiFailures.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([category, n]) => `${category} ${n}`)
    .join(', ');

  // Global Blindspots: US and UK headlines of the last few days, and the stories they cover
  // (src/lib/referenceCoverage.ts). A story's match is kept for its lifetime.
  const usUkPool = updatePool(
    await loadUsUkHeadlines(),
    // Every fetched one, including reports on countries EarthViral doesn't track.
    [...rss.articles, ...gdeltVetted]
      .filter((a) => isReferenceOutlet(a.publisherDomain))
      .map((a) => ({
        title: a.title,
        url: a.url,
        publisherDomain: a.publisherDomain,
        publishedAt: a.publishedAt.replace(/\.\d{3}Z$/, 'Z'),
      })),
    iso(now),
  );
  const poolIndex = indexPool(usUkPool, records);
  let usUkMatched = 0;
  for (const r of records) {
    if (r.usUkCoverage || REFERENCE_COUNTRIES.includes(r.countryCode)) continue;
    const match = findUsUkCoverage(r, poolIndex);
    if (match) {
      r.usUkCoverage = match;
      if (++usUkMatched <= 30)
        log(`    US/UK match: ${r.canonicalPath} ← ${match.publisherDomain}: ${match.title}`);
    }
  }
  log(`  US/UK headlines: ${usUkPool.length} in the pool; ${usUkMatched} stories newly matched`);

  const result = await writeStaticJson(
    {
      clusters: records,
      retired,
      batchId,
      generatedAt: now,
      nextUpdateAt: nextScheduledBatch(now),
      isSeed: false,
      digestSummaries: digest.summaries,
      pipeline: {
        provider: summarizer.model
          ? `${summarizer.provider}:${summarizer.model}`
          : summarizer.provider,
        feedsOk: rss.ok.length,
        feedsFailed,
        articlesFetched: rss.articles.length + gdelt.articles.length,
        newClusters: selectedNew.length - (merged.merges.length - mergedAway.length),
        updatedClusters: updated.length,
        retiredClusters: retiredNow.length,
        ...(merged.merges.length ? { mergedDuplicates: merged.merges.length } : {}),
        aiCalls,
        fallbackSummaries: records.filter(isFallbackSummary).length,
        nonEnglishStories: records.filter((r) => !isFallbackSummary(r) && !isEnglishStory(r))
          .length,
        ...(language.fixed + language.rejected ? { language } : {}),
        ...(trendTitles.targeted ? { trendTitles } : {}),
        titleNames,
        digestSummaries: digest.stats,
        ...(aboutStats.proposed ? { aboutCountry: aboutStats } : {}),
        ...(backfill.asked ? { aboutBackfill: backfill } : {}),
        ...(framing.stats.events ? { framingNotes: framing.stats } : {}),
        ...(aiFailureCount ? { aiFailures: Object.fromEntries(aiFailures), aiFailureSamples } : {}),
        ...(failover.tried && summarizer.failover
          ? {
              failover: {
                provider: `${summarizer.failover.provider}:${summarizer.failover.model}`,
                tried: failover.tried,
                written: failover.written,
                reasons: Object.fromEntries(failover.reasons),
              },
            }
          : {}),
        ...(grounding.flagged ? { grounding: { ...grounding, samples: groundingSamples } } : {}),
        ...(countsRemoved || renamedSources
          ? {
              textCleanup: {
                outletCountsRemoved: countsRemoved,
                publisherNamesFixed: renamedSources,
              },
            }
          : {}),
        ...(editorial.flagged || editorialItems.length
          ? {
              editorial: {
                ...editorial,
                // For review in `npm run health`: what was flagged, where, and what was done.
                items: editorialItems.slice(0, 40).map(({ cluster, story, ...rest }) => ({
                  story: story ?? (cluster && pathOf.get(cluster)) ?? cluster?.countryCode ?? '?',
                  ...rest,
                })),
              },
            }
          : {}),
        ...(outOfTime ? { aiTimeBudget: { minutes: OPTS.aiMinutes, skipped: outOfTime } } : {}),
        durationMs: Date.now() - started,
      },
    },
    { dryRun: OPTS.dryRun },
  );

  if (!OPTS.dryRun) await writeFramingNotes(ROOT, framing.notes);
  if (!OPTS.dryRun)
    await writeDuplicateReviews(
      pruneReviews(duplicateReviews, new Set(records.map((r) => r.canonicalPath)), now),
    );
  if (!OPTS.dryRun) await writeUsUkHeadlines(usUkPool);
  if (!OPTS.dryRun) await writeCrossCountryReviews(crossCountryReviews);

  // Monthly stats archive: aggregate history that outlives story retention (PLAN.md T3.4).
  const stats = updateMonthlyStats(await loadMonthlyStats(ROOT), records, now);
  if (!OPTS.dryRun) await writeMonthlyStats(ROOT, stats);
  log(
    `  stats archive: ${OPTS.dryRun ? 'would update' : 'updated'} ${stats.map((m) => `${m.month} (${m.days.length} days)`).join(', ') || 'nothing'}`,
  );

  // 7. Report ────────────────────────────────────────────────────────────────
  const { totals } = result.batchMeta;
  log(
    `▶ ${OPTS.dryRun ? 'Would write' : 'Wrote'} ${result.clusterCount} clusters across ${result.countries.length} countries`,
  );
  log(
    `  active countries ${totals.activeCountries} · viral topics ${totals.viralTopics} · global index ${totals.globalIndex}`,
  );
  log(
    `  AI calls ${aiCalls}${aiFailureCount ? ` (${aiFailureCount} fell back: ${aiFailureSummary})` : ''}${
      failover.tried
        ? ` · failover ${summarizer.failover!.provider}: ${failover.written} of ${failover.tried} written`
        : ''
    }${outOfTime ? ` · AI time budget hit (${outOfTime} skipped)` : ''} · ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  log('  Top stories:');
  for (const r of [...records].sort((a, b) => b.viralScore - a.viralScore).slice(0, 10)) {
    log(
      `   ${String(r.viralScore).padStart(3)}  ${r.countryCode}  ${r.categorySlug.padEnd(24)} ${r.headline}`,
    );
  }
}

main().catch((err) => {
  console.error('✖ Batch failed:', err);
  process.exit(1);
});

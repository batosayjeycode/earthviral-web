/**
 * Static data contracts (plan §8). The batch generator writes these files and
 * the Astro build / client islands read them. Zod schemas that validate the
 * build-time files live in `src/content.config.ts`.
 */
import type { CategorySlug, IntensityTier, RegionName } from './taxonomy.ts';

/** `src/data/generated/clusters/[cc]/[date]-[slug].json` — plan §8.2 */
/** A headline from a US or UK outlet, kept for Global Blindspots (referenceCoverage.ts). */
export interface ReferenceHeadline {
  title: string;
  url: string;
  publisherDomain: string;
  publishedAt: string;
}

export interface ViralClusterStaticRecord {
  id: string;
  slug: string;
  canonicalPath: string;
  countryCode: string;
  countryName: string;
  countrySlug: string;
  region: RegionName;
  categorySlug: CategorySlug;
  categoryName: string;

  headline: string;
  seoTitle: string;
  metaDescription: string;
  aiSummaryBullets: string[];
  aiContextParagraph: string;
  whyItIsViral: string;

  viralScore: number;
  intensityTier: IntensityTier;
  signalBreakdown: {
    verifiedPublisherCount: number;
    coverageVelocityScore: number;
    publicSearchSignalScore: number;
    confidenceLabel: 'Verified Multi-Source' | 'Emerging Coverage';
  };

  firstDetectedAt: string;
  lastUpdatedBatchAt: string;
  /**
   * When the batch last rewrote this story's text because it no longer matched its sources
   * (textOffSources). Each story gets that rewrite once, so a false match can't spend an AI
   * call every batch.
   */
  realignedAt?: string;
  /**
   * Set when the latest batch found new reports: how many distinct outlets published them,
   * and the previous batch time they are counted from. Cleared by the next batch without new
   * coverage. See src/lib/rising.ts.
   */
  rising?: { newOutlets: number; since: string };
  /**
   * Which country the story is about, when not the country whose feeds carried it (T2.4): a
   * tracked country code, or "world". Set once, for new stories, only when the coverage
   * supports the AI's answer (scripts/lib/intelligence/aboutCountry.ts). Absent = home.
   */
  aboutCountry?: string;
  /**
   * When the batch backfill last asked the AI about this story's country (T2.4), so a story
   * whose text is never rewritten is asked once. scripts/lib/intelligence/aboutBackfill.ts
   */
  aboutCheckedAt?: string;
  /**
   * The evidence rules (ABOUT_RULES_VERSION) that check used: a story checked under older rules
   * is asked once more. Absent = version 1.
   */
  aboutCheckedRules?: number;
  /**
   * A US or UK outlet's headline that matched this story within three days of its first
   * report (referenceCoverage.ts): such a story is never a Global Blindspot. Kept once set.
   */
  usUkCoverage?: ReferenceHeadline;
  /**
   * How far the same-event check (scripts/lib/intelligence/verifySources.ts) has verified the
   * stored sources: "group" (a new story's reports checked against each other) or "story"
   * (every source checked against the story's headline and summary). Absent: only sources
   * added since the check began were verified.
   */
  sourcesChecked?: 'group' | 'story';

  sources: Array<{
    publisherName: string;
    publisherDomain: string;
    articleTitle: string;
    articleUrl: string;
    publishedAt: string;
    /** Feed description given to the AI summariser; kept so summaries can be audited. */
    snippet?: string;
  }>;

  entityTags: Array<{ name: string; slug: string }>;
  relatedInCountrySlugs: string[];
  relatedInCategorySlugs: string[];
}

/** `src/data/generated/batch-meta.json` */
export interface BatchMeta {
  batchId: string;
  generatedAt: string;
  nextUpdateAt: string;
  /** True when the data came from the local seed script rather than a real AI batch. */
  isSeed: boolean;
  totals: {
    activeCountries: number;
    viralTopics: number;
    globalIndex: number;
    /** Stories in the homepage "Rising now" list (src/lib/rising.ts); absent on older data. */
    risingStories?: number;
  };
  /** Diagnostics from the batch pipeline run (absent for seed data). */
  pipeline?: {
    provider: string;
    feedsOk: number;
    feedsFailed: string[];
    articlesFetched: number;
    newClusters: number;
    updatedClusters: number;
    /** Stories dropped this batch by the per-country cap (now redirected). */
    retiredClusters?: number;
    /** Duplicate stories merged into another story this batch. */
    mergedDuplicates?: number;
    /** Stories still showing non-AI fallback text after this batch (retried automatically). */
    fallbackSummaries?: number;
    /** Stories whose AI text is not in English after this batch (noindex; rewritten automatically). */
    nonEnglishStories?: number;
    /** AI drafts this batch that came back in another language: rewritten in English, or rejected. */
    language?: { fixed: number; rejected: number };
    /** AI summaries targeting a trending search this batch, and how many used it in the seoTitle. */
    trendTitles?: { targeted: number; inTitle: number };
    /** Updates checked for keeping the names in the story's URL (see scripts storyNames.ts). */
    titleNames?: {
      kept: number;
      headline: number;
      previous: number;
      missing: number;
      'no-anchor': number;
    };
    aiCalls: number;
    /** Failed AI calls by category (rate-limit, schema, timeout…); they fell back to non-AI text. */
    aiFailures?: Record<string, number>;
    /** Daily digest intros this batch: written, kept from earlier batches, still waiting, failed. */
    digestSummaries?: { written: number; kept: number; pending: number; failed: number };
    /**
     * Framing notes this batch (PLAN.md T2.1 step 2): qualifying events, AI calls, notes written
     * and kept, stories still waiting, failed calls, notes retried after a failed check, and
     * notes the checks dropped, by reason.
     */
    /**
     * Story country vs publisher country (T2.4), for new stories: the AI's proposals for another
     * country or "world", how many the coverage supported (kept), and why the rest were not.
     */
    aboutCountry?: {
      proposed: number;
      kept: { foreign: number; world: number; tie?: number };
      rejected: Partial<Record<string, number>>;
      rejectedSamples?: string[];
    };
    /** Live stories asked about their country this batch (aboutBackfill.ts). */
    aboutBackfill?: { asked: number; labelled: number; failed: number };
    framingNotes?: {
      events: number;
      calls: number;
      written: number;
      kept: number;
      pending: number;
      failed: number;
      retried: number;
      dropped: Partial<Record<string, number>>;
    };
    /**
     * Calls the primary provider failed that were retried with the failover provider (Gemini →
     * OpenAI): how many were tried and written, by the primary's failure category. A call the
     * failover provider also failed is in aiFailures too.
     */
    failover?: {
      provider: string;
      tried: number;
      written: number;
      reasons: Record<string, number>;
    };
    /**
     * AI summaries that named numbers or names absent from their headlines and snippets:
     * retried with feedback, fixed by the retry, sentences/bullets cut, and summaries where a
     * flagged term had to stay. Samples list the first draft's flagged terms.
     */
    grounding?: {
      flagged: number;
      retried: number;
      fixedByRetry: number;
      dropped: number;
      unresolved: number;
      samples: Array<{ story: string; terms: string[] }>;
    };
    /** Set when the run's AI time budget ran out: stories left without an AI call. */
    aiTimeBudget?: { minutes: number; skipped: number };
    /** Up to 5 example failures for diagnosis (no keys or prompts). */
    aiFailureSamples?: Array<{ category: string; detail: string }>;
    durationMs: number;
  };
}

/** One entry of `src/data/generated/countries-master.json` */
export interface CountryMasterRecord {
  id: string; // lowercase alpha-2, e.g. "id"
  code: string; // "ID"
  isoNumeric: string; // "360" — matches Natural Earth / world-atlas feature ids
  name: string;
  slug: string;
  region: RegionName;
  centroid: [lng: number, lat: number];
  viralScore: number;
  intensityTier: IntensityTier;
  topicCount: number;
  topClusterIds: string[];
}

/** One entry of `src/data/generated/categories-master.json` */
export interface CategoryMasterRecord {
  id: CategorySlug;
  name: string;
  shortName: string;
  topicCount: number;
  topClusterIds: string[];
}

/** Compact story reference used by client payloads. */
export interface ClusterSummary {
  slug: string;
  canonicalPath: string;
  headline: string;
  categorySlug: CategorySlug;
  categoryName: string;
  viralScore: number;
  intensityTier: IntensityTier;
}

/** `public/data/map-pulse.json` — loaded by the homepage map island. */
export interface MapPulse {
  batchId: string;
  generatedAt: string;
  nextUpdateAt: string;
  countries: Array<{
    code: string;
    isoNumeric: string;
    name: string;
    slug: string;
    centroid: [number, number];
    viralScore: number;
    intensityTier: IntensityTier;
    topicCount: number;
    topTopic: ClusterSummary | null;
  }>;
}

/** `public/data/countries/[code].json` — loaded on demand by the country drawer (Phase 2). */
export interface CountryPayload {
  code: string;
  name: string;
  slug: string;
  region: RegionName;
  viralScore: number;
  intensityTier: IntensityTier;
  generatedAt: string;
  clusters: Array<
    ClusterSummary & {
      aiSummaryBullets: string[];
      primarySource: { publisherName: string; articleUrl: string } | null;
    }
  >;
}

/**
 * A story removed by the per-country cap. Its URL 301-redirects to the country hub (via the
 * generated Cloudflare `_redirects` file) so search results and shared links never 404.
 */
export interface RetiredStory {
  /** Old canonical path, e.g. "/news/id/some-story/". */
  path: string;
  /**
   * Redirect target: the country hub ("/country/indonesia/"), or the live story covering the
   * same event when this one was a duplicate ("/news/id/other-story/").
   */
  redirectTo: string;
  retiredAt: string; // ISO-8601
}

/**
 * `src/data/generated/digest-summaries.json` — the AI-written intro of each daily digest page
 * (/digest/[day]/), newest day first.
 */
/**
 * An AI-written note on how one country's headlines frame a multi-country event (PLAN.md
 * T2.1 step 2), shown next to those headlines in "How the world covers it".
 */
export interface FramingNote {
  /** The country's story the note describes. */
  storyId: string;
  /** The event it was written for: the id of the story the comparison was built around. */
  eventId: string;
  /** At most 25 words, grounded in that country's headlines only. Empty: none passed the checks. */
  note: string;
  generatedAt: string;
  /** "gemini:gemini-3.1-flash-lite" */
  model: string;
  /**
   * Fingerprint of the headlines the note was written from: when that country's on-topic
   * headlines change, the note is written again. Absent in notes from before it existed.
   */
  inputKey?: string;
}

export interface DigestSummary {
  /** "2026-11-22" (WIB). */
  day: string;
  summary: string;
  /** The day's top story ids when it was written; a change re-triggers it while the day is recent. */
  topIds: string[];
  generatedAt: string;
  /** "gemini:gemini-3.1-flash-lite" */
  model: string;
}

/**
 * Static JSON writer (plan §8.1, §10 `writeStaticJson.ts`) — shared by the AI batch and
 * the seed script so both emit identical shapes.
 *
 * Everything is computed and schema-validated in memory first; only then are the
 * generated directories replaced, so a failed run never leaves half-written data.
 */
import { ATTENTION_INDEX_COUNTRIES } from '../../../src/lib/metrics.ts';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, tierForScore } from '../../../src/lib/taxonomy.ts';
import { VAS } from '../../../src/lib/scoring.ts';
import { risingStories } from '../../../src/lib/rising.ts';
import {
  categoryMasterSchema,
  clusterSchema,
  countryMasterSchema,
} from '../../../src/lib/schemas.ts';
import type {
  ReferenceHeadline,
  BatchMeta,
  CategoryMasterRecord,
  ClusterSummary,
  CountryMasterRecord,
  CountryPayload,
  DigestSummary,
  MapPulse,
  RetiredStory,
  ViralClusterStaticRecord,
} from '../../../src/lib/types.ts';
import { buildDigestDays } from '../../../src/lib/digest.ts';
import { dynamicHubs, hubRedirectTarget } from '../../../src/lib/hubs.ts';
import { COUNTRY_BY_CODE } from '../countries.ts';
import type { Reviews } from '../intelligence/duplicateReview.ts';
import type { CrossCountryReviews } from '../../../src/lib/crossCountry.ts';
import { redistributableSources } from '../../../src/lib/publisherPolicy.ts';
import { isForeignStory } from '../../../src/lib/storyCountry.ts';
import {
  DIGEST_SUMMARIES_PATH,
  digestSummarySchema,
  loadDigestSummaries,
} from '../intelligence/generateDigestSummaries.ts';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const GENERATED_DIR = join(ROOT, 'src', 'data', 'generated');
/**
 * Kept when the generated data is rewritten: the monthly stats archive (monthlyStats.ts)
 * outlives the stories it was computed from, so it is never derived from them again, and the
 * framing notes (generateFramingNotes.ts) are written by the batch alone, not by the scripts
 * that rewrite the data.
 */
export const PRESERVED_GENERATED = new Set([
  'stats',
  'framing-notes.json',
  'us-uk-headlines.json',
  'duplicate-reviews.json',
  'cross-country-reviews.json',
]);

/** Empty the generated data directory, except what PRESERVED_GENERATED keeps. */
export async function clearGenerated(dir = GENERATED_DIR) {
  for (const entry of await readdir(dir).catch(() => [] as string[]))
    if (!PRESERVED_GENERATED.has(entry))
      await rm(join(dir, entry), { recursive: true, force: true });
}
export const CLUSTERS_DIR = join(GENERATED_DIR, 'clusters');
export const PUBLIC_DATA_DIR = join(ROOT, 'public', 'data');
const RETIRED_FILE = join(GENERATED_DIR, 'retired-stories.json');
/** Generated Cloudflare Pages redirects (sits beside the hand-written public/_headers). */
const REDIRECTS_FILE = join(ROOT, 'public', '_redirects');
/** Cloudflare Pages allows 2,000 static redirect rules; keep headroom. */
const MAX_REDIRECTS = 1_900;

/** Clusters drop off the live map / country scores after this long without new coverage. */
export const ACTIVE_WINDOW_HOURS = VAS.activeWindowHours;
/** Clusters are removed from the data set after this long without new coverage. */
export const RETENTION_DAYS = VAS.retentionDays;

const HOUR = 3_600_000;
export const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Next scheduled batch strictly after `from`: 3-hour WIB slots plus the cron minute
 * (00:17, 03:17, … WIB with VAS.batchCronMinute = 17).
 */
export function nextScheduledBatch(from: Date, minute: number = VAS.batchCronMinute): Date {
  const offset = minute * 60_000;
  return new Date(nextWibBoundary(new Date(from.getTime() - offset)).getTime() + offset);
}

/** Next 3-hour boundary on the WIB clock (00:00, 03:00, … WIB) strictly after `from`. */
export function nextWibBoundary(from: Date): Date {
  const period = 3 * HOUR;
  const offset = 1 * HOUR; // WIB = UTC+7 → boundaries at UTC hours ≡ 2 (mod 3); (7 mod 3) = 1
  return new Date(Math.floor((from.getTime() + offset) / period) * period - offset + period);
}

export function isActive(c: ViralClusterStaticRecord, at: Date): boolean {
  return at.getTime() - Date.parse(c.lastUpdatedBatchAt) <= ACTIVE_WINDOW_HOURS * HOUR;
}

function toSummary(c: ViralClusterStaticRecord): ClusterSummary {
  return {
    slug: c.slug,
    canonicalPath: c.canonicalPath,
    headline: c.headline,
    categorySlug: c.categorySlug,
    categoryName: c.categoryName,
    viralScore: c.viralScore,
    intensityTier: c.intensityTier,
  };
}

export function clusterFileName(c: ViralClusterStaticRecord): string {
  return join(c.countryCode.toLowerCase(), `${c.firstDetectedAt.slice(0, 10)}-${c.slug}.json`);
}

/** Load every cluster record written by previous batches. */
export async function loadExistingClusters(): Promise<ViralClusterStaticRecord[]> {
  const out: ViralClusterStaticRecord[] = [];
  let countryDirs: string[];
  try {
    countryDirs = await readdir(CLUSTERS_DIR);
  } catch {
    return out;
  }
  for (const dir of countryDirs) {
    let files: string[];
    try {
      files = await readdir(join(CLUSTERS_DIR, dir));
    } catch {
      continue;
    }
    for (const f of files.filter((x) => x.endsWith('.json'))) {
      const parsed = clusterSchema.safeParse(
        JSON.parse(await readFile(join(CLUSTERS_DIR, dir, f), 'utf8')),
      );
      if (parsed.success) out.push(parsed.data as ViralClusterStaticRecord);
      else console.warn(`  ! skipping invalid cluster file ${dir}/${f}`);
    }
  }
  return out;
}

/** Stories retired by earlier batches (their redirects are carried forward). */
const US_UK_HEADLINES_FILE = join(GENERATED_DIR, 'us-uk-headlines.json');

/** The rolling pool of US and UK headlines (src/lib/referenceCoverage.ts). */
export async function loadUsUkHeadlines(): Promise<ReferenceHeadline[]> {
  try {
    return JSON.parse(await readFile(US_UK_HEADLINES_FILE, 'utf8')) as ReferenceHeadline[];
  } catch {
    return [];
  }
}

export async function writeUsUkHeadlines(pool: readonly ReferenceHeadline[]): Promise<void> {
  await writeFile(US_UK_HEADLINES_FILE, `${JSON.stringify(pool, null, 1)}\n`);
}

export async function loadRetiredStories(): Promise<RetiredStory[]> {
  try {
    return JSON.parse(await readFile(RETIRED_FILE, 'utf8')) as RetiredStory[];
  } catch {
    return [];
  }
}

/** AI verdicts on likely duplicate story pairs (see intelligence/duplicateReview.ts). */
export const DUPLICATE_REVIEWS_FILE = join(GENERATED_DIR, 'duplicate-reviews.json');

export async function loadDuplicateReviews(file = DUPLICATE_REVIEWS_FILE): Promise<Reviews> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Reviews;
  } catch {
    return {};
  }
}

/** Sorted by key, so a batch's diff shows only the verdicts it added or dropped. */
export async function writeDuplicateReviews(reviews: Reviews, file = DUPLICATE_REVIEWS_FILE) {
  const sorted = Object.fromEntries(Object.entries(reviews).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

/** AI verdicts on proposed cross-country matches (see intelligence/crossCountryReview.ts). */
export const CROSS_COUNTRY_REVIEWS_FILE = join(GENERATED_DIR, 'cross-country-reviews.json');

export async function loadCrossCountryReviews(
  file = CROSS_COUNTRY_REVIEWS_FILE,
): Promise<CrossCountryReviews> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as CrossCountryReviews;
  } catch {
    return {};
  }
}

/** Sorted by key, so a batch's diff shows only the verdicts it added or dropped. */
export async function writeCrossCountryReviews(
  reviews: CrossCountryReviews,
  file = CROSS_COUNTRY_REVIEWS_FILE,
) {
  const sorted = Object.fromEntries(Object.entries(reviews).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

/** Country hub for a story path ("/news/id/x/" → "/country/indonesia/"). */
function countryHubFor(storyPath: string): string {
  const code = storyPath.split('/')[2]?.toUpperCase() ?? '';
  const country = COUNTRY_BY_CODE.get(code);
  if (!country) throw new Error(`Cannot resolve country hub for ${storyPath}`);
  return `/country/${country.slug}/`;
}

/**
 * Merge retirements, drop expired ones and any path that is a live story again, newest
 * first, capped to Cloudflare's rule limit. A redirect to a story (a duplicate pointing at
 * the page that covers the same event) is re-pointed to the country hub once that story is
 * no longer live, so redirects never chain or land on a missing page.
 */
export function mergeRetired(
  previous: RetiredStory[],
  added: RetiredStory[],
  livePaths: Set<string>,
  at: Date,
  /**
   * Hub pages live after this batch. Given, a redirect whose target hub has since gone is
   * re-pointed to the nearest live hub (or the homepage) instead of chaining into a 404.
   */
  liveHubs?: Set<string>,
): RetiredStory[] {
  const cutoff = at.getTime() - VAS.redirectRetentionDays * 24 * HOUR;
  const byPath = new Map<string, RetiredStory>();
  for (const r of [...previous, ...added]) byPath.set(r.path, r); // later entry wins
  return [...byPath.values()]
    .filter((r) => !livePaths.has(r.path) && Date.parse(r.retiredAt) >= cutoff)
    .map((r) =>
      r.redirectTo.startsWith('/news/') && !livePaths.has(r.redirectTo)
        ? { ...r, redirectTo: countryHubFor(r.path) }
        : r,
    )
    .map((r) => (liveHubs ? { ...r, redirectTo: hubRedirectTarget(r.redirectTo, liveHubs) } : r))
    .sort((a, b) => Date.parse(b.retiredAt) - Date.parse(a.retiredAt))
    .slice(0, MAX_REDIRECTS);
}

/** Where a removed daily digest day redirects: the list of the digests still live. */
export const DIGEST_HUB = '/digest/';

/**
 * Daily digest days live before this batch but not after it (retention or the size budget
 * left them under MIN_DIGEST_STORIES). They redirect to the digest list, like retired
 * stories to their country page; mergeRetired drops the redirect if the day comes back.
 */
export function retiredDigestDays(
  previous: ViralClusterStaticRecord[],
  current: ViralClusterStaticRecord[],
  retiredAt: string,
): RetiredStory[] {
  const live = new Set(buildDigestDays(current).map((d) => d.path));
  return buildDigestDays(previous)
    .filter((d) => !live.has(d.path))
    .map((d) => ({ path: d.path, redirectTo: DIGEST_HUB, retiredAt }));
}

/**
 * Hub pages (country, country × category, country archive, topic) live before this batch but
 * not after it: a country's last story was retired, a category emptied, the archive got
 * shorter, or a topic fell under MIN_TOPIC_STORIES. Each redirects to the nearest live hub —
 * search engines found these URLs, so they must not turn into 404s.
 */
export function removedHubPages(
  previous: ViralClusterStaticRecord[],
  current: ViralClusterStaticRecord[],
  retiredAt: string,
): RetiredStory[] {
  const live = new Set(dynamicHubs(current).keys());
  return [...dynamicHubs(previous)]
    .filter(([path]) => !live.has(path))
    .map(([path, preferred]) => ({
      path,
      redirectTo: hubRedirectTarget(preferred, live),
      retiredAt,
    }));
}

/** Every path the generated data publishes as a page: stories, digest days and dynamic hubs. */
export function livePagePaths(clusters: ViralClusterStaticRecord[]): Set<string> {
  return new Set([
    ...clusters.map((c) => c.canonicalPath),
    ...buildDigestDays(clusters).map((d) => d.path),
    ...dynamicHubs(clusters).keys(),
  ]);
}

/** Rewrite only the redirect list (retired-stories.json + public/_redirects). */
export async function writeRetiredStories(retired: RetiredStory[]): Promise<void> {
  await writeFile(RETIRED_FILE, `${JSON.stringify(retired, null, 2)}\n`);
  await writeFile(REDIRECTS_FILE, redirectsFile(retired));
}

export function redirectsFile(retired: RetiredStory[]): string {
  const lines = retired.map((r) => `${r.path} ${r.redirectTo} 301`);
  return [
    '# Generated by the batch pipeline (scripts/lib/builders/writeStaticJson.ts) — do not edit.',
    '# Stories removed by the site size budget or the retention window redirect to their country page',
    '# (or to the story that absorbed them); removed daily digest days redirect to /digest/;',
    '# removed country, archive and topic hubs redirect to the nearest live hub.',
    ...lines,
    '',
  ].join('\n');
}

export async function loadBatchMeta(): Promise<BatchMeta | null> {
  try {
    return JSON.parse(await readFile(join(GENERATED_DIR, 'batch-meta.json'), 'utf8')) as BatchMeta;
  } catch {
    return null;
  }
}

export interface WriteInput {
  clusters: ViralClusterStaticRecord[];
  batchId: string;
  generatedAt: Date;
  nextUpdateAt: Date;
  isSeed: boolean;
  pipeline?: BatchMeta['pipeline'];
  /** Full, already-merged list of retired stories to publish as redirects. */
  retired?: RetiredStory[];
  /**
   * Daily digest intros. Left out, the stored ones are kept (seed data starts with none), so
   * scripts that rewrite the data without AI never lose them.
   */
  digestSummaries?: DigestSummary[];
}

export interface WriteResult {
  batchMeta: BatchMeta;
  countries: CountryMasterRecord[];
  clusterCount: number;
  mapPulse: MapPulse;
  countryPayloads: CountryPayload[];
}

export async function writeStaticJson(
  input: WriteInput,
  { dryRun = false } = {},
): Promise<WriteResult> {
  const at = input.generatedAt;
  const clusters = [...input.clusters].sort((a, b) => b.viralScore - a.viralScore);
  const active = clusters.filter((c) => isActive(c, at));
  // Country intensity, map and Top lists count only stories about the country itself (T2.4):
  // an Australian outlet's report on Italy is not news *in* Australia.
  const home = clusters.filter((c) => !isForeignStory(c));
  const activeHome = active.filter((c) => !isForeignStory(c));

  // ── Countries: every country with a cluster in the window; scores from active ones ──
  const codes = [...new Set(clusters.map((c) => c.countryCode))];
  const countries: CountryMasterRecord[] = codes
    .map((code) => {
      const meta = COUNTRY_BY_CODE.get(code);
      if (!meta) throw new Error(`Cluster references untracked country ${code}`);
      const own = activeHome.filter((c) => c.countryCode === code);
      const top = own[0]?.viralScore ?? 0;
      const breadthBonus = Math.min(3, Math.round(Math.max(0, own.length - 1) * 0.5));
      const score = Math.min(100, top + breadthBonus);
      return {
        id: code.toLowerCase(),
        code,
        isoNumeric: meta.isoNumeric,
        name: meta.name,
        slug: meta.slug,
        region: meta.region,
        centroid: meta.centroid,
        viralScore: score,
        intensityTier: tierForScore(score),
        topicCount: own.length,
        topClusterIds: home
          .filter((c) => c.countryCode === code)
          .slice(0, 5)
          .map((c) => c.id),
      };
    })
    .sort((a, b) => b.viralScore - a.viralScore);

  const categories: CategoryMasterRecord[] = CATEGORIES.map((cat) => {
    const own = clusters.filter((c) => c.categorySlug === cat.slug);
    return {
      id: cat.slug,
      name: cat.name,
      shortName: cat.shortName,
      topicCount: own.filter((c) => isActive(c, at)).length,
      topClusterIds: own.slice(0, 6).map((c) => c.id),
    };
  });

  const liveCountries = countries.filter((c) => c.intensityTier !== 'quiet');
  const top10 = countries.slice(0, ATTENTION_INDEX_COUNTRIES);
  const batchMeta: BatchMeta = {
    batchId: input.batchId,
    generatedAt: iso(at),
    nextUpdateAt: iso(input.nextUpdateAt),
    isSeed: input.isSeed,
    totals: {
      activeCountries: liveCountries.length,
      viralTopics: active.length,
      globalIndex: Math.round(
        top10.reduce((s, c) => s + c.viralScore, 0) / Math.max(1, top10.length),
      ),
      risingStories: risingStories(clusters).length,
    },
    ...(input.pipeline ? { pipeline: input.pipeline } : {}),
  };

  const mapPulse: MapPulse = {
    batchId: batchMeta.batchId,
    generatedAt: batchMeta.generatedAt,
    nextUpdateAt: batchMeta.nextUpdateAt,
    countries: countries.map((c) => {
      const top = activeHome.find((cl) => cl.countryCode === c.code);
      return {
        code: c.code,
        isoNumeric: c.isoNumeric,
        name: c.name,
        slug: c.slug,
        centroid: c.centroid,
        viralScore: c.viralScore,
        intensityTier: c.intensityTier,
        topicCount: c.topicCount,
        topTopic: top ? toSummary(top) : null,
      };
    }),
  };

  const countryPayloads: CountryPayload[] = countries.map((c) => ({
    code: c.code,
    name: c.name,
    slug: c.slug,
    region: c.region,
    viralScore: c.viralScore,
    intensityTier: c.intensityTier,
    generatedAt: batchMeta.generatedAt,
    // Active stories first, then recently cooled ones, capped to keep the payload small.
    clusters: [...activeHome, ...home.filter((cl) => !isActive(cl, at))]
      .filter((cl) => cl.countryCode === c.code)
      .slice(0, 20)
      .map((cl) => ({
        ...toSummary(cl),
        aiSummaryBullets: cl.aiSummaryBullets.slice(0, 2),
        // Public JSON: only publishers that allow redistribution (not headline-only ones).
        primarySource: ((s) =>
          s ? { publisherName: s.publisherName, articleUrl: s.articleUrl } : null)(
          redistributableSources(cl.sources)[0],
        ),
      })),
  }));

  const globalTrending = {
    batchId: batchMeta.batchId,
    generatedAt: batchMeta.generatedAt,
    clusters: active
      .slice(0, 30)
      .map((c) => ({ ...toSummary(c), countryCode: c.countryCode, countryName: c.countryName })),
  };

  // ── Validate everything before touching disk ──────────────────────────────
  const slugs = new Set<string>();
  for (const c of clusters) {
    clusterSchema.parse(c);
    if (slugs.has(c.slug)) throw new Error(`Duplicate cluster slug "${c.slug}"`);
    slugs.add(c.slug);
  }
  countries.forEach(({ id: _id, ...c }) => countryMasterSchema.parse(c));
  categories.forEach(({ id: _id, ...c }) => categoryMasterSchema.parse(c));
  const digestSummaries =
    input.digestSummaries ?? (input.isSeed ? [] : await loadDigestSummaries(ROOT));
  digestSummaries.forEach((d) => digestSummarySchema.parse(d));

  if (!dryRun) {
    await clearGenerated();
    await rm(PUBLIC_DATA_DIR, { recursive: true, force: true });
    const writeJson = async (path: string, data: unknown) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
    };
    await writeJson(join(GENERATED_DIR, 'batch-meta.json'), batchMeta);
    // A redirect must never shadow a page that exists (Cloudflare applies _redirects first).
    const live = livePagePaths(clusters);
    const retired = (input.retired ?? []).filter((r) => !live.has(r.path));
    await writeJson(RETIRED_FILE, retired);
    await writeFile(REDIRECTS_FILE, redirectsFile(retired));
    await writeJson(join(GENERATED_DIR, 'countries-master.json'), countries);
    await writeJson(join(GENERATED_DIR, 'categories-master.json'), categories);
    await writeJson(join(ROOT, DIGEST_SUMMARIES_PATH), digestSummaries);
    for (const c of clusters) await writeJson(join(CLUSTERS_DIR, clusterFileName(c)), c);
    await writeJson(join(PUBLIC_DATA_DIR, 'map-pulse.json'), mapPulse);
    await writeJson(join(PUBLIC_DATA_DIR, 'global-trending.json'), globalTrending);
    for (const p of countryPayloads)
      await writeJson(join(PUBLIC_DATA_DIR, 'countries', `${p.code.toLowerCase()}.json`), p);
  }

  return { batchMeta, countries, clusterCount: clusters.length, mapPulse, countryPayloads };
}

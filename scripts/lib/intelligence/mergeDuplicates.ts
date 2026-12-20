/**
 * Duplicate story merging.
 *
 * Clustering compares source headlines, which publishers word very differently, so one
 * event sometimes becomes two stories (e.g. "Watch: PM Modi visits Gurudwara Khalsa Diwan
 * in Manila" and "PM Modi leads foundation stone-laying ceremony for Philippines' oldest
 * gurudwara"). The AI-written headlines of those stories, however, come out near-identical.
 * This pass runs on finished records and merges stories that:
 *   - are in the same country,
 *   - were first detected within `windowDays` of each other, and
 *   - share a seoTitle, or have headlines whose keyword overlap (Jaccard) is ≥ `minSimilarity`
 *     with at least `minShared` keywords in common.
 * On a real data set every pair at ≥ 0.7 was the same event, while 0.5–0.6 already included
 * different ones ("Andreeva secures WTA semifinal spot" vs "… secures WTA title").
 * Stories first reported within `eventWindowHours` (12) of each other are merged from a keyword
 * overlap of `minSimilarityEvent` (0.4) when at least `minEventWords` (3) of the shared
 * keywords are not part of a name in either story's entity tags: the words that describe what
 * happened ("artillery strike kills peacekeepers"), not who it happened to. Names alone made
 * "President Lee Jae Myung approval rating drops" look like "President Lee Jae Myung nominates
 * ministers". Tested on the 2026-12-18 data and four weekly snapshots (Nov 20 – Dec 11): every
 * pair it adds was the same event (stories without entity tags never use this rule) (UN peacekeepers killed in Syria ×3, Arcom fines CNews,
 * Kyiv car bomb, Pakistan mine hostages, New Zealand vote count), while every rule tried
 * without the name filter or the 12-hour window also merged different events.
 * Stories that also share a source article (the same URL) are merged from a keyword
 * overlap of `minSimilarityWithSharedSource` (0.4): on the Dec 2026 data and ten past
 * snapshots every such pair was the same event ("KPK Confirms Asset Seizure From PT KAI
 * President Director…" / "KPK Clarifies Timing Of Asset Seizure From KAI President
 * Director"), while near misses without one ("Alcaraz defeats Shelton to reach the final" /
 * "… defeats Zverev to win the title") stay apart.
 *
 * The survivor keeps its URL and text and absorbs the other's sources:
 *   - an existing (published) story always survives over a new one, which is simply dropped;
 *   - between two existing stories, the one whose URL slug best matches its headline
 *     survives (a story that evolved from "protests at the palace" to "VP resigns" should
 *     not absorb the page actually named for the resignation), then the earliest (its URL
 *     is the likeliest to be indexed); the other is retired with a 301 to it;
 *   - between two new stories the higher-scoring one survives.
 */
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { capSources } from '../../../src/lib/spread.ts';
import { countOutlets, outletKey } from '../../../src/lib/publisherPolicy.ts';
import { eventTokens } from './deduplicateAndCluster.ts';

export interface MergeOptions {
  minSimilarity?: number;
  /** Lower keyword overlap that is enough when the two stories share a source article. */
  minSimilarityWithSharedSource?: number;
  minShared?: number;
  windowDays?: number;
  /** Event-words rule: first reports at most this far apart… */
  eventWindowHours?: number;
  /** …with at least this keyword overlap… */
  minSimilarityEvent?: number;
  /** …and at least this many shared keywords that aren't part of an entity tag's name. */
  minEventWords?: number;
  maxSources?: number;
}

export interface Merge {
  /** The story that was merged away. */
  from: ViralClusterStaticRecord;
  into: ViralClusterStaticRecord;
  /** True when `from` was already published, so its URL must redirect to `into`. */
  retired: boolean;
}

const stem = (t: string) => t.slice(0, 5);
const keywords = (c: ViralClusterStaticRecord) =>
  new Set(eventTokens(c.headline, c.countryCode).map(stem));

/** Keyword stems of the story's entity tag names (people, places, organisations). */
const nameKeywords = (c: ViralClusterStaticRecord) =>
  c.entityTags.flatMap((t) => eventTokens(t.name, c.countryCode).map(stem));

/** Keywords shared by a story's URL slug and its current headline. */
function slugFit(c: ViralClusterStaticRecord): number {
  const slug = new Set(eventTokens(c.slug.replace(/-/g, ' '), c.countryCode).map(stem));
  return [...keywords(c)].filter((t) => slug.has(t)).length;
}

export function isDuplicate(
  a: ViralClusterStaticRecord,
  b: ViralClusterStaticRecord,
  {
    minSimilarity = 0.7,
    minSimilarityWithSharedSource = 0.4,
    minShared = 3,
    windowDays = 3,
    eventWindowHours = 12,
    minSimilarityEvent = 0.4,
    minEventWords = 3,
  }: MergeOptions = {},
): boolean {
  if (a.countryCode !== b.countryCode) return false;
  const gap = Math.abs(Date.parse(a.firstDetectedAt) - Date.parse(b.firstDetectedAt));
  if (gap > windowDays * 86_400_000) return false;
  if (a.seoTitle.trim().toLowerCase() === b.seoTitle.trim().toLowerCase()) return true;
  const ka = keywords(a);
  const kb = keywords(b);
  const shared = [...ka].filter((t) => kb.has(t)).length;
  if (shared < minShared) return false;
  const similarity = shared / (ka.size + kb.size - shared);
  if (similarity >= minSimilarity) return true;
  // Needs both stories' tags: without them every name would count as an event word.
  if (
    similarity >= minSimilarityEvent &&
    gap <= eventWindowHours * 3_600_000 &&
    a.entityTags?.length &&
    b.entityTags?.length
  ) {
    const names = new Set([...nameKeywords(a), ...nameKeywords(b)]);
    const eventWords = [...ka].filter((t) => kb.has(t) && !names.has(t)).length;
    if (eventWords >= minEventWords) return true;
  }
  if (similarity < minSimilarityWithSharedSource) return false;
  const urls = new Set(a.sources.map((x) => x.articleUrl));
  return b.sources.some((x) => urls.has(x.articleUrl));
}

/**
 * Merge duplicates in place. `isNew` marks records created in this batch (not yet published).
 * Returns the surviving records and what was merged.
 */
export function mergeDuplicateStories(
  records: ViralClusterStaticRecord[],
  isNew: (c: ViralClusterStaticRecord) => boolean,
  opts: MergeOptions = {},
  /** Whether two stories are the same event; a reviewed list can replace the rule. */
  same: (a: ViralClusterStaticRecord, b: ViralClusterStaticRecord) => boolean = (a, b) =>
    isDuplicate(a, b, opts),
): { records: ViralClusterStaticRecord[]; merges: Merge[] } {
  const { maxSources = 30 } = opts;
  // Survivor preference: existing first; among existing, best slug fit then earliest;
  // among new, highest score.
  const fit = new Map(records.map((r) => [r, slugFit(r)]));
  const ranked = [...records].sort(
    (a, b) =>
      Number(isNew(a)) - Number(isNew(b)) ||
      (isNew(a) ? b.viralScore - a.viralScore : fit.get(b)! - fit.get(a)!) ||
      a.firstDetectedAt.localeCompare(b.firstDetectedAt) ||
      a.id.localeCompare(b.id),
  );
  const survivors: ViralClusterStaticRecord[] = [];
  const merges: Merge[] = [];
  for (const c of ranked) {
    const into = survivors.find((s) => same(s, c));
    if (!into) {
      survivors.push(c);
      continue;
    }
    const byUrl = new Map([...into.sources, ...c.sources].map((s) => [s.articleUrl, s]));
    into.sources = capSources(
      [...byUrl.values()].sort((x, y) => x.publishedAt.localeCompare(y.publishedAt)),
      maxSources,
      outletKey,
    );
    into.signalBreakdown.verifiedPublisherCount = countOutlets(into.sources);
    if (c.lastUpdatedBatchAt > into.lastUpdatedBatchAt)
      into.lastUpdatedBatchAt = c.lastUpdatedBatchAt;
    merges.push({ from: c, into, retired: !isNew(c) });
  }
  const kept = new Set(survivors);
  return { records: records.filter((r) => kept.has(r)), merges };
}

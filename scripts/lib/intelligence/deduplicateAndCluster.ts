/**
 * Article deduplication + event clustering (plan §10 `deduplicateAndCluster.ts`).
 *
 * Greedy single-pass clustering on TF-IDF title vectors, scoped per country:
 *   1. Existing clusters (previous batches) are seeded from their stored source titles,
 *      so follow-up coverage attaches to the same story and its URL stays stable. Stored
 *      sources are re-validated around the one that best matches the story's slug (its
 *      fixed identity); sources that no longer belong are pruned (see `pruned`).
 *   2. New articles, oldest first, join the most similar cluster when cosine ≥ threshold
 *      AND they share ≥ 2 of the cluster's *core* tokens; otherwise they start a new cluster.
 *
 * Two rules keep a published story from drifting onto a different event:
 *   - The cluster country's own names (aliases, demonyms, capitals) are ignored. Every
 *     South Africa headline says "South Africa"; that is context, not evidence of the
 *     same event.
 *   - Core tokens are the founding article's tokens plus those in at least two member
 *     titles (and at least `coreShare` of them). With a plain union, every article that
 *     joined added all its words as new attach points, so a long-running cluster snowballed
 *     into a catch-all for its country's news.
 *   - A join needs a shared core token that is specific to few of the country's headlines
 *     (`specificShare`): "Two dead after Sydney music festival" no longer joins a story about
 *     two people dying when a boat capsized on "two" and "dead" alone (December 2026: 629 of
 *     2,500 stories had 15+ sources, many of them about other events).
 */
import { isFallbackSummary } from '../../../src/lib/summary.ts';
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { COUNTRY_BY_CODE } from '../countries.ts';
import {
  buildIdf,
  centroid,
  cosine,
  looksForeign,
  tfidf,
  tokenize,
  type SparseVector,
} from './text.ts';

export interface ClusterArticle {
  url: string;
  title: string;
  snippet: string;
  publishedAt: string;
  publisherName: string;
  publisherDomain: string;
  isNew: boolean;
}

export interface CountryArticle extends Omit<ClusterArticle, 'isNew'> {
  countryCode: string;
}

export interface WorkingCluster {
  countryCode: string;
  existing: ViralClusterStaticRecord | null;
  articles: ClusterArticle[];
  vectors: SparseVector[];
  /** Token → number of member titles containing it. */
  tokenCounts: Map<string, number>;
  /** Tokens of the founding article (for existing stories: the source matching the slug). */
  seedTokens: Set<string>;
  /** See ClusterOptions.coreShare. */
  coreShare: number;
  centroid: SparseVector;
  /** Stored sources dropped because they were about a different event (existing only). */
  pruned: number;
}

export interface ClusterOptions {
  /** Article → cluster-centroid cosine needed to join (tuned on a real 1,083-article batch). */
  threshold?: number;
  minSharedTokens?: number;
  /** Second pass: same-country clusters whose centroids are this similar are merged. */
  mergeThreshold?: number;
  /**
   * A member token becomes core once this share of member titles contains it (and at least
   * two). 0 restores the old rule (any two titles), under which big clusters snowballed.
   */
  coreShare?: number;
  /**
   * A join needs a shared core token used in at most this share of the country's titles (a
   * name or a specific term); shared generic words ("two", "police", "south", "Prabowo")
   * alone no longer attach an article. 1 disables the check.
   */
  specificShare?: number;
}

/** Per-country document frequency of event tokens, for the specific-token check. */
interface CountryDf {
  docs: number;
  df: Map<string, number>;
}

const contextCache = new Map<string, Set<string>>();

/** Tokens that only say which country a headline is about (names, demonyms, places). */
export function countryContextTokens(countryCode: string): Set<string> {
  let tokens = contextCache.get(countryCode);
  if (!tokens) {
    const country = COUNTRY_BY_CODE.get(countryCode);
    tokens = new Set(
      [country?.name ?? '', ...(country?.aliases ?? [])].flatMap((a) => tokenize(a)),
    );
    contextCache.set(countryCode, tokens);
  }
  return tokens;
}

/** Title tokens that can identify an event within `countryCode`. */
export function eventTokens(title: string, countryCode: string): string[] {
  const context = countryContextTokens(countryCode);
  return tokenize(title).filter((t) => !context.has(t));
}

const nameCache = new Map<string, Set<string>>();

/**
 * Just the country's own name: its name tokens, aliases derived from them (demonyms like
 * "South African") and short codes ("US", "RI"). Unlike `countryContextTokens`, cities stay
 * in: "Delhi" is evidence when checking whether a source is about the story's event.
 */
function countryNameTokens(countryCode: string): Set<string> {
  let tokens = nameCache.get(countryCode);
  if (!tokens) {
    const country = COUNTRY_BY_CODE.get(countryCode);
    const nameTokens = tokenize(country?.name ?? '');
    const prefixes = new Set(nameTokens.map((t) => t.slice(0, 4)));
    tokens = new Set(nameTokens);
    for (const alias of country?.aliases ?? []) {
      const aliasTokens = tokenize(alias);
      if (
        alias.replace(/\W/g, '').length <= 3 ||
        aliasTokens.some((t) => prefixes.has(t.slice(0, 4)))
      )
        for (const t of aliasTokens) tokens.add(t);
    }
    nameCache.set(countryCode, tokens);
  }
  return tokens;
}

/** Light stemming for keyword overlap: "arrested" ~ "arrests", "foreign" ~ "foreigners". */
const stem = (t: string) => t.slice(0, 5);

/** Keyword stems of a text, without the country's own name. */
export function keywordStems(text: string, countryCode: string): Set<string> {
  const name = countryNameTokens(countryCode);
  return new Set(
    tokenize(text)
      .filter((t) => !name.has(t))
      .map(stem),
  );
}

const slugText = (slug: string) => slug.replace(/-\d+$/, '').replace(/-/g, ' ');

/**
 * True when a story's headline no longer shares any keyword with its URL slug — the slug is
 * fixed at publication, so this means the story's content has moved to another event.
 */
export function hasDrifted(
  c: Pick<ViralClusterStaticRecord, 'slug' | 'headline' | 'countryCode'>,
): boolean {
  const slug = keywordStems(slugText(c.slug), c.countryCode);
  return ![...keywordStems(c.headline, c.countryCode)].some((t) => slug.has(t));
}

/**
 * Whether a rewritten headline still describes a published story's event. The URL slug is
 * fixed at publication, so the AI may update details but never move the page to another
 * event, even when most new sources are about one (a loose cluster join, or the model
 * following the majority of its input). The rewrite must share at least `minShared` keywords
 * (the country's own name aside) with the current headline / SEO title or the slug. A
 * repaired story (sources pruned back to the slug's event) is checked against the slug
 * alone, since its stored headline describes the event it had drifted onto.
 *
 * Checking against the current headline, not only the slug, keeps legitimate updates and
 * slugs in the source language ("governo-e-bc-anunciam…") working; a drift is stopped at its
 * first jump. Keyword overlap means nothing across languages, so a rewrite from or to the
 * untranslated non-AI fallback (or any recognisably non-English headline) is always allowed:
 * "Gempa M 5,7 Guncang Jepang" → "Magnitude 5.7 Earthquake Hits Kumamoto" is the same event.
 */
export function keepsStoryEvent(
  existing: Pick<
    ViralClusterStaticRecord,
    'slug' | 'headline' | 'seoTitle' | 'countryCode' | 'aiContextParagraph'
  >,
  next: { headline: string; seoTitle: string; aiContextParagraph: string },
  {
    repaired = false,
    minShared = 1,
    isGeneric = () => false,
  }: {
    repaired?: boolean;
    minShared?: number;
    /** Stems too common in the country's news to tie two headlines to one event. */
    isGeneric?: (stem: string) => boolean;
  } = {},
): boolean {
  // Untranslated fallback text on either side: keyword overlap can't be measured across languages.
  if (isFallbackSummary(next) || (!repaired && isFallbackSummary(existing))) return true;
  if (looksForeign(next.headline) || (!repaired && looksForeign(existing.headline))) return true;
  const reference = repaired
    ? slugText(existing.slug)
    : `${slugText(existing.slug)} ${existing.headline} ${existing.seoTitle}`;
  const ref = keywordStems(reference, existing.countryCode);
  // The new headline only: keepStoryNames runs first and keeps the published names in the
  // SEO title, so "France National Basketball Team Qualifies…" arrived with the SEO title
  // "GTA VI Record Breaking Sales" and passed when the SEO title was compared too.
  // Shared generic words don't count: "Two People Die After Charter Boat Capsizes" became
  // "Two Men Die Following Health Episodes At Music Festival" on "two" and "die" alone.
  const shared = [...keywordStems(next.headline, existing.countryCode)];
  return shared.filter((t) => ref.has(t) && !isGeneric(t)).length >= minShared;
}

/** A stem is generic when more than this share of a country's titles use it (and over 5). */
export const GENERIC_STEM_SHARE = 0.03;

/**
 * Per-country test for generic keyword stems, from the titles of every working cluster: words
 * like "police", "two", "south" or "Prabowo" that appear across many unrelated stories.
 */
export function genericStems(
  clusters: Array<Pick<WorkingCluster, 'countryCode' | 'articles'>>,
): (countryCode: string) => (stem: string) => boolean {
  return genericStemsOf(
    clusters.flatMap((c) =>
      c.articles.map((a) => ({ countryCode: c.countryCode, title: a.title })),
    ),
  );
}

/** genericStems over plain titles. */
export function genericStemsOf(
  titles: Iterable<{ countryCode: string; title: string }>,
): (countryCode: string) => (stem: string) => boolean {
  const byCountry = new Map<string, { docs: number; df: Map<string, number> }>();
  for (const { countryCode, title } of titles) {
    const x = byCountry.get(countryCode) ?? { docs: 0, df: new Map<string, number>() };
    x.docs++;
    for (const t of keywordStems(title, countryCode)) x.df.set(t, (x.df.get(t) ?? 0) + 1);
    byCountry.set(countryCode, x);
  }
  return (countryCode) => {
    const x = byCountry.get(countryCode);
    if (!x) return () => false;
    const limit = Math.max(5, GENERIC_STEM_SHARE * x.docs);
    return (stem) => (x.df.get(stem) ?? 0) > limit;
  };
}

/** How many event keywords (stems, the country's own name aside) two texts share. */
export function sharedEventKeywords(a: string, b: string, countryCode: string): number {
  const ka = keywordStems(a, countryCode);
  return [...keywordStems(b, countryCode)].filter((t) => ka.has(t)).length;
}

/**
 * The founding article's tokens, plus tokens confirmed by member titles: at least two, and at
 * least `coreShare` of them, so a long-running story's core stays its consistent vocabulary
 * instead of every word two of its 30 sources happened to share.
 */
function isCore(cluster: WorkingCluster, token: string): boolean {
  if (cluster.seedTokens.has(token)) return true;
  const n = cluster.tokenCounts.get(token) ?? 0;
  return n >= Math.max(2, Math.ceil(cluster.coreShare * cluster.articles.length));
}

const MIN_SPECIFIC_DF = 5;
function isSpecific(token: string, country: CountryDf | undefined, share: number): boolean {
  if (!country || share >= 1) return true;
  return (country.df.get(token) ?? 0) <= Math.max(MIN_SPECIFIC_DF, share * country.docs);
}

function addMember(
  cluster: WorkingCluster,
  article: ClusterArticle,
  vector: SparseVector,
  tokens: string[],
) {
  if (cluster.articles.length === 0) cluster.seedTokens = new Set(tokens);
  cluster.articles.push(article);
  cluster.vectors.push(vector);
  for (const t of new Set(tokens))
    cluster.tokenCounts.set(t, (cluster.tokenCounts.get(t) ?? 0) + 1);
  cluster.centroid = centroid(cluster.vectors);
}

function joins(
  cluster: WorkingCluster,
  vector: SparseVector,
  tokens: string[],
  threshold: number,
  minSharedTokens: number,
  country?: CountryDf,
  specificShare = 1,
): number {
  const score = cosine(vector, cluster.centroid);
  if (score < threshold) return 0;
  const shared = [...new Set(tokens.filter((t) => isCore(cluster, t)))];
  if (shared.length < minSharedTokens) return 0;
  return shared.some((t) => isSpecific(t, country, specificShare)) ? score : 0;
}

/** Drop exact-URL duplicates and same-publisher re-posts of an identical headline. */
export function dedupeArticles<T extends { url: string; title: string; publisherDomain: string }>(
  articles: T[],
): T[] {
  const seenUrl = new Set<string>();
  const seenTitle = new Set<string>();
  return articles.filter((a) => {
    const titleKey = `${a.publisherDomain}|${tokenize(a.title).join(' ')}`;
    if (seenUrl.has(a.url) || seenTitle.has(titleKey)) return false;
    seenUrl.add(a.url);
    seenTitle.add(titleKey);
    return true;
  });
}

/**
 * Rebuild an existing cluster from its stored sources.
 *
 * Normally every stored source is kept; the seed (whose tokens count as core) is the source
 * sharing the most keywords with the slug. A story is repaired around that seed only when it
 * has clearly drifted: its headline shares no keyword with the slug (`hasDrifted`) AND fewer
 * than half its sources share a keyword with the slug or seed. (A headline alone is not
 * enough: "100,000 march in fifth weekend" is still the "600,000 protest" story.) In a
 * repair, a source is pruned when it fails the normal join rules (including the shared
 * specific token, so "Two dead after music festival" no longer stays on a boat-capsize story
 * through "two" and "dead") AND shares fewer than
 * `minSharedTokens` keywords with the slug or seed (one shared word is often incidental:
 * "leave", "national"). If no stored source matches the slug at all (its original coverage
 * already rotated out of the 30 stored sources), there is nothing reliable to repair around
 * and the story is left as it is.
 */
function seedExisting(
  c: ViralClusterStaticRecord,
  idf: Map<string, number>,
  threshold: number,
  minSharedTokens: number,
  coreShare: number,
  country: CountryDf | undefined,
  specificShare: number,
  isGeneric: (stem: string) => boolean = () => false,
): WorkingCluster {
  const sources = [...c.sources]
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt))
    .map((s) => {
      const tokens = eventTokens(s.articleTitle, c.countryCode);
      return {
        s,
        tokens,
        keywords: keywordStems(s.articleTitle, c.countryCode),
        vector: tfidf(tokens, idf),
      };
    });
  const anchor = keywordStems(slugText(c.slug), c.countryCode);
  // Generic words ("two", "people", "police") are no evidence of the story's event.
  const overlap = (keywords: Set<string>) =>
    [...keywords].filter((t) => anchor.has(t) && !isGeneric(t)).length;
  let seedIndex = 0;
  sources.forEach((x, i) => {
    if (overlap(x.keywords) > overlap(sources[seedIndex]!.keywords)) seedIndex = i;
  });
  const seed = sources[seedIndex]!;
  const seedMatchesSlug = overlap(seed.keywords) > 0;
  const slug = new Set(anchor);
  const sharesSlug = (keywords: Set<string>) => [...keywords].some((t) => slug.has(t));
  for (const t of seed.keywords) anchor.add(t);
  // On the story's event: a word of its slug (even a common one: "protest" on a protest
  // story), or enough specific words of the slug and seed article.
  const onEvent = (keywords: Set<string>, min: number) =>
    sharesSlug(keywords) || overlap(keywords) >= min;
  const related = sources.filter((x) => onEvent(x.keywords, 1)).length;
  // Keyword overlap means nothing across languages: a slug in the sources' language
  // ("tabrakan-ngeri-kereta…") always "drifts" from an English headline.
  const repair =
    seedMatchesSlug &&
    hasDrifted(c) &&
    !looksForeign(slugText(c.slug)) &&
    related < sources.length / 2;

  const cluster: WorkingCluster = {
    countryCode: c.countryCode,
    existing: c,
    articles: [],
    vectors: [],
    tokenCounts: new Map(),
    seedTokens: new Set(),
    coreShare,
    centroid: new Map(),
    pruned: 0,
  };
  const ordered = [seed, ...sources.filter((_, i) => i !== seedIndex)];
  for (const [i, { s, tokens, keywords, vector }] of ordered.entries()) {
    if (
      repair &&
      i > 0 &&
      // Keyword evidence only: the join rules would keep "Two dead after music festival" on
      // a boat-capsize story through the drifted members' own vocabulary.
      !onEvent(keywords, minSharedTokens)
    ) {
      cluster.pruned++;
      continue;
    }
    addMember(
      cluster,
      {
        url: s.articleUrl,
        title: s.articleTitle,
        snippet: s.snippet ?? '',
        publishedAt: s.publishedAt,
        publisherName: s.publisherName,
        publisherDomain: s.publisherDomain,
        isNew: false,
      },
      vector,
      tokens,
    );
  }
  return cluster;
}

export function clusterArticles(
  articles: CountryArticle[],
  existing: ViralClusterStaticRecord[],
  {
    threshold = 0.2,
    minSharedTokens = 2,
    mergeThreshold = 0.35,
    coreShare = 0.2,
    specificShare = 0.02,
  }: ClusterOptions = {},
): WorkingCluster[] {
  const knownUrls = new Set(existing.flatMap((c) => c.sources.map((s) => s.articleUrl)));
  const fresh = dedupeArticles(articles.filter((a) => !knownUrls.has(a.url))).sort(
    (a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt),
  );

  const freshTokens = fresh.map((a) => eventTokens(a.title, a.countryCode));
  const existingDocs = existing.flatMap((c) =>
    c.sources.map((s) => eventTokens(s.articleTitle, c.countryCode)),
  );
  const idf = buildIdf([...freshTokens, ...existingDocs]);

  const countryDf = new Map<string, CountryDf>();
  const count = (code: string, tokens: string[]) => {
    const c = countryDf.get(code) ?? { docs: 0, df: new Map() };
    c.docs++;
    for (const t of new Set(tokens)) c.df.set(t, (c.df.get(t) ?? 0) + 1);
    countryDf.set(code, c);
  };
  fresh.forEach((a, i) => count(a.countryCode, freshTokens[i]!));
  for (const c of existing)
    for (const s of c.sources) count(c.countryCode, eventTokens(s.articleTitle, c.countryCode));

  const genericIn = genericStemsOf([
    ...fresh.map((a) => ({ countryCode: a.countryCode, title: a.title })),
    ...existing.flatMap((c) =>
      c.sources.map((s) => ({ countryCode: c.countryCode, title: s.articleTitle })),
    ),
  ]);
  const clusters = existing.map((c) =>
    seedExisting(
      c,
      idf,
      threshold,
      minSharedTokens,
      coreShare,
      countryDf.get(c.countryCode),
      specificShare,
      genericIn(c.countryCode),
    ),
  );

  const byCountry = new Map<string, WorkingCluster[]>();
  for (const c of clusters)
    byCountry.set(c.countryCode, [...(byCountry.get(c.countryCode) ?? []), c]);

  fresh.forEach((article, i) => {
    const tokens = freshTokens[i]!;
    if (tokens.length === 0) return;
    const vector = tfidf(tokens, idf);
    const candidates = byCountry.get(article.countryCode) ?? [];

    let best: WorkingCluster | null = null;
    let bestScore = 0;
    for (const c of candidates) {
      const score = joins(
        c,
        vector,
        tokens,
        threshold,
        minSharedTokens,
        countryDf.get(article.countryCode),
        specificShare,
      );
      if (score > bestScore) {
        best = c;
        bestScore = score;
      }
    }

    const { countryCode, ...rest } = article;
    const member: ClusterArticle = { ...rest, isNew: true };
    if (best) {
      addMember(best, member, vector, tokens);
    } else {
      const created: WorkingCluster = {
        countryCode,
        existing: null,
        articles: [],
        vectors: [],
        tokenCounts: new Map(),
        seedTokens: new Set(),
        coreShare,
        centroid: new Map(),
        pruned: 0,
      };
      addMember(created, member, vector, tokens);
      clusters.push(created);
      byCountry.set(countryCode, [...candidates, created]);
    }
  });

  return mergeSimilarClusters(clusters, mergeThreshold, minSharedTokens, countryDf, specificShare);
}

/**
 * Single-pass greedy clustering fragments one event into sub-stories ("suspect named",
 * "suspect detained", "task force formed"). Merge same-country clusters whose centroids
 * are similar and that share core tokens. Each existing (published) cluster keeps its
 * identity: two existing clusters are never merged together, so no published URL disappears.
 */
function mergeSimilarClusters(
  clusters: WorkingCluster[],
  mergeThreshold: number,
  minSharedTokens: number,
  countryDf: Map<string, CountryDf>,
  specificShare: number,
): WorkingCluster[] {
  const alive = new Set(clusters);
  // Larger clusters absorb smaller ones; existing clusters always act as the absorber.
  const order = [...clusters].sort(
    (a, b) =>
      Number(Boolean(b.existing)) - Number(Boolean(a.existing)) ||
      b.articles.length - a.articles.length,
  );
  for (const target of order) {
    if (!alive.has(target)) continue;
    for (const other of order) {
      if (other === target || !alive.has(other) || other.countryCode !== target.countryCode)
        continue;
      if (other.existing) continue;
      if (cosine(target.centroid, other.centroid) < mergeThreshold) continue;
      const sharedCore = [...other.tokenCounts.keys()].filter(
        (t) => isCore(other, t) && isCore(target, t),
      );
      if (sharedCore.length < minSharedTokens) continue;
      const country = countryDf.get(target.countryCode);
      if (!sharedCore.some((t) => isSpecific(t, country, specificShare))) continue;
      for (const [i, a] of other.articles.entries()) {
        const tokens = [...other.tokenCounts.keys()].filter((t) => other.vectors[i]!.has(t));
        addMember(target, a, other.vectors[i]!, tokens);
      }
      alive.delete(other);
    }
  }
  return clusters.filter((c) => alive.has(c));
}

export const publisherCount = (c: WorkingCluster) =>
  new Set(c.articles.map((a) => a.publisherDomain)).size;
export const newArticleCount = (c: WorkingCluster) => c.articles.filter((a) => a.isNew).length;

/** Distinct outlets among this batch's new articles: one outlet posting three times counts once. */
export const newOutletCount = (c: WorkingCluster) =>
  new Set(c.articles.filter((a) => a.isNew).map((a) => a.publisherDomain)).size;

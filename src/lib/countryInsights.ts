/**
 * "{Country} in the data": figures EarthViral computes from its own stored stories (up to 30
 * days) for a country hub. Every number comes from the batch data (sources, categories, entity
 * tags, search matches) — no AI and no outside knowledge — so the section is original analysis
 * rather than a rewrite of other outlets' reporting.
 */
import { MIN_INDEXABLE_STORY_OUTLETS, storySpread } from './spread.ts';
import { CATEGORIES, type CategorySlug } from './taxonomy.ts';
import type { ViralClusterStaticRecord } from './types.ts';

/** Below this many stored stories a country's figures are too noisy to show. */
export const MIN_INSIGHT_STORIES = 10;
/** A category "stands out" when its share beats the all-country share by this many points. */
const STANDOUT_POINTS = 5;

type Story = ViralClusterStaticRecord;

export interface CategoryShare {
  slug: CategorySlug;
  name: string;
  count: number;
  /** Percent of the country's stories. */
  share: number;
  /** Percent of all stories, every country. */
  globalShare: number;
}

export interface OutletActivity {
  publisherName: string;
  stories: number;
  /** Stories this outlet reported first (stories whose first report is still listed). */
  first: number;
}

export interface CountryInsights {
  stories: number;
  from: string;
  to: string;
  /** Percent of stories covered by MIN_INDEXABLE_STORY_OUTLETS or more outlets. */
  wideShare: number;
  globalWideShare: number;
  categories: CategoryShare[];
  /** The category most over-represented against all countries, if any stands out. */
  standout: CategoryShare | null;
  medianOutlets: number;
  /** Median hours from a story's first report to its third outlet; null without data. */
  hoursToThird: number | null;
  globalHoursToThird: number | null;
  /** Percent of stories matching a trending Google search in the country. */
  searchShare: number;
  globalSearchShare: number;
  outlets: OutletActivity[];
  names: Array<{ name: string; slug: string; stories: number }>;
  widest: Story[];
}

const pct = (n: number, of: number) => (of === 0 ? 0 : Math.round((100 * n) / of));

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const outletCount = (c: Story) => storySpread(c).outlets.length;

/** Hours from the first report to the third outlet's first article (needs the first report). */
function hoursToThird(c: Story): number | null {
  const s = storySpread(c);
  const third = s.outlets[2];
  if (s.truncated || !third) return null;
  return (Date.parse(third.publishedAt) - Date.parse(s.first.publishedAt)) / 3_600_000;
}

const nonNull = (xs: Array<number | null>) => xs.filter((x): x is number => x !== null);

/**
 * Figures for one country (`own`) against every stored story (`all`), or null when the country
 * has fewer than MIN_INSIGHT_STORIES stories.
 */
export function countryInsights(own: Story[], all: Story[]): CountryInsights | null {
  if (own.length < MIN_INSIGHT_STORIES) return null;
  const dates = own.map((c) => c.firstDetectedAt).sort();
  const wide = (list: Story[]) =>
    list.filter((c) => outletCount(c) >= MIN_INDEXABLE_STORY_OUTLETS).length;
  const search = (list: Story[]) =>
    list.filter((c) => c.signalBreakdown.publicSearchSignalScore > 0).length;

  const categories = CATEGORIES.map((cat) => {
    const count = own.filter((c) => c.categorySlug === cat.slug).length;
    return {
      slug: cat.slug,
      name: cat.name,
      count,
      share: pct(count, own.length),
      globalShare: pct(all.filter((c) => c.categorySlug === cat.slug).length, all.length),
    };
  })
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);
  const standout =
    [...categories]
      .filter((c) => c.count >= 3 && c.share - c.globalShare >= STANDOUT_POINTS)
      .sort((a, b) => b.share - b.globalShare - (a.share - a.globalShare))[0] ?? null;

  const outlets = new Map<string, OutletActivity>();
  for (const c of own) {
    const s = storySpread(c);
    for (const o of s.outlets) {
      const a = outlets.get(o.publisherName) ?? {
        publisherName: o.publisherName,
        stories: 0,
        first: 0,
      };
      a.stories++;
      if (!s.truncated && o === s.first) a.first++;
      outlets.set(o.publisherName, a);
    }
  }

  const names = new Map<string, { name: string; slug: string; stories: number }>();
  for (const c of own)
    for (const t of c.entityTags) {
      const n = names.get(t.slug) ?? { name: t.name, slug: t.slug, stories: 0 };
      n.stories++;
      names.set(t.slug, n);
    }

  return {
    stories: own.length,
    from: dates[0]!,
    to: dates.at(-1)!,
    wideShare: pct(wide(own), own.length),
    globalWideShare: pct(wide(all), all.length),
    categories,
    standout,
    medianOutlets: median(own.map(outletCount)) ?? 0,
    hoursToThird: median(nonNull(own.map(hoursToThird))),
    globalHoursToThird: median(nonNull(all.map(hoursToThird))),
    searchShare: pct(search(own), own.length),
    globalSearchShare: pct(search(all), all.length),
    outlets: [...outlets.values()]
      .sort((a, b) => b.stories - a.stories || b.first - a.first)
      .slice(0, 5),
    names: [...names.values()]
      .filter((n) => n.stories >= 3)
      .sort((a, b) => b.stories - a.stories)
      .slice(0, 8),
    widest: [...own]
      .sort((a, b) => outletCount(b) - outletCount(a) || b.viralScore - a.viralScore)
      .slice(0, 3),
  };
}

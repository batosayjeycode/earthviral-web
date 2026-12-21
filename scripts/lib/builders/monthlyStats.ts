/**
 * Monthly stats archive (PLAN.md T3.4): aggregate history kept beyond the 30-day story
 * retention, for monthly reports and "this month vs. last" comparisons.
 *
 * One file per month, src/data/generated/stats/YYYY-MM.json, one entry per WIB day:
 * story counts per country and category, the day's top stories (headline, path, score,
 * outlets) and the cross-country events that started that day. No article text.
 *
 * Each batch recomputes the days still changing (the last OPEN_DAYS) from the live stories.
 * An older day is written once, then frozen: its stories retire later, and the archive must
 * keep what was true while they were live. The first run backfills every day it can.
 */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crossCountryMatches } from '../../../src/lib/crossCountry.ts';
import { wibDay } from '../../../src/lib/digest.ts';
import { countedSources, outletKey } from '../../../src/lib/publisherPolicy.ts';
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { COUNTRY_BY_CODE } from '../countries.ts';

type Story = ViralClusterStaticRecord;

export const STATS_VERSION = 1;
/** Days (WIB, today included) recomputed by every batch; older days are frozen. */
export const OPEN_DAYS = 3;
export const TOP_STORIES = 10;

export interface StatsStory {
  id: string;
  headline: string;
  path: string;
  country: string;
  category: string;
  score: number;
  outlets: number;
}

export interface StatsEvent {
  /** The earliest member story's id: stable while the event is tracked. */
  id: string;
  headline: string;
  /** Country codes, in the order their coverage started. */
  countries: string[];
  stories: string[];
  /** Distinct outlets across the member stories. */
  outlets: number;
  /** Hours from the first country's first report to the last country's. */
  hoursToSpread: number;
}

export interface StatsDay {
  day: string;
  stories: number;
  countries: Record<string, number>;
  categories: Record<string, number>;
  /**
   * Stories per category in each region (region → category → count), for the monthly
   * report's category mix by region. Added 2026-12-22; days frozen before then were filled in
   * once from the stories still stored (fillRegions).
   */
  regions?: Record<string, Record<string, number>>;
  top: StatsStory[];
  events: StatsEvent[];
}

export interface MonthStats {
  version: number;
  month: string;
  updatedAt: string;
  days: StatsDay[];
}

const outletsOf = (stories: readonly Story[]) =>
  new Set(stories.flatMap((s) => countedSources(s.sources).map(outletKey))).size;

const countBy = (stories: readonly Story[], key: (s: Story) => string) => {
  const out: Record<string, number> = {};
  for (const s of [...stories].sort((a, b) => key(a).localeCompare(key(b))))
    out[key(s)] = (out[key(s)] ?? 0) + 1;
  return out;
};

/**
 * Cross-country events (2+ countries), keyed by the day they started. An event is a story and
 * the stories that match it directly, highest score first, each story in one event at most.
 * Matches are not chained: through shared words, a Meta outage chained to an unrelated
 * Microsoft outage, a French fine on Meta and Meta's court case against Ofcom.
 */
export function eventsByDay(all: readonly Story[]): Map<string, StatsEvent[]> {
  const matches = crossCountryMatches(all);
  const assigned = new Set<Story>();
  const groups: Story[][] = [];
  for (const seed of [...matches.keys()].sort(
    (a, b) => b.viralScore - a.viralScore || a.id.localeCompare(b.id),
  )) {
    if (assigned.has(seed)) continue;
    const members = [
      seed,
      ...matches
        .get(seed)!
        .map((r) => r.story)
        .filter((s) => !assigned.has(s)),
    ];
    members.forEach((s) => assigned.add(s));
    groups.push(members);
  }

  const byDay = new Map<string, StatsEvent[]>();
  for (const members of groups) {
    const sorted = [...members].sort(
      (a, b) =>
        Date.parse(a.firstDetectedAt) - Date.parse(b.firstDetectedAt) || a.id.localeCompare(b.id),
    );
    const countries = [...new Set(sorted.map((s) => s.countryCode))];
    if (countries.length < 2) continue;
    const firstOf = (code: string) => sorted.find((s) => s.countryCode === code)!.firstDetectedAt;
    const origin = sorted[0]!;
    const event: StatsEvent = {
      id: origin.id,
      headline: [...sorted].sort((a, b) => b.viralScore - a.viralScore)[0]!.headline,
      countries,
      stories: sorted.map((s) => s.id),
      outlets: outletsOf(sorted),
      hoursToSpread:
        Math.round(
          ((Date.parse(firstOf(countries.at(-1)!)) - Date.parse(origin.firstDetectedAt)) /
            3_600_000) *
            10,
        ) / 10,
    };
    const day = wibDay(origin.firstDetectedAt);
    byDay.set(day, [...(byDay.get(day) ?? []), event]);
  }
  for (const list of byDay.values())
    list.sort(
      (a, b) =>
        b.countries.length - a.countries.length ||
        b.outlets - a.outlets ||
        a.id.localeCompare(b.id),
    );
  return byDay;
}

export function statsDay(day: string, all: readonly Story[], events: StatsEvent[] = []): StatsDay {
  const stories = all.filter((s) => wibDay(s.firstDetectedAt) === day);
  return {
    day,
    stories: stories.length,
    countries: countBy(stories, (s) => s.countryCode),
    categories: countBy(stories, (s) => s.categorySlug),
    regions: regionCategories(stories),
    top: [...stories]
      .sort((a, b) => b.viralScore - a.viralScore || a.id.localeCompare(b.id))
      .slice(0, TOP_STORIES)
      .map((s) => ({
        id: s.id,
        headline: s.headline,
        path: s.canonicalPath,
        country: s.countryCode,
        category: s.categorySlug,
        score: s.viralScore,
        outlets: outletsOf([s]),
      })),
    events,
  };
}

/** Stories per category in each region, keys sorted so the file is stable. */
export function regionCategories(
  stories: readonly Story[],
): Record<string, Record<string, number>> {
  const byRegion = new Map<string, Story[]>();
  for (const s of stories) {
    const region = COUNTRY_BY_CODE.get(s.countryCode)?.region ?? 'Other';
    byRegion.set(region, [...(byRegion.get(region) ?? []), s]);
  }
  return Object.fromEntries(
    [...byRegion]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([region, list]) => [region, countBy(list, (s) => s.categorySlug)]),
  );
}

/**
 * The months whose files change: open days recomputed, frozen days kept, missing days
 * backfilled from whatever stories are still live.
 */
export function updateMonthlyStats(
  existing: readonly MonthStats[],
  all: readonly Story[],
  now: Date,
): MonthStats[] {
  const today = wibDay(now.toISOString());
  const openFrom = wibDay(new Date(now.getTime() - (OPEN_DAYS - 1) * 86_400_000).toISOString());
  const byMonth = new Map(existing.map((m) => [m.month, m]));
  const known = new Set(existing.flatMap((m) => m.days.map((d) => d.day)));
  const events = eventsByDay(all);
  const days = [...new Set(all.map((s) => wibDay(s.firstDetectedAt)))]
    .filter((d) => d <= today && (d >= openFrom || !known.has(d)))
    .sort();

  const changed = new Map<string, MonthStats>();
  // Frozen days written before `regions` existed get it once, from the stories still stored;
  // nothing else about a frozen day changes.
  for (const m of existing)
    for (const d of m.days) {
      if (d.regions || days.includes(d.day)) continue;
      const stories = all.filter((s) => wibDay(s.firstDetectedAt) === d.day);
      if (stories.length === 0) continue;
      const file = changed.get(m.month) ?? structuredClone(m);
      file.days = file.days.map((x) =>
        x.day === d.day ? { ...x, regions: regionCategories(stories) } : x,
      );
      file.updatedAt = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
      changed.set(m.month, file);
    }
  for (const day of days) {
    const month = day.slice(0, 7);
    const file = changed.get(month) ??
      structuredClone(byMonth.get(month)) ?? {
        version: STATS_VERSION,
        month,
        updatedAt: '',
        days: [],
      };
    file.days = [
      ...file.days.filter((d) => d.day !== day),
      statsDay(day, all, events.get(day)),
    ].sort((a, b) => a.day.localeCompare(b.day));
    file.updatedAt = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    changed.set(month, file);
  }
  return [...changed.values()];
}

export const statsDir = (root: string) => join(root, 'src', 'data', 'generated', 'stats');

export async function loadMonthlyStats(root: string): Promise<MonthStats[]> {
  const dir = statsDir(root);
  const files = await readdir(dir).catch(() => [] as string[]);
  return Promise.all(
    files
      .filter((f) => /^\d{4}-\d{2}\.json$/.test(f))
      .map(async (f) => JSON.parse(await readFile(join(dir, f), 'utf8')) as MonthStats),
  );
}

export async function writeMonthlyStats(root: string, months: readonly MonthStats[]) {
  if (!months.length) return;
  await mkdir(statsDir(root), { recursive: true });
  for (const m of months)
    await writeFile(join(statsDir(root), `${m.month}.json`), `${JSON.stringify(m, null, 1)}\n`);
}

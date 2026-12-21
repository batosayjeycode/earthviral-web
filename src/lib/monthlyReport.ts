/**
 * Monthly "Global Attention Report" (PLAN.md T3.3): figures for /reports/YYYY-MM/, computed
 * from the monthly stats archive (scripts/lib/builders/monthlyStats.ts, T3.4) only, so a
 * report stays the same after its stories retire. No AI here: the narrative is written in
 * src/content/reports/YYYY-MM.md (see reportProblems for when it is published).
 */
import type {
  MonthStats,
  StatsEvent,
  StatsStory,
} from '../../scripts/lib/builders/monthlyStats.ts';
import { COUNTRY_BY_CODE } from '../../scripts/lib/countries.ts';
import { CATEGORIES } from './taxonomy.ts';
import { WRITE_MARKER, DESCRIPTION_LENGTH, wordCount } from './weekly.ts';

/** Countries an event must reach to count as "fastest spreading". */
export const FASTEST_MIN_COUNTRIES = 5;
/** Highest-volume countries a "blindspot" event is checked against. */
export const BLINDSPOT_COUNTRIES = 5;
export const TOP_EVENTS = 10;
/** A published report's own writing must be at least this long. */
export const MIN_REPORT_WORDS = 150;

export interface Share {
  slug: string;
  name: string;
  count: number;
  /** Percent of the whole, rounded. */
  share: number;
}

export interface ReportCountry {
  code: string;
  name: string;
  region: string;
  stories: number;
  share: number;
  /** Cross-country events (2+ countries) the country's stories were part of. */
  events: number;
}

export interface ReportEvent extends StatsEvent {
  day: string;
  countryNames: string[];
}

export interface MonthlyReport {
  month: string;
  /** "December 2026". */
  label: string;
  days: number;
  stories: number;
  daily: Array<{ day: string; stories: number }>;
  categories: Share[];
  /** Category mix per region; null when any day of the month lacks region counts. */
  regions: Array<{ region: string; stories: number; categories: Share[] }> | null;
  countries: ReportCountry[];
  /** Cross-country events (2+ countries) that started this month. */
  eventCount: number;
  topEvents: ReportEvent[];
  fastest: ReportEvent | null;
  /** The widest event that some of the month's busiest countries never covered. */
  blindspot: { event: ReportEvent; missing: string[] } | null;
  topStories: StatsStory[];
}

const nameOf = (code: string) => COUNTRY_BY_CODE.get(code)?.name ?? code;
const pct = (n: number, of: number) => (of === 0 ? 0 : Math.round((100 * n) / of));

function shares(counts: Record<string, number>): Share[] {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return Object.entries(counts)
    .map(([slug, count]) => ({
      slug,
      name: CATEGORIES.find((c) => c.slug === slug)?.name ?? slug,
      count,
      share: pct(count, total),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

const add = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
};

export function monthLabel(month: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`));
}

export function monthlyReport(stats: MonthStats): MonthlyReport {
  const days = [...stats.days].sort((a, b) => a.day.localeCompare(b.day));
  const stories = days.reduce((n, d) => n + d.stories, 0);

  const categoryCounts: Record<string, number> = {};
  for (const d of days) add(categoryCounts, d.categories);

  const regions = days.every((d) => d.regions)
    ? (() => {
        const byRegion: Record<string, Record<string, number>> = {};
        for (const d of days)
          for (const [region, counts] of Object.entries(d.regions!))
            add((byRegion[region] ??= {}), counts);
        return Object.entries(byRegion)
          .map(([region, counts]) => ({
            region,
            stories: Object.values(counts).reduce((a, b) => a + b, 0),
            categories: shares(counts),
          }))
          .sort((a, b) => b.stories - a.stories);
      })()
    : null;

  const events = new Map<string, ReportEvent>();
  for (const d of days)
    for (const e of d.events)
      if (!events.has(e.id))
        events.set(e.id, { ...e, day: d.day, countryNames: e.countries.map(nameOf) });
  const allEvents = [...events.values()];

  const countryCounts: Record<string, number> = {};
  for (const d of days) add(countryCounts, d.countries);
  const countries = Object.entries(countryCounts)
    .map(([code, n]) => ({
      code,
      name: nameOf(code),
      region: COUNTRY_BY_CODE.get(code)?.region ?? 'Other',
      stories: n,
      share: pct(n, stories),
      events: allEvents.filter((e) => e.countries.includes(code)).length,
    }))
    .sort((a, b) => b.stories - a.stories || a.name.localeCompare(b.name));

  const widest = [...allEvents].sort(
    (a, b) =>
      b.countries.length - a.countries.length || b.outlets - a.outlets || a.id.localeCompare(b.id),
  );
  const fastest =
    allEvents
      .filter((e) => e.countries.length >= FASTEST_MIN_COUNTRIES)
      .sort(
        (a, b) => a.hoursToSpread - b.hoursToSpread || b.countries.length - a.countries.length,
      )[0] ?? null;

  const busiest = countries.slice(0, BLINDSPOT_COUNTRIES).map((c) => c.code);
  const blind = widest.find((e) => busiest.some((c) => !e.countries.includes(c)));
  const blindspot = blind
    ? { event: blind, missing: busiest.filter((c) => !blind.countries.includes(c)).map(nameOf) }
    : null;

  const topStories = [...new Map(days.flatMap((d) => d.top).map((s) => [s.id, s])).values()]
    .sort((a, b) => b.score - a.score || b.outlets - a.outlets || a.id.localeCompare(b.id))
    .slice(0, 10);

  return {
    month: stats.month,
    label: monthLabel(stats.month),
    days: days.length,
    stories,
    daily: days.map((d) => ({ day: d.day, stories: d.stories })),
    categories: shares(categoryCounts),
    regions,
    countries,
    eventCount: allEvents.length,
    topEvents: widest.slice(0, TOP_EVENTS),
    fastest,
    blindspot,
    topStories,
  };
}

/** CSV of the country table: one row per country, the month's busiest first. */
export function countriesCsv(r: MonthlyReport): string {
  const cell = (v: string | number) =>
    /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const rows = [
    [
      'country_code',
      'country',
      'region',
      'stories',
      'share_of_stories_pct',
      'cross_country_events',
    ],
    ...r.countries.map((c) => [c.code, c.name, c.region, c.stories, c.share, c.events]),
  ];
  return `${rows.map((row) => row.map(cell).join(',')).join('\n')}\n`;
}

export interface ReportArticleInput {
  title: string;
  description: string;
  draft: boolean;
  body: string;
}

/** Why a report's writing can't be published yet; empty when it can. */
export function reportProblems(a: ReportArticleInput): string[] {
  const problems: string[] = [];
  if (a.draft) problems.push('draft: true');
  for (const [field, text] of [
    ['title', a.title],
    ['description', a.description],
    ['body', a.body],
  ] as const)
    if (text.includes(WRITE_MARKER)) problems.push(`${field} still has a ${WRITE_MARKER}…] prompt`);
  const words = wordCount(a.body);
  if (words < MIN_REPORT_WORDS) problems.push(`${words} words (at least ${MIN_REPORT_WORDS})`);
  const d = a.description.length;
  if (d < DESCRIPTION_LENGTH.min || d > DESCRIPTION_LENGTH.max)
    problems.push(
      `description is ${d} characters (${DESCRIPTION_LENGTH.min}–${DESCRIPTION_LENGTH.max})`,
    );
  return problems;
}

/**
 * Postable social graphics for one day (PLAN.md T2.3):
 *
 *   npm run social:cards                    # the latest finished day (WIB)
 *   npm run social:cards -- --day 2026-12-18
 *
 * Writes PNGs (1080×1350) to social-out/<day>/ (git-ignored), from the stored stories only:
 *  - attention-map.png: the day's map and totals from the stats archive (stats/YYYY-MM.json:
 *    what EarthViral reported that day, including stories retired or merged since), and its
 *    Top 5 as the digest page shows it;
 *  - spread-<story>.png and framing-<story>.png: each event in 3+ countries that started that
 *    day ("How the world covers it"), biggest first, at most MAX_EVENTS.
 * Nothing is AI-written; quoted headlines are outlets' own. Not part of the build or deploy.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COUNTRY_BY_CODE } from './lib/countries.ts';
import { loadExistingClusters } from './lib/builders/writeStaticJson.ts';
import { framingEvents } from './lib/intelligence/generateFramingNotes.ts';
import { attentionMapCard, framingCard, renderable, spreadCard } from './lib/social/socialCards.ts';
import { coverageComparison } from '../src/lib/coverageComparison.ts';
import { buildDigestDays, formatDayLong, wibDay } from '../src/lib/digest.ts';
import { alsoCoveredIn } from '../src/lib/globalTrending.ts';
import { countedSources } from '../src/lib/publisherPolicy.ts';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MAX_EVENTS = 5;

const started = performance.now();
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const all = await loadExistingClusters();
const days = buildDigestDays(all);
// Today (WIB) is still being reported: by default, the latest finished day.
const today = wibDay(new Date().toISOString());
const day = arg('day') ?? days.find((d) => d.day < today)?.day;
if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error('Usage: npm run social:cards -- [--day YYYY-MM-DD]');
  process.exit(1);
}
const digest = days.find((d) => d.day === day);
if (!digest) {
  console.error(`No digest for ${day}: it needs at least 10 stories first reported that day.`);
  process.exit(1);
}

const outlets = (stories: readonly ViralClusterStaticRecord[]) =>
  new Set(stories.flatMap((s) => countedSources(s.sources).map((x) => x.publisherName))).size;
const dateLabel = formatDayLong(day);
const dir = join(ROOT, 'social-out', day);
mkdirSync(dir, { recursive: true });
const written: string[] = [];
const save = (name: string, png: Uint8Array) => {
  writeFileSync(join(dir, name), png);
  written.push(name);
};

// 1. Attention map: stories first reported that day, by country. The archive keeps the day's
// record after its stories retire; the stored stories are the fallback for a day not in it.
const statsFile = join(ROOT, 'src', 'data', 'generated', 'stats', `${day.slice(0, 7)}.json`);
const archived = existsSync(statsFile)
  ? (
      JSON.parse(readFileSync(statsFile, 'utf8')) as {
        days: Array<{ day: string; stories: number; countries: Record<string, number> }>;
      }
    ).days.find((d) => d.day === day)
  : undefined;
const byCountry: Record<string, number> = archived?.countries ?? {};
if (!archived)
  for (const c of all.filter((x) => wibDay(x.firstDetectedAt) === day))
    byCountry[c.countryCode] = (byCountry[c.countryCode] ?? 0) + 1;
const counts = new Map<string, number>();
for (const [code, n] of Object.entries(byCountry)) {
  const iso = COUNTRY_BY_CODE.get(code)?.isoNumeric;
  if (iso) counts.set(iso, (counts.get(iso) ?? 0) + n);
}
const storyCount = Object.values(byCountry).reduce((a, b) => a + b, 0);
save(
  'attention-map.png',
  await attentionMapCard({
    dateLabel,
    counts,
    top: digest.stories.slice(0, 5).map((s) => ({
      countryCode: s.countryCode,
      headline: s.headline,
      outlets: outlets([s]),
      alsoIn: alsoCoveredIn(s, all).length,
    })),
    storyCount,
    countryCount: Object.keys(byCountry).length,
  }),
);

// 2–3. Events in 3+ countries that started that day.
const byId = new Map(all.map((c) => [c.id, c]));
const events = framingEvents(all, 0)
  .filter((e) => wibDay(e.stories.map((s) => s.firstDetectedAt).sort()[0]!) === day)
  .slice(0, MAX_EVENTS);
let framingSkipped = 0;
for (const event of events) {
  const seed = byId.get(event.id)!;
  const rows = coverageComparison(seed, all);
  const origin = rows[0]!.story;
  save(
    `spread-${seed.slug}.png`,
    await spreadCard({
      headline: origin.headline,
      dateLabel,
      totalOutlets: outlets(rows.map((r) => r.story)),
      rows: rows.map((r) => ({
        countryCode: r.story.countryCode,
        countryName: r.story.countryName,
        hours: r.hoursAfterOrigin,
        outlets: r.outlets,
      })),
    }),
  );
  // Three countries whose quoted headline the fonts can draw, most outlets first, shown in
  // the order coverage started.
  const quotable = rows
    .filter((r) => r.headline && renderable(r.headline.articleTitle))
    .sort((a, b) => b.outlets - a.outlets)
    .slice(0, 3)
    .sort((a, b) => a.hoursAfterOrigin - b.hoursAfterOrigin);
  if (quotable.length < 3) {
    framingSkipped++;
    continue;
  }
  save(
    `framing-${seed.slug}.png`,
    await framingCard({
      title: origin.headline,
      dateLabel,
      items: quotable.map((r) => ({
        countryCode: r.story.countryCode,
        countryName: r.story.countryName,
        publisherName: r.headline!.publisherName,
        headline: r.headline!.articleTitle,
      })),
    }),
  );
}

console.log(
  `Social cards for ${dateLabel} → social-out/${day}/ (map and totals: ${archived ? 'stats archive' : 'stored stories'})`,
);
for (const name of written) console.log(`  ${name}`);
if (!events.length) console.log('  (no event in 3+ countries started that day: map card only)');
if (framingSkipped)
  console.log(
    `  ${framingSkipped} event(s) without a framing card: fewer than 3 quotable headlines`,
  );
console.log(`Done in ${((performance.now() - started) / 1000).toFixed(1)} s`);

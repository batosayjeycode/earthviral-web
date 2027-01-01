/**
 * Rebuild the cross-country events of a month's frozen days in the stats archive, with
 * AI-confirmed matches (src/lib/crossCountry.ts, intelligence/crossCountryReview.ts).
 *
 * Why: until January 2027 events came from word and tag overlap alone, and about a third of
 * December 2026's joined different stories. A frozen day is never recomputed by the batch, and
 * most of its stories have retired, so this script takes each retired story's last version from
 * git history, lets the two judges decide every proposed pair, and rewrites only the days'
 * `events`. Story counts, categories and top stories are kept as the batch wrote them.
 *
 *   node --env-file=.env scripts/rebuild-month-events.ts 2026-12 [--dry-run]
 *
 * Verdicts on pairs with retired stories are kept in scripts/data/cross-country-reviews-YYYY-MM.json
 * (the batch prunes those from its own file), so a rerun judges only new pairs.
 */
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  crossCountryPairKey,
  proposedCrossCountryPairs,
  useCrossCountryReviews,
  type CrossCountryReviews,
} from '../src/lib/crossCountry.ts';
import { wibDay } from '../src/lib/digest.ts';
import { withListedFirstDetected } from '../src/lib/spread.ts';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';
import { eventsByDay, loadMonthlyStats, writeMonthlyStats } from './lib/builders/monthlyStats.ts';
import {
  ROOT,
  loadCrossCountryReviews,
  loadExistingClusters,
  loadRetiredStories,
} from './lib/builders/writeStaticJson.ts';
import { applyReviewedSources, loadReviewedSources } from './lib/builders/reviewedSources.ts';
import { reviewCrossCountry } from './lib/intelligence/crossCountryReview.ts';
import {
  aiCredentials,
  geminiCheckModel,
  requestModelJson,
  type JsonPrompt,
} from './lib/intelligence/generateAiSummaries.ts';

type Story = ViralClusterStaticRecord;

const month = process.argv.find((a) => /^\d{4}-\d{2}$/.test(a));
const dryRun = process.argv.includes('--dry-run');
if (!month) throw new Error('Usage: rebuild-month-events.ts YYYY-MM [--dry-run]');

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

// Stories that could join an event starting this month: first seen from a week before it to a
// week after it (MATCH_DAYS and the long-running rule reach a few days either side).
const [y, m] = month.split('-').map(Number) as [number, number];
const from = new Date(Date.UTC(y, m - 1, 1) - 7 * 86_400_000).toISOString().slice(0, 10);
const to = new Date(Date.UTC(y, m, 1) + 7 * 86_400_000).toISOString().slice(0, 10);
const inRange = (s: Story) => {
  const d = s.firstDetectedAt.slice(0, 10);
  return d >= from && d < to;
};

// A retired story that redirects to another story was a duplicate, a re-filed copy or a
// drifted URL with a clean version: that story stands for it, so it is left out.
const redirectsToStory = new Set(
  (await loadRetiredStories()).filter((r) => r.redirectTo.startsWith('/news/')).map((r) => r.path),
);

const byId = new Map<string, Story>();
for (const s of await loadExistingClusters()) if (inRange(s)) byId.set(s.id, s);
const live = byId.size;

// Each deleted story file's last version: the parent of the commit that deleted it.
const log = git(
  'log',
  `--since=${from}`,
  '--diff-filter=D',
  '--name-only',
  '--format=@%H',
  '--',
  'src/data/generated/clusters',
);
let commit = '';
let recovered = 0;
for (const line of log.split('\n')) {
  if (line.startsWith('@')) commit = line.slice(1);
  else if (line.endsWith('.json')) {
    let story: Story;
    try {
      story = JSON.parse(git('show', `${commit}^:${line}`)) as Story;
    } catch {
      continue;
    }
    if (!inRange(story) || byId.has(story.id) || redirectsToStory.has(story.canonicalPath))
      continue;
    byId.set(story.id, story);
    recovered++;
  }
}
const all = [...byId.values()];
// As the batch does: drop hand-reviewed unrelated sources, then date each story by the
// earliest report it still lists (an off-topic early source would start an event too soon).
const cleaned = applyReviewedSources(all, loadReviewedSources()).removed.size;
for (const s of all)
  s.firstDetectedAt = withListedFirstDetected(s).firstDetectedAt.replace(/\.\d{3}Z$/, 'Z');
if (cleaned) console.log(`  reviewed unrelated sources removed from ${cleaned} stories`);
console.log(
  `${all.length} stories first seen ${from} to ${to}: ${live} live, ${recovered} from git`,
);

// Judge every proposed pair not judged yet (the batch's file first, then this month's).
const monthFile = join(ROOT, 'scripts', 'data', `cross-country-reviews-${month}.json`);
let monthReviews: CrossCountryReviews = {};
try {
  monthReviews = JSON.parse(await readFile(monthFile, 'utf8')) as CrossCountryReviews;
} catch {
  // first run
}
const judges: Array<(p: JsonPrompt) => Promise<unknown>> = [];
if (process.env.GEMINI_API_KEY)
  judges.push((p) =>
    requestModelJson('gemini', p, { ...aiCredentials('gemini'), model: geminiCheckModel() }),
  );
if (process.env.OPENAI_API_KEY) judges.push((p) => requestModelJson('openai', p));
if (judges.length < 2) throw new Error('Both GEMINI_API_KEY and OPENAI_API_KEY are needed');

const pairs = proposedCrossCountryPairs(all);
let reviews: CrossCountryReviews = { ...(await loadCrossCountryReviews()), ...monthReviews };
for (;;) {
  const { reviews: next, stats } = await reviewCrossCountry(pairs, reviews, new Date(), {
    judges,
  });
  reviews = next;
  console.log(`  judged: ${JSON.stringify(stats)}`);
  if (stats.unjudged === 0 || stats.same + stats.different + stats.disputed === 0) break;
}
const keys = new Set(pairs.map(([a, b]) => crossCountryPairKey(a, b)));
monthReviews = Object.fromEntries(
  Object.entries(reviews)
    .filter(([k]) => keys.has(k))
    .sort(([a], [b]) => a.localeCompare(b)),
);

// Rewrite the events of the month's days.
useCrossCountryReviews(reviews);
const events = eventsByDay(all);

// Hand-reviewed event headlines (scripts/data/event-headlines-reviewed.json, keyed by a member
// story id): an event is named after its top story, whose headline can describe a later
// development that the other countries never reported.
const headlines = JSON.parse(
  await readFile(join(ROOT, 'scripts', 'data', 'event-headlines-reviewed.json'), 'utf8'),
) as Record<string, string>;
for (const list of events.values())
  for (const e of list) {
    const id = e.stories.find((x) => headlines[x]);
    if (id) e.headline = headlines[id]!;
  }
const stats = await loadMonthlyStats(ROOT);
const file = stats.find((s) => s.month === month);
if (!file) throw new Error(`No stats archive for ${month}`);
const count = (list: { countries: string[] }[]) =>
  `${list.length} events, ${list.filter((e) => e.countries.length >= 3).length} in 3+ countries`;
const before = file.days.flatMap((d) => d.events);
file.days = file.days.map((d) => ({ ...d, events: events.get(d.day) ?? [] }));
const after = file.days.flatMap((d) => d.events);
console.log(`${month}: ${count(before)} → ${count(after)}`);
for (const d of file.days)
  for (const e of d.events.filter((x) => x.countries.length >= 3))
    console.log(`  ${d.day} ${e.countries.join(',')} ${e.hoursToSpread}h ${e.headline}`);
const outside = [...events.keys()].filter(
  (d) => d.startsWith(month) && !file.days.some((x) => x.day === d),
);
if (outside.length) console.log(`  (no archive day for ${outside.join(', ')}: not written)`);
if (wibDay(new Date().toISOString()) <= `${month}-31`)
  console.log('  note: the month is not over; the batch still recomputes its open days');

if (!dryRun) {
  await writeMonthlyStats(ROOT, [file]);
  await writeFile(monthFile, `${JSON.stringify(monthReviews, null, 2)}\n`);
  console.log(`Wrote the ${month} archive and ${monthFile}`);
}

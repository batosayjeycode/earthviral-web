/**
 * One-off migration: remove unrelated articles from stories' source lists.
 *
 *   npm run prune:sources               # prune + rewrite generated data
 *   npm run prune:sources -- --dry-run  # report only
 *
 * Before #52 / #55, headlines sharing only function words, weekdays, ages or amounts could
 * join a story ("les … ont … du", "neste domingo", "-year-old", "Rs … crore"), so some
 * source lists filled with unrelated news: 20 "Rs … crore" headlines (box office, a jewellery
 * heist…) on an INS Betwa refit story, 21 French "au …" headlines on a Saudi–Yemen story.
 * The pipeline no longer attaches them, but the stored ones stay.
 *
 * Candidates were found by seeding each story's related sources from its identity (slug,
 * headline, SEO title, entity tags) and spreading through source-to-source keyword overlap
 * (≥ 2 shared keywords, or 1 keyword used in ≤ 15 stories, i.e. a name). Sources reached by
 * neither were reviewed by hand; same-topic coverage without a shared keyword (COP31 items on
 * the COP31 story) was kept. Only the article URLs listed in
 * scripts/data/unrelated-sources-reviewed.json are removed, and a story always keeps at least
 * one source. Text, dates and related-story links are left as they are.
 */
import {
  loadBatchMeta,
  loadExistingClusters,
  loadRetiredStories,
  writeStaticJson,
} from './lib/builders/writeStaticJson.ts';
import { applyReviewedSources, loadReviewedSources } from './lib/builders/reviewedSources.ts';

const dryRun = process.argv.includes('--dry-run');

async function main() {
  const meta = await loadBatchMeta();
  if (!meta || meta.isSeed) throw new Error('No real batch data to migrate.');
  const existing = await loadExistingClusters();
  const reviewed = loadReviewedSources();
  const live = new Set(existing.map((c) => c.canonicalPath));
  const notLive = Object.keys(reviewed).filter((path) => !live.has(path));
  const { removed, keptWhole } = applyReviewedSources(existing, reviewed);
  for (const [path, n] of removed) console.log(`  ${path}: −${n}`);
  const total = [...removed.values()].reduce((a, b) => a + b, 0);
  console.log(`  removed ${total} unrelated sources from ${removed.size} stories`);
  if (notLive.length)
    console.log(`  ${notLive.length} reviewed stories no longer live: ${notLive.join(', ')}`);
  if (keptWhole.length)
    console.log(`  left unchanged (would have no sources left): ${keptWhole.join(', ')}`);
  if (dryRun) return console.log('(dry run — nothing written)');

  await writeStaticJson({
    clusters: existing,
    retired: await loadRetiredStories(),
    batchId: meta.batchId,
    generatedAt: new Date(meta.generatedAt),
    nextUpdateAt: new Date(meta.nextUpdateAt),
    isSeed: false,
    ...(meta.pipeline ? { pipeline: meta.pipeline } : {}),
  });
  console.log('✔ written.');
}

await main();

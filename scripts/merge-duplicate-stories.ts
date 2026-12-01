/**
 * One-off migration: merge published stories that cover the same event.
 *
 *   npm run merge:duplicates               # merge + rewrite generated data
 *   npm run merge:duplicates -- --dry-run  # report only
 *
 * The pipeline merges duplicates whose AI headlines are near-identical (mergeDuplicates.ts),
 * but differently worded pairs got through ("Italian Data Authority Imposes Large Fine
 * Against Meta Over Photos" / "Italian Authorities Impose Massive Fine On Meta Over Photo
 * Access"). Keyword rules can't separate those from different events with similar wording
 * ("Andreeva secures WTA semifinal spot" / "… title"), so the pairs to merge were reviewed by
 * hand (scripts/data/duplicate-stories-reviewed.json). Each group is merged exactly as the
 * pipeline would: the story whose URL best fits its headline survives (then the earliest),
 * absorbs the others' sources, and the others 301 to it.
 *
 * The batch pipeline commits new data every 3 hours, so run this on top of the latest data
 * right before merging (re-running is safe: merged stories are gone, their pairs skipped).
 */
import { readFileSync } from 'node:fs';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';
import { dynamicHubs } from '../src/lib/hubs.ts';
import { mergeDuplicateStories } from './lib/intelligence/mergeDuplicates.ts';
import { buildInternalLinks } from './lib/intelligence/buildInternalLinks.ts';
import {
  livePagePaths,
  loadBatchMeta,
  loadExistingClusters,
  loadRetiredStories,
  mergeRetired,
  writeStaticJson,
} from './lib/builders/writeStaticJson.ts';

const dryRun = process.argv.includes('--dry-run');
const REVIEWED_FILE = new URL('./data/duplicate-stories-reviewed.json', import.meta.url);

/** Group reviewed pairs (union-find): "A=B" and "B=C" put A, B and C in one group. */
export function groupPairs(pairs: string[][]): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (p: string): string => {
    const q = parent.get(p) ?? p;
    if (q === p) return p;
    const root = find(q);
    parent.set(p, root);
    return root;
  };
  for (const [a, ...rest] of pairs)
    for (const b of rest) {
      const [ra, rb] = [find(a!), find(b!)];
      if (ra !== rb) parent.set(rb, ra);
    }
  const group = new Map<string, string>();
  for (const p of pairs.flat()) group.set(p, find(p));
  return group;
}

async function main() {
  const meta = await loadBatchMeta();
  if (!meta || meta.isSeed) throw new Error('No real batch data to migrate.');
  const at = new Date(meta.generatedAt);
  const existing = await loadExistingClusters();
  const pairs = JSON.parse(readFileSync(REVIEWED_FILE, 'utf8')) as string[][];
  const group = groupPairs(pairs);
  const live = new Set(existing.map((c) => c.canonicalPath));
  const gone = [...group.keys()].filter((p) => !live.has(p));
  if (gone.length)
    console.log(`  ${gone.length} reviewed stories no longer live (skipped): ${gone.join(', ')}`);

  const same = (a: ViralClusterStaticRecord, b: ViralClusterStaticRecord) => {
    const ga = group.get(a.canonicalPath);
    return ga !== undefined && ga === group.get(b.canonicalPath);
  };
  const { records, merges } = mergeDuplicateStories(existing, () => false, {}, same);
  console.log(`  ${merges.length} stories merged into ${new Set(merges.map((m) => m.into)).size}:`);
  for (const m of merges)
    console.log(
      `    ${m.from.canonicalPath}\n      → ${m.into.canonicalPath}  ("${m.into.headline}")`,
    );
  if (dryRun) return console.log('(dry run — nothing written)');

  const retired = mergeRetired(
    await loadRetiredStories(),
    merges.map((m) => ({
      path: m.from.canonicalPath,
      redirectTo: m.into.canonicalPath,
      retiredAt: meta.generatedAt,
    })),
    livePagePaths(records),
    at,
    new Set(dynamicHubs(records).keys()),
  );
  buildInternalLinks(records, at);
  await writeStaticJson({
    clusters: records,
    retired,
    batchId: meta.batchId,
    generatedAt: at,
    nextUpdateAt: new Date(meta.nextUpdateAt),
    isSeed: false,
    ...(meta.pipeline ? { pipeline: meta.pipeline } : {}),
  });
  console.log(`✔ Merged ${merges.length} stories.`);
}

if (import.meta.main) await main();

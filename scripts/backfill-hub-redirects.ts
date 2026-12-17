/**
 * One-off migration: 301-redirect hub pages that were removed before the batch pipeline
 * started redirecting them.
 *
 *   npm run backfill:hub-redirects               # add the redirects
 *   npm run backfill:hub-redirects -- --dry-run  # report only
 *
 * Until Dec 2026 a topic page that fell under MIN_TOPIC_STORIES, a country × category hub
 * that emptied, or a shortened country archive simply stopped being built, so every URL
 * Google had found for it turned into a 404. This replays the committed cluster data in git
 * history, collects every hub page that ever existed, and redirects those not live now to
 * the nearest live hub (the batch pipeline does the same for each new batch from here on).
 *
 * The batch pipeline commits new data every 3 hours, so run this on top of the latest data
 * right before merging (re-running is safe: existing redirects are kept, live pages skipped).
 */
import { execFileSync } from 'node:child_process';
import { dynamicHubs, hubRedirectTarget } from '../src/lib/hubs.ts';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';
import {
  ROOT,
  livePagePaths,
  loadBatchMeta,
  loadExistingClusters,
  loadRetiredStories,
  mergeRetired,
  writeRetiredStories,
} from './lib/builders/writeStaticJson.ts';

const dryRun = process.argv.includes('--dry-run');
const CLUSTERS_GIT_PATH = 'src/data/generated/clusters';
const git = (args: string[], input?: string) =>
  execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });

/** Parse a `git cat-file --batch` stream into blob sha → content. */
function readBlobs(shas: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (shas.length === 0) return out;
  const buf = Buffer.from(
    execFileSync('git', ['cat-file', '--batch'], {
      cwd: ROOT,
      input: `${shas.join('\n')}\n`,
      maxBuffer: 1024 * 1024 * 1024,
    }),
  );
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(10, pos);
    const [sha, , size] = buf.toString('utf8', pos, nl).split(' ');
    const start = nl + 1;
    const end = start + Number(size);
    out.set(sha!, buf.toString('utf8', start, end));
    pos = end + 1; // trailing newline after each object
  }
  return out;
}

/** Every hub page that existed at any committed batch → preferred redirect target (latest wins). */
function hubsInHistory(): Map<string, string> {
  const commits = git(['log', '--reverse', '--format=%H', '--', CLUSTERS_GIT_PATH])
    .split('\n')
    .filter(Boolean);
  const blobCache = new Map<string, ViralClusterStaticRecord>();
  const seen = new Map<string, string>();
  for (const [i, commit] of commits.entries()) {
    const tree = git(['ls-tree', '-r', commit, '--', CLUSTERS_GIT_PATH])
      .split('\n')
      .filter((l) => l.endsWith('.json'))
      .map((l) => l.split(/\s+/)[2]!);
    const missing = [...new Set(tree.filter((sha) => !blobCache.has(sha)))];
    for (const [sha, raw] of readBlobs(missing)) {
      try {
        blobCache.set(sha, JSON.parse(raw) as ViralClusterStaticRecord);
      } catch {
        // unparsable historical file: ignore
      }
    }
    const clusters = tree.map((sha) => blobCache.get(sha)).filter((c) => c !== undefined);
    // Older data may predate a field; a record without the basics can't define hubs.
    const usable = clusters.filter(
      (c) => c.countryCode && c.countrySlug && c.categorySlug && Array.isArray(c.entityTags),
    );
    for (const [path, target] of dynamicHubs(usable)) seen.set(path, target);
    if ((i + 1) % 50 === 0) console.log(`  replayed ${i + 1}/${commits.length} commits…`);
  }
  return seen;
}

async function main() {
  const meta = await loadBatchMeta();
  if (!meta || meta.isSeed) throw new Error('No real batch data to migrate.');
  const at = new Date(meta.generatedAt);
  const current = await loadExistingClusters();
  const liveHubs = new Set(dynamicHubs(current).keys());
  const livePaths = livePagePaths(current);

  console.log('▶ Replaying cluster history…');
  const history = hubsInHistory();
  const previous = await loadRetiredStories();
  const already = new Set(previous.map((r) => r.path));
  const added = [...history]
    .filter(([path]) => !livePaths.has(path) && !already.has(path))
    .map(([path, preferred]) => ({
      path,
      redirectTo: hubRedirectTarget(preferred, liveHubs),
      retiredAt: meta.generatedAt,
    }));
  const merged = mergeRetired(previous, added, livePaths, at, liveHubs);

  const byKind = new Map<string, number>();
  for (const r of added) {
    const kind = r.path.startsWith('/topic/')
      ? 'topic'
      : r.path.includes('/archive/')
        ? 'country archive'
        : r.path.split('/').length > 4
          ? 'country × category'
          : 'country';
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
  }
  console.log(`  hub pages in history: ${history.size}, live now: ${liveHubs.size}`);
  console.log(
    `  new redirects: ${added.length} (${[...byKind].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'})`,
  );
  for (const r of added.slice(0, 15)) console.log(`    ${r.path} → ${r.redirectTo}`);
  console.log(`  redirect list: ${previous.length} → ${merged.length}`);
  if (merged.length < previous.length + added.length)
    console.log('  note: the list is capped; the oldest redirects were dropped to fit');

  if (dryRun) {
    console.log('(dry run — nothing written)');
    return;
  }
  await writeRetiredStories(merged);
  console.log('✔ Wrote src/data/generated/retired-stories.json and public/_redirects');
}

await main();

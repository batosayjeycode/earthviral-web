/**
 * One-off migration: restore published stories that drifted onto another event.
 *
 *   npm run restore:drifted                      # restore + rewrite generated data
 *   npm run restore:drifted -- --dry-run         # report only
 *   npm run restore:drifted -- --report out.tsv  # also write the review list
 *
 * Until Dec 2026 unrelated headlines could join a published story (French / Portuguese
 * function words counted as event keywords) and the AI rewrite then followed them, so some
 * URLs ended up describing a different event (/news/fr/gta-vi-record-breaking-sales/ → a
 * rugby match). The pipeline now prevents this (`keepsStoryEvent`), but already-drifted
 * pages stay wrong. This walks each live story's committed versions, finds the first rewrite
 * the guard would have blocked (or, for a slow drift, the last version still about the
 * original event), and restores that version's text and sources.
 *
 * `lastUpdatedBatchAt` is restored too: it is when the original event last had coverage, so
 * the story isn't shown as active with old news, and one past the retention window is retired
 * by the next batch (301 to its country page) like any other old story.
 *
 * The batch pipeline commits new data every 3 hours, so run this on top of the latest data
 * right before merging (re-running is safe: restored stories no longer count as drifted).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';
import { sharedEventKeywords } from './lib/intelligence/deduplicateAndCluster.ts';
import { looksForeign } from './lib/intelligence/text.ts';
import { isFallbackSummary } from '../src/lib/summary.ts';
import { buildInternalLinks } from './lib/intelligence/buildInternalLinks.ts';
import {
  RETENTION_DAYS,
  ROOT,
  loadBatchMeta,
  loadExistingClusters,
  livePagePaths,
  loadRetiredStories,
  mergeRetired,
  writeStaticJson,
} from './lib/builders/writeStaticJson.ts';
import { dynamicHubs } from '../src/lib/hubs.ts';
import { countOutlets } from '../src/lib/publisherPolicy.ts';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const reportPath = args.includes('--report') ? args[args.indexOf('--report') + 1] : undefined;
/**
 * Reviewed decisions, path → "restore" | "redirect" | a live story's path ("/news/…/"): redirect
 * there, to the same event under a URL that matches it. A "redirect" (or story path) applies to
 * any live listed story, detected or not: a story that was mixed from its first version has no
 * clean version for findDrift to find, but its URL still names another event. Keyword rules can't tell "same event,
 * reworded" ("Peltola wins Alaska seat" → "Trump moves to drop lawsuit over Peltola win")
 * from a real drift, so each detected story was checked by hand; only listed stories are
 * changed, and detected stories missing from the list are reported as left alone.
 */
const REVIEWED_FILE = new URL('./data/drifted-stories-reviewed.json', import.meta.url);
const CLUSTERS_GIT_PATH = 'src/data/generated/clusters';

/** Fields the AI writes; these (plus sources and the update time) are what drift changed. */
const TEXT_FIELDS = [
  'headline',
  'seoTitle',
  'metaDescription',
  'aiSummaryBullets',
  'aiContextParagraph',
  'whyItIsViral',
  'categorySlug',
  'categoryName',
  'entityTags',
] as const;

const git = (gitArgs: string[], input?: string) =>
  execFileSync('git', gitArgs, {
    cwd: ROOT,
    maxBuffer: 1024 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });

/** Every committed version of each story file, oldest first, consecutive duplicates dropped. */
function storyHistories(): Map<string, ViralClusterStaticRecord[]> {
  const livePaths = new Set(
    git(['ls-tree', '-r', '--name-only', 'HEAD', '--', CLUSTERS_GIT_PATH])
      .toString()
      .split('\n')
      .filter((l) => l.endsWith('.json')),
  );
  const commits = git(['log', '--reverse', '--format=%H', '--', CLUSTERS_GIT_PATH])
    .toString()
    .split('\n')
    .filter(Boolean);
  const lastSha = new Map<string, string>();
  const versions = new Map<string, string[]>(); // path → blob shas
  for (const commit of commits) {
    const tree = git(['ls-tree', '-r', commit, '--', CLUSTERS_GIT_PATH])
      .toString()
      .split('\n')
      .filter((l) => l.endsWith('.json'));
    for (const line of tree) {
      const [, , sha, path] = line.split(/\s+/);
      if (lastSha.get(path!) === sha) continue;
      lastSha.set(path!, sha!);
      versions.set(path!, [...(versions.get(path!) ?? []), sha!]);
    }
  }
  // Only stories that are live now matter; their history is still hundreds of MB, so read
  // the blobs in chunks.
  for (const path of [...versions.keys()]) if (!livePaths.has(path)) versions.delete(path);
  const shas = [...new Set([...versions.values()].flat())];
  const blobs = new Map<string, ViralClusterStaticRecord>();
  for (let i = 0; i < shas.length; i += 2_000) {
    const buf = git(['cat-file', '--batch'], `${shas.slice(i, i + 2_000).join('\n')}\n`);
    for (let pos = 0; pos < buf.length;) {
      const nl = buf.indexOf(10, pos);
      const [sha, , size] = buf.toString('utf8', pos, nl).split(' ');
      const end = nl + 1 + Number(size);
      try {
        blobs.set(sha!, JSON.parse(buf.toString('utf8', nl + 1, end)) as ViralClusterStaticRecord);
      } catch {
        // unparsable historical file: skip
      }
      pos = end + 1;
    }
  }
  const byPath = new Map<string, ViralClusterStaticRecord[]>();
  for (const [, list] of versions) {
    const records = list.map((sha) => blobs.get(sha)).filter((r) => r !== undefined);
    const last = records.at(-1);
    if (last) byPath.set(last.canonicalPath, records);
  }
  return byPath;
}

export interface DriftFinding {
  story: ViralClusterStaticRecord;
  /** The last committed version clearly about the story's own event (null: none found). */
  restoreFrom: ViralClusterStaticRecord | null;
  /** The first headline about another event. */
  driftedTo: string;
}

const isAiEnglish = (v: ViralClusterStaticRecord) =>
  !isFallbackSummary(v) && !looksForeign(v.headline);

/**
 * The version to restore for a live story, or null when it is still about its event.
 *
 * A story's identity is what it was published as: its URL slug, its first headline and its
 * first AI-written English headline (the first one is often the untranslated fallback).
 *   - Drifted: the current headline shares NO keyword with that identity. (One
 *     shared keyword is enough to count as the same story: "Kim travels to China" → "Kim and
 *     Xi strengthen ties" is an update, not a drift.)
 *   - Restored to: the last AI-written version of the first unbroken run sharing at least 2
 *     identity keywords, i.e. clearly about the original event. Versions sharing just one generic word ("price",
 *     "government") are already sliding ("Amul milk price hike" → "Nandini curd price cut")
 *     and are skipped. No such version → nothing safe to restore; the story is reported
 *     only.
 */
export function findDrift(
  history: ViralClusterStaticRecord[],
  current: ViralClusterStaticRecord,
): DriftFinding | null {
  const steps = history.filter((v, i) => i === 0 || v.headline !== history[i - 1]!.headline);
  if (steps.length < 2 || !isAiEnglish(current)) return null;
  // The slug and the first headline are fixed at publication. The first AI-written headline
  // helps when the first one is an untranslated fallback, but only if it clearly matches
  // them: when the AI first ran after the story had already drifted, it describes the drift.
  const published = `${current.slug.replace(/-\d+$/, '').replaceAll('-', ' ')} ${steps[0]!.headline}`;
  const firstAi = steps.find(isAiEnglish);
  const aiMatches =
    firstAi &&
    firstAi !== current &&
    sharedEventKeywords(published, firstAi.headline, current.countryCode) >= 2;
  // Published untranslated and no AI headline confirmed against it: an English rewrite can't
  // be compared with it ("Gempa M 5,7 Guncang Jepang" vs "Magnitude 5.7 Earthquake Hits…").
  if (!aiMatches && (isFallbackSummary(steps[0]!) || looksForeign(steps[0]!.headline))) return null;
  const identity = aiMatches ? `${published} ${firstAi.headline}` : published;
  // Headline only: on a rewrite the SEO title can keep the published names (keepStoryNames),
  // so "France National Basketball Team Qualifies…" still had the SEO title "GTA VI Record
  // Breaking Sales".
  const shared = (v: ViralClusterStaticRecord) =>
    sharedEventKeywords(identity, v.headline, current.countryCode);
  if (shared(current) > 0) return null;
  // The end of the first unbroken run of clearly on-topic AI versions: a later version that
  // matches again ("…Implements New Rail Schedules Starting December" on an "…Agreement In
  // December" story) is a coincidence on an already-drifted page, not the original event.
  // Prefer AI-written text; an English fallback version (noindex until resummarised) only
  // when the run has nothing better.
  const run: ViralClusterStaticRecord[] = [];
  for (const v of steps.filter((x) => !looksForeign(x.headline))) {
    if (v === current || shared(v) < 2) break;
    run.push(v);
  }
  const restoreFrom = run.findLast(isAiEnglish) ?? run.at(-1);
  return {
    story: current,
    restoreFrom: restoreFrom ?? null,
    driftedTo: steps.find((v) => isAiEnglish(v) && shared(v) === 0)!.headline,
  };
}

/**
 * Restored versions can predate the Nov 19 feed charset fix, when some source titles were
 * stored with U+FFFD for accented letters ("informa��es"). Those were repaired in place on
 * Nov 22 (commit 5355d3eb8a), so a later version of the same story holds the clean title.
 */
function cleanTitles(
  sources: ViralClusterStaticRecord['sources'],
  history: ViralClusterStaticRecord[],
): ViralClusterStaticRecord['sources'] {
  const clean = new Map<string, string>();
  for (const v of history)
    for (const s of v.sources)
      if (!s.articleTitle.includes('\uFFFD')) clean.set(s.articleUrl, s.articleTitle);
  return sources.map((s) =>
    s.articleTitle.includes('\uFFFD') && clean.has(s.articleUrl)
      ? { ...s, articleTitle: clean.get(s.articleUrl)! }
      : s,
  );
}

function restore(
  f: DriftFinding,
  from: ViralClusterStaticRecord,
  history: ViralClusterStaticRecord[],
): ViralClusterStaticRecord {
  const r: ViralClusterStaticRecord = structuredClone(f.story);
  for (const k of TEXT_FIELDS)
    (r as unknown as Record<string, unknown>)[k] = structuredClone(from[k]);
  r.sources = cleanTitles(structuredClone(from.sources), history);
  const garbled = r.sources.filter((s) => s.articleTitle.includes('\uFFFD')).length;
  if (garbled)
    throw new Error(`${r.canonicalPath}: ${garbled} restored source titles still garbled`);
  r.signalBreakdown.verifiedPublisherCount = countOutlets(r.sources);
  r.lastUpdatedBatchAt = from.lastUpdatedBatchAt;
  delete r.rising;
  return r;
}

async function main() {
  const meta = await loadBatchMeta();
  if (!meta || meta.isSeed) throw new Error('No real batch data to migrate.');
  const at = new Date(meta.generatedAt);
  const existing = await loadExistingClusters();
  console.log('▶ Reading story history…');
  const histories = storyHistories();

  const findings = existing
    .map((c) => {
      const h = histories.get(c.canonicalPath);
      return h ? findDrift(h, c) : null;
    })
    .filter((f): f is DriftFinding => f !== null)
    .sort((a, b) => a.story.canonicalPath.localeCompare(b.story.canonicalPath));

  // Restored to coverage past the retention window: the next batch retires it (301 to its
  // country page) anyway, so do that now. No version clearly about the original event: the
  // page can only be wrong, so it is retired the same way.
  const reviewed = JSON.parse(readFileSync(REVIEWED_FILE, 'utf8')) as Record<string, string>;
  const isRedirect = (d: string | undefined) => d === 'redirect' || !!d?.startsWith('/news/');
  const cutoff = at.getTime() - RETENTION_DAYS * 24 * 3_600_000;
  const outcome = (f: DriftFinding) => {
    const decision = reviewed[f.story.canonicalPath];
    if (!decision) return 'leave (not a drift on review)';
    if (isRedirect(decision) || !f.restoreFrom) return 'redirect (no clean on-topic version)';
    return Date.parse(f.restoreFrom.lastUpdatedBatchAt) < cutoff
      ? `redirect (original coverage > ${RETENTION_DAYS} days old)`
      : 'restore';
  };
  const toRestore = findings.filter((f) => outcome(f) === 'restore');
  const detected = new Set(findings.map((f) => f.story.canonicalPath));
  // Reviewed redirects of live stories findDrift doesn't report (no clean earlier version).
  const undetected = existing
    .filter((c) => !detected.has(c.canonicalPath) && isRedirect(reviewed[c.canonicalPath]))
    .map((c): DriftFinding => ({ story: c, restoreFrom: null, driftedTo: c.headline }));
  const toRedirect = [...findings.filter((f) => outcome(f).startsWith('redirect')), ...undetected];
  const live = new Set(existing.map((c) => c.canonicalPath));
  const stale = Object.keys(reviewed).filter((p) => !detected.has(p) && !live.has(p));
  console.log(
    `  ${findings.length} detected: ${toRestore.length} restore, ${toRedirect.length - undetected.length} redirect, ${findings.length - toRestore.length - toRedirect.length + undetected.length} left alone; ${undetected.length} more reviewed redirects of stories with no clean version`,
  );
  for (const f of undetected)
    console.log(
      `  ${f.story.canonicalPath}  [redirect (reviewed)]\n      now:      ${f.story.headline}`,
    );
  if (stale.length)
    console.log(
      `  ${stale.length} reviewed stories no longer detected (already fixed or gone): ${stale.join(', ')}`,
    );
  for (const f of findings)
    console.log(
      `  ${f.story.canonicalPath}  [${outcome(f)}]\n      now:      ${f.story.headline}` +
        (f.restoreFrom
          ? `\n      restore:  ${f.restoreFrom.headline}  (${f.restoreFrom.lastUpdatedBatchAt.slice(0, 10)}, ${f.restoreFrom.sources.length} sources)`
          : ''),
    );

  if (reportPath) {
    const rows = findings.map((f) =>
      [
        f.story.canonicalPath,
        outcome(f),
        f.story.headline,
        f.driftedTo,
        f.restoreFrom?.headline ?? '',
        f.restoreFrom?.lastUpdatedBatchAt ?? '',
        f.restoreFrom?.sources.length ?? '',
      ].join('\t'),
    );
    writeFileSync(
      reportPath,
      `${['path', 'outcome', 'headline_now', 'first_drifted_headline', 'restored_headline', 'restored_last_update', 'restored_sources'].join('\t')}\n${rows.join('\n')}\n`,
    );
    console.log(`  report → ${reportPath}`);
  }
  if (dryRun) return console.log('(dry run — nothing written)');

  const restored = new Map(
    toRestore.map((f) => [
      f.story.canonicalPath,
      restore(f, f.restoreFrom!, histories.get(f.story.canonicalPath)!),
    ]),
  );
  const redirected = new Set(toRedirect.map((f) => f.story.canonicalPath));
  // A reviewed story target, if it stays live; otherwise the country page.
  const target = (f: DriftFinding) => {
    const d = reviewed[f.story.canonicalPath];
    return d?.startsWith('/news/') && live.has(d) && !redirected.has(d)
      ? d
      : `/country/${f.story.countrySlug}/`;
  };
  const all = existing
    .filter((c) => !redirected.has(c.canonicalPath))
    .map((c) => restored.get(c.canonicalPath) ?? c);
  const retired = mergeRetired(
    await loadRetiredStories(),
    toRedirect.map((f) => ({
      path: f.story.canonicalPath,
      redirectTo: target(f),
      retiredAt: meta.generatedAt,
    })),
    livePagePaths(all),
    at,
    new Set(dynamicHubs(all).keys()),
  );
  buildInternalLinks(all, at);
  await writeStaticJson({
    clusters: all,
    retired,
    batchId: meta.batchId,
    generatedAt: at,
    nextUpdateAt: new Date(meta.nextUpdateAt),
    isSeed: false,
    ...(meta.pipeline ? { pipeline: meta.pipeline } : {}),
  });
  console.log(`✔ Restored ${restored.size} stories, redirected ${redirected.size}.`);
}

if (import.meta.main) await main();

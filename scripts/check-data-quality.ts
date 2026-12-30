/**
 * Data-quality watchdog for a batch (run by .github/workflows/update-viral-batch.yml).
 *
 *   node scripts/check-data-quality.ts                     # previous batch (HEAD) vs data on disk
 *   node scripts/check-data-quality.ts --base A --head B   # two commits, e.g. to review a past batch
 *
 * Never fails the run: it reports. With GITHUB_OUTPUT set (Actions) it writes `alert` and
 * `summary` outputs and data-quality-report.md for the `data-quality` issue.
 */
import { execFileSync } from 'node:child_process';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';
import {
  ROOT,
  loadDuplicateReviews,
  loadExistingClusters,
} from './lib/builders/writeStaticJson.ts';
import { DEFAULT_THRESHOLDS, evaluateDataQuality } from './lib/dataQuality.ts';
import type { Reviews } from './lib/intelligence/duplicateReview.ts';

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const CLUSTERS = 'src/data/generated/clusters';

/** All stories as committed at `rev`. */
function storiesAt(rev: string): ViralClusterStaticRecord[] {
  const git = (a: string[], input?: string) =>
    execFileSync('git', a, { cwd: ROOT, maxBuffer: 1 << 30, ...(input ? { input } : {}) });
  const files = git(['ls-tree', '-r', '--name-only', rev, '--', CLUSTERS])
    .toString()
    .split('\n')
    .filter((f) => f.endsWith('.json'));
  if (!files.length) return [];
  const buf = git(['cat-file', '--batch'], `${files.map((f) => `${rev}:${f}`).join('\n')}\n`);
  const out: ViralClusterStaticRecord[] = [];
  for (let pos = 0; pos < buf.length;) {
    const nl = buf.indexOf(10, pos);
    const size = Number(buf.toString('utf8', pos, nl).split(' ')[2]);
    out.push(JSON.parse(buf.toString('utf8', nl + 1, nl + 1 + size)) as ViralClusterStaticRecord);
    pos = nl + 2 + size;
  }
  return out;
}

const base = option('base') ?? 'HEAD';
const head = option('head');
/** The AI duplicate verdicts as of `head` (or on disk). */
function reviewsAt(rev: string | undefined): Reviews {
  if (!rev) return {};
  try {
    return JSON.parse(
      execFileSync('git', ['show', `${rev}:src/data/generated/duplicate-reviews.json`], {
        cwd: ROOT,
        maxBuffer: 1 << 28,
      }).toString(),
    ) as Reviews;
  } catch {
    return {};
  }
}
const result = evaluateDataQuality(
  storiesAt(base),
  head ? storiesAt(head) : await loadExistingClusters(),
  DEFAULT_THRESHOLDS,
  head ? reviewsAt(head) : await loadDuplicateReviews(),
);

console.log(`${result.alert ? 'ALERT' : 'OK'}: ${result.summary}\n\n${result.report}`);
if (process.env.GITHUB_OUTPUT) {
  await writeFile(join(ROOT, 'data-quality-report.md'), result.report);
  await appendFile(process.env.GITHUB_OUTPUT, `alert=${result.alert}\nsummary=${result.summary}\n`);
}

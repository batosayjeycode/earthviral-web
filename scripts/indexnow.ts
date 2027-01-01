/**
 * IndexNow ping (plan §9.4 item 5): after a batch is deployed, submit to IndexNow (Bing,
 * Yandex, Naver, Seznam…) the pages that batch changed: the homepage, new or updated stories,
 * daily digest pages whose stories changed, and weekly articles published or updated in the
 * last day (they are committed by hand, so the batches after one submit it).
 *
 *   INDEXNOW_KEY=… npm run indexnow                 # waits for the deploy, then pings
 *   INDEXNOW_KEY=… npm run indexnow -- --no-wait    # ping immediately
 *   npm run indexnow -- --dry-run                   # list URLs only
 *
 * The same INDEXNOW_KEY must be set for the site build so /{key}.txt is published
 * (src/pages/[indexNowKey].txt.ts) — IndexNow fetches it to verify ownership.
 *
 * Before pinging it checks that the live key file answers 200 with exactly the key, and when
 * IndexNow refuses it explains the status. In GitHub Actions the outcome is also written as an
 * annotation (notice or warning), which `npm run health` reads from the public API.
 *
 * Cloudflare Pages deploys asynchronously after the data commit, so by default the script
 * polls the live /data/map-pulse.json until it reports this batch's id (max 15 minutes).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchWithRetry, HttpError, sleep } from './lib/http.ts';
import { loadBatchMeta, loadExistingClusters } from './lib/builders/writeStaticJson.ts';
import { frontmatter } from './lib/newsletter.ts';
import { isIndexableStoryIn } from '../src/lib/coverageConfidence.ts';
import { buildDigestDays, wibDay } from '../src/lib/digest.ts';
import { articleProblems } from '../src/lib/weekly.ts';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';

const SITE_URL = 'https://earthviral.com';
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_URLS = 10_000; // IndexNow per-request limit

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const wait = !argv.includes('--no-wait');

async function waitForDeploy(batchId: string, timeoutMs = 15 * 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetchWithRetry(
        `${SITE_URL}/data/map-pulse.json?b=${encodeURIComponent(batchId)}`,
        {
          headers: { 'cache-control': 'no-cache' },
          retries: 0,
        },
      );
      const live = (await res.json()) as { batchId?: string };
      if (live.batchId === batchId) return true;
      console.log(`  live site still on ${live.batchId ?? 'unknown'} — waiting…`);
    } catch (err) {
      console.log(`  live check failed (${err instanceof Error ? err.message : err}) — retrying…`);
    }
    await sleep(30_000);
  }
  return false;
}

/** IndexNow's documented response codes (https://www.indexnow.org/documentation). */
export function explainIndexNowStatus(status: number): string {
  switch (status) {
    case 400:
      return 'bad request (invalid format)';
    case 403:
      return 'key not valid: the key file was not found at keyLocation or does not contain the key (IndexNow may remember a failed key; if the live file is right, rotate INDEXNOW_KEY)';
    case 422:
      return "URLs don't belong to the host, or the key doesn't match the schema";
    case 429:
      return 'too many requests (possible spam)';
    default:
      return 'unexpected response';
  }
}

export interface WeeklyFile {
  slug: string;
  markdown: string;
}

const WEEKLY_DIR = join(import.meta.dirname, '../src/content/weekly');

/** Weekly article files as the content collection globs them (`[0-9]*.md`). */
function readWeeklyFiles(dir = WEEKLY_DIR): WeeklyFile[] {
  return readdirSync(dir)
    .filter((f) => /^[0-9].*\.md$/.test(f))
    .map((f) => ({ slug: f.replace(/\.md$/, ''), markdown: readFileSync(join(dir, f), 'utf8') }));
}

/**
 * Paths this batch changed: the homepage; indexable stories it created or updated; digest
 * days whose stories it changed (a day's sitemap lastmod is its latest story update), with
 * the /digest/ index; and weekly articles that are live and were published or updated on the
 * batch's WIB day or the day before, with the /weekly/ index.
 */
export function changedPaths(
  all: ViralClusterStaticRecord[],
  generatedAt: string,
  weekly: WeeklyFile[],
): string[] {
  const paths = ['/'];
  for (const c of all)
    // Fallback stories, those with too few outlets or low coverage confidence are noindex;
    // they're submitted once they qualify.
    if (c.lastUpdatedBatchAt === generatedAt && isIndexableStoryIn(c, all))
      paths.push(c.canonicalPath);

  const days = buildDigestDays(all).filter((d) => d.lastmod === generatedAt);
  if (days.length > 0) paths.push('/digest/', ...days.map((d) => d.path));

  const today = wibDay(generatedAt);
  const since = wibDay(new Date(Date.parse(generatedAt) - 86_400_000).toISOString());
  const articles = weekly.filter(({ markdown }) => {
    const { meta, body } = frontmatter(markdown);
    const live =
      articleProblems({
        title: meta.get('title') ?? '',
        description: meta.get('description') ?? '',
        draft: meta.get('draft') !== 'false',
        body,
      }).length === 0;
    const day = (meta.get('updated') || meta.get('published') || '').slice(0, 10);
    return live && day >= since && day <= today;
  });
  if (articles.length > 0) paths.push('/weekly/', ...articles.map((a) => `/weekly/${a.slug}/`));
  return paths;
}

/** Never print the key itself: it is a secret until IndexNow fetches it. */
const mask = (key: string) => `${key.slice(0, 4)}…(${key.length} chars)`;

/**
 * Problems with the live key file that make IndexNow answer 403, or null when it is fine:
 * it must answer 200 at keyLocation itself (no redirect) with the key as its whole text.
 */
export async function keyFileProblem(
  key: string,
  site = SITE_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const url = `${site}/${key}.txt`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { 'cache-control': 'no-cache' }, redirect: 'manual' });
  } catch (err) {
    return `key file unreachable: ${err instanceof Error ? err.message : err}`;
  }
  if (res.status >= 300 && res.status < 400) {
    return `key file redirects (HTTP ${res.status} → ${res.headers.get('location') ?? '?'}); IndexNow needs a 200 at keyLocation`;
  }
  if (res.status !== 200) return `key file answers HTTP ${res.status}, not 200`;
  const body = (await res.text()).trim();
  if (body !== key) {
    return `key file content does not match INDEXNOW_KEY (${body.length} chars, expected ${mask(key)}): is the live build from the same secret?`;
  }
  return null;
}

const inActions = !!process.env.GITHUB_ACTIONS;
/** GitHub Actions annotation, readable from the public API (`npm run health`). */
function annotate(level: 'notice' | 'warning', message: string) {
  if (inActions) console.log(`::${level} title=IndexNow::${message.replace(/\r?\n/g, ' ')}`);
}

async function main() {
  const meta = await loadBatchMeta();
  if (!meta) throw new Error('No batch-meta.json — run `npm run update:viral` first.');
  if (meta.isSeed) {
    console.log('Sample (seed) data — nothing to submit.');
    return;
  }

  const all = await loadExistingClusters();
  const urlList = changedPaths(all, meta.generatedAt, readWeeklyFiles())
    .map((p) => `${SITE_URL}${p}`)
    .slice(0, MAX_URLS);
  console.log(`IndexNow: ${urlList.length} URLs from batch ${meta.batchId}`);
  if (dryRun) {
    urlList.forEach((u) => console.log(`  ${u}`));
    return;
  }

  const key = process.env.INDEXNOW_KEY?.trim();
  if (!key) {
    console.log('INDEXNOW_KEY not set — skipping.');
    return;
  }
  if (!/^[a-zA-Z0-9-]{8,128}$/.test(key))
    throw new Error('INDEXNOW_KEY must be 8–128 characters of a–z, A–Z, 0–9 or "-".');

  if (wait && !(await waitForDeploy(meta.batchId))) {
    console.log(
      'Deploy not live within 15 minutes — skipping ping (the next batch will include these URLs).',
    );
    return;
  }

  const problem = await keyFileProblem(key);
  if (problem) throw new Error(`not pinging: ${problem}`);
  console.log(`  key file OK at ${SITE_URL}/${mask(key)}.txt`);

  let res: Response;
  try {
    res = await fetchWithRetry(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: new URL(SITE_URL).host,
        key,
        keyLocation: `${SITE_URL}/${key}.txt`,
        urlList,
      }),
      retries: 2,
    });
  } catch (err) {
    if (err instanceof HttpError) {
      const body = err.body.replace(/\s+/g, ' ').trim().slice(0, 300);
      throw new Error(
        `HTTP ${err.status}: ${explainIndexNowStatus(err.status)}${body ? ` — response: ${body}` : ''}`,
        { cause: err },
      );
    }
    throw err;
  }
  // 200 OK and 202 Accepted (key validation pending) are both success.
  console.log(`IndexNow responded ${res.status}.`);
  annotate('notice', `accepted ${urlList.length} URLs (HTTP ${res.status}) for ${meta.batchId}`);
}

// Run only as a script, so tests can import the helpers.
if (import.meta.main) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error('✖ IndexNow failed:', message);
    annotate('warning', `failed: ${message}`);
    process.exit(1);
  });
}

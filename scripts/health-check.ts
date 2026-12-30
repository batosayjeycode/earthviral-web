/**
 * Manual health check of the batch pipeline and the live site, for SEO and AdSense:
 * did every batch run and deploy, did the AI providers work, how accurate were the summaries,
 * and do the key public pages answer 200.
 *
 *   npm run health                 # last 24 hours
 *   npm run health -- --hours 48   # a longer window
 *   npm run health -- --no-live    # skip the live-site checks (offline)
 *
 * Read-only: it runs `git fetch`, reads batch-meta.json from each batch commit, reads the public
 * GitHub Actions API (authenticated with the `gh` login when there is one) and the live site. Exits 1 when any check FAILs, so it can be scripted.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { loadDuplicateReviews, loadExistingClusters } from './lib/builders/writeStaticJson.ts';
import { DEFAULT_THRESHOLDS, evaluateDataQuality } from './lib/dataQuality.ts';

const REPO = 'batosayjeycode/earthviral-web';
const SITE = 'https://earthviral.com';
const META = 'src/data/generated/batch-meta.json';
const HOUR = 3_600_000;

const args = process.argv.slice(2);
const hours = Number(args[args.indexOf('--hours') + 1]) || 24;
const live = !args.includes('--no-live');
const now = Date.now();

type Status = 'OK' | 'WARN' | 'FAIL';
const results: Array<{ check: string; status: Status; detail: string }> = [];
const report = (check: string, status: Status, detail: string) =>
  results.push({ check, status, detail });

const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' });

/**
 * GitHub API headers. Without a token the API allows 60 requests an hour per IP, which a few
 * health runs use up; with GH_TOKEN / GITHUB_TOKEN or a logged-in `gh` CLI it allows 5,000.
 * The token is only sent to api.github.com and never printed.
 */
function githubToken(): string | null {
  const env = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN)?.trim();
  if (env) return env;
  try {
    return (
      execFileSync('gh', ['auth', 'token'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
    );
  } catch {
    return null; // gh not installed or not logged in: fall back to anonymous
  }
}
const ghToken = githubToken();
const GITHUB_HEADERS: Record<string, string> = {
  accept: 'application/vnd.github+json',
  ...(ghToken ? { authorization: `Bearer ${ghToken}` } : {}),
};

interface Pipeline {
  provider?: string;
  feedsOk?: number;
  feedsFailed?: string[];
  aiCalls?: number;
  fallbackSummaries?: number;
  nonEnglishStories?: number;
  language?: { fixed: number; rejected: number };
  aiFailures?: Record<string, number>;
  aiFailureSamples?: Array<{ category: string; detail: string }>;
  failover?: { provider: string; tried: number; written: number; reasons?: Record<string, number> };
  grounding?: {
    flagged: number;
    retried: number;
    fixedByRetry: number;
    dropped: number;
    unresolved: number;
    samples?: Array<{ story: string; terms: string[] }>;
  };
  editorial?: {
    flagged: number;
    fixedByRetry: number;
    titlesRemoved: number;
    figuresCut: number;
    unresolved: number;
    storedTitlesRemoved: number;
    items?: Array<{ story: string; kind: 'figure' | 'title'; detail: string; outcome: string }>;
  };
  durationMs?: number;
}
interface Batch {
  sha: string;
  at: number;
  id: string;
  p: Pipeline;
}

// ---------- Batches ----------
try {
  git('fetch', '-q', 'origin', 'main');
} catch {
  console.warn('! git fetch failed; using the local copy of origin/main');
}
const batches: Batch[] = git(
  'log',
  'origin/main',
  `--since=${new Date(now - hours * HOUR).toISOString()}`,
  '--format=%h %cI',
  '--',
  META,
)
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [sha, iso] = line.split(' ') as [string, string];
    const meta = JSON.parse(git('show', `${sha}:${META}`));
    // The batch's own time, not the commit's: a one-off script that rewrites the data
    // (merge-duplicate-stories.ts) commits batch-meta.json again with the same batch.
    const at = Date.parse(meta.generatedAt ?? '') || Date.parse(iso);
    return { sha, at, id: meta.batchId ?? sha, p: meta.pipeline ?? {} };
  })
  // One entry per batch: such a re-commit listed the batch twice and, dated by its commit,
  // made the live site look hours behind (30 Dec 2026, after #175).
  .filter((b, i, all) => all.findIndex((x) => x.id === b.id) === i);

const expected = Math.floor(hours / 3);
const lastAgeH = batches[0] ? (now - batches[0].at) / HOUR : Infinity;
report(
  'Batches ran',
  batches.length === 0 || lastAgeH > 6 || batches.length < expected * 0.75
    ? 'FAIL'
    : batches.length < expected
      ? 'WARN'
      : 'OK',
  `${batches.length} of ~${expected} expected; newest ${batches[0]?.id ?? 'none'} (${lastAgeH.toFixed(1)}h ago)`,
);

const sum = (f: (p: Pipeline) => number | undefined) =>
  batches.reduce((n, b) => n + (f(b.p) ?? 0), 0);

// AI providers
const keyProblem = /401|403|expired|invalid.*key|insufficient_quota|billing|quota/i;
const samples = batches.flatMap((b) => (b.p.aiFailureSamples ?? []).map((s) => ({ b, s })));
const fatal = samples.filter(({ s }) => keyProblem.test(s.detail));
const tried = sum((p) => p.failover?.tried);
const written = sum((p) => p.failover?.written);
const fallback = sum((p) => p.fallbackSummaries);
const providers = [...new Set(batches.map((b) => b.p.provider).filter(Boolean))];
if (fatal.length) {
  // A failure recorded after an unsuccessful failover comes from the backup provider.
  const who = (b: Batch) =>
    b.p.failover && b.p.failover.tried > b.p.failover.written
      ? b.p.failover.provider
      : b.p.provider;
  // Batches are newest first: once a later batch used the same provider successfully (a
  // failover that wrote, or a primary that never failed), the key was fixed — history only.
  const newest = fatal[0]!.b;
  const fixed = batches
    .slice(0, batches.indexOf(newest))
    .some((b) =>
      who(newest) === newest.p.failover?.provider
        ? (b.p.failover?.written ?? 0) > 0
        : (b.p.aiCalls ?? 0) > 0 && !b.p.aiFailureSamples?.length,
    );
  report(
    'AI providers',
    fixed ? 'WARN' : 'FAIL',
    `${fatal.length} key/quota error(s) from ${who(newest)}, newest ${newest.id}: "${fatal[0]!.s.detail.slice(0, 80)}"` +
      (fixed ? ' — working again since' : ' — not yet seen working again'),
  );
} else {
  report(
    'AI providers',
    tried > written || fallback > 5 || providers.some((p) => !String(p).startsWith('gemini'))
      ? 'WARN'
      : 'OK',
    `${providers.join(', ') || 'none'}; ${sum((p) => p.aiCalls)} calls, failover ${written}/${tried} written, ${fallback} template summaries`,
  );
}

// Feeds
const feedFails = new Map<string, number>();
for (const b of batches)
  for (const f of b.p.feedsFailed ?? []) {
    const name = f.split(':')[0]!;
    feedFails.set(name, (feedFails.get(name) ?? 0) + 1);
  }
const minFeedsOk = Math.min(...batches.map((b) => b.p.feedsOk ?? Infinity));
const repeat = [...feedFails].filter(([name, n]) => !name.startsWith('gdelt-') && n >= 3);
const gdelt = [...feedFails]
  .filter(([name]) => name.startsWith('gdelt-'))
  .reduce((n, [, c]) => n + c, 0);
report(
  'Feeds',
  minFeedsOk < 35 ? 'FAIL' : repeat.length ? 'WARN' : 'OK',
  `min ${Number.isFinite(minFeedsOk) ? minFeedsOk : '?'} feeds OK per batch` +
    (repeat.length
      ? `; repeated failures: ${repeat.map(([n, c]) => `${n} ×${c}`).join(', ')}`
      : '') +
    (gdelt ? `; gdelt rate limits ×${gdelt} (normal)` : ''),
);

// Grounding
const g = (k: 'flagged' | 'fixedByRetry' | 'dropped' | 'unresolved') =>
  sum((p) => p.grounding?.[k]);
const terms = new Map<string, number>();
for (const b of batches)
  for (const s of b.p.grounding?.samples ?? [])
    for (const t of s.terms) terms.set(t, (terms.get(t) ?? 0) + 1);
const topTerms = [...terms].sort((a, b) => b[1] - a[1]).slice(0, 12);
// Judged per batch, so an extra batch in the window (a late scheduled run) does not tip it over.
const cutPerBatch = g('dropped') / Math.max(batches.length, 1);
report(
  'Summary grounding',
  cutPerBatch > 5 ? 'WARN' : 'OK',
  `flagged ${g('flagged')}, fixed by retry ${g('fixedByRetry')}, sentences cut ${g('dropped')} (${cutPerBatch.toFixed(1)}/batch), unresolved ${g('unresolved')}`,
);

// Editorial checks (editorialChecks.ts): contested figures and unsupported titles. A figure
// still in stored text needs a person: it is listed below for review until a rewrite fixes it.
const editorialItems = new Map<
  string,
  { story: string; kind: string; detail: string; outcome: string }
>();
for (const b of [...batches].reverse())
  for (const i of b.p.editorial?.items ?? []) editorialItems.set(`${i.story}|${i.detail}`, i);
// Only the newest batch says what still needs review: older batches' reviews may since be fixed.
const toReview = (batches[0]?.p.editorial?.items ?? []).filter(
  (i) => i.outcome === 'unresolved' || i.outcome.startsWith('review'),
);
report(
  'Editorial checks',
  toReview.length > 0 ? 'WARN' : 'OK',
  `flagged ${sum((p) => p.editorial?.flagged)}, fixed by retry ${sum((p) => p.editorial?.fixedByRetry)}, titles removed ${sum((p) => p.editorial?.titlesRemoved) + sum((p) => p.editorial?.storedTitlesRemoved)}, figure sentences cut ${sum((p) => p.editorial?.figuresCut)}; to review now: ${toReview.length}`,
);

// Duplicates: live likely-duplicate pairs the batch's AI review hasn't settled (merged pairs are
// gone, pairs judged different are dropped). Disputed ones need a person.
{
  const current = await loadExistingClusters();
  const { duplicates } = evaluateDataQuality(
    [],
    current,
    DEFAULT_THRESHOLDS,
    await loadDuplicateReviews(),
  );
  const disputed = duplicates.filter((d) => d.disputed);
  report(
    'Duplicates',
    duplicates.length > 0 ? 'WARN' : 'OK',
    duplicates.length === 0
      ? 'no unsettled likely-duplicate pairs'
      : `${duplicates.length} unsettled pairs (${disputed.length} disputed: need a person; ${duplicates.length - disputed.length} not judged yet), e.g. ${duplicates[0]!.a} ~ ${duplicates[0]!.b}`,
  );
}

// Language: AI text must be English (the site's language). Stored non-English stories are
// noindex and rewritten a few per batch; the newest batch's count shows the repair's progress.
{
  const newest = batches[0]?.p.nonEnglishStories;
  const oldest = batches.at(-1)?.p.nonEnglishStories;
  const fixed = sum((p) => p.language?.fixed);
  const rejected = sum((p) => p.language?.rejected);
  if (newest !== undefined)
    report(
      'Summary language',
      newest > 0 || rejected > 5 ? 'WARN' : 'OK',
      `${newest} stored non-English stories${oldest !== undefined && oldest !== newest ? ` (was ${oldest})` : ''}; drafts rewritten in English ${fixed}, rejected ${rejected}`,
    );
}

// Duration
const slowest = Math.max(0, ...batches.map((b) => b.p.durationMs ?? 0));
report(
  'Batch duration',
  slowest > 15 * 60_000 ? 'WARN' : 'OK',
  `slowest ${(slowest / 60_000).toFixed(1)} min (job timeout 25)`,
);

// ---------- Workflows (public API) ----------
try {
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/actions/runs?branch=main&per_page=60`,
    { headers: GITHUB_HEADERS },
  );
  const { workflow_runs: runs = [] } = (await res.json()) as {
    workflow_runs?: Array<{
      name: string;
      conclusion: string | null;
      created_at: string;
      html_url: string;
    }>;
  };
  const recent = runs.filter(
    (r) =>
      ['Update viral batch', 'CI'].includes(r.name) &&
      now - Date.parse(r.created_at) < hours * HOUR,
  );
  const failed = recent.filter((r) => r.conclusion === 'failure');
  const cancelled = recent.filter((r) => r.conclusion === 'cancelled');
  report(
    'Workflows',
    failed.length ? 'FAIL' : cancelled.length ? 'WARN' : 'OK',
    `${recent.length} batch/CI runs on main` +
      (failed.length
        ? `; failed: ${failed.map((r) => `${r.name} ${r.html_url}`).join(', ')}`
        : '') +
      (cancelled.length ? `; cancelled ${cancelled.length}` : ''),
  );
} catch (e) {
  report('Workflows', 'WARN', `GitHub API unreachable: ${(e as Error).message}`);
}

// ---------- IndexNow (annotation on the latest batch deploy) ----------
// scripts/indexnow.ts writes a notice ("accepted …") or a warning ("failed: …") annotation on
// the CI deploy job. The step is best-effort (continue-on-error), so the run stays green either way.
try {
  const gh = async <T>(path: string): Promise<T> => {
    const res = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
      headers: GITHUB_HEADERS,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
    return (await res.json()) as T;
  };
  const { workflow_runs: runs = [] } = await gh<{
    workflow_runs?: Array<{ id: number; name: string; event: string; conclusion: string | null }>;
  }>('actions/runs?branch=main&per_page=40');
  // Batch deploys (workflow_run) and manual redeploys (workflow_dispatch) both ping; newest first.
  const deploys = runs
    .filter(
      (r) =>
        r.name === 'CI' &&
        r.conclusion === 'success' &&
        ['workflow_run', 'workflow_dispatch'].includes(r.event),
    )
    .slice(0, 3);
  let found: { level: string; message: string } | null = null;
  for (const run of deploys) {
    const { jobs = [] } = await gh<{ jobs?: Array<{ id: number; name: string }> }>(
      `actions/runs/${run.id}/jobs`,
    );
    const deploy = jobs.find((j) => j.name === 'deploy');
    if (!deploy) continue;
    const notes = await gh<Array<{ title: string; annotation_level: string; message: string }>>(
      `check-runs/${deploy.id}/annotations`,
    );
    const note = notes.find((n) => n.title === 'IndexNow');
    if (note) {
      found = { level: note.annotation_level, message: note.message };
      break;
    }
  }
  if (!found) {
    report(
      'IndexNow',
      'WARN',
      'no IndexNow annotation on the latest batch deploys (ping skipped, or deployed before annotations)',
    );
  } else {
    report('IndexNow', found.level === 'notice' ? 'OK' : 'WARN', found.message.slice(0, 220));
  }
} catch (e) {
  report('IndexNow', 'WARN', `GitHub API unreachable: ${(e as Error).message}`);
}

// ---------- Live site ----------
if (live) {
  const get = async (path: string) => {
    try {
      const r = await fetch(SITE + path, { redirect: 'manual' });
      return { status: r.status, body: r.status === 200 ? await r.text() : '' };
    } catch {
      return { status: 0, body: '' };
    }
  };

  const index = await get('/sitemap-index.xml');
  const lastmods = [...index.body.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) =>
    Date.parse(m[1]!),
  );
  const deployed = lastmods.length ? Math.max(...lastmods) : NaN;
  const lagH = batches[0] && deployed ? (batches[0].at - deployed) / HOUR : NaN;
  report(
    'Deployed',
    !Number.isFinite(deployed) || lagH > 1 ? 'FAIL' : 'OK',
    Number.isFinite(deployed)
      ? `live sitemap ${new Date(deployed).toISOString().slice(0, 16)}Z` +
          (lagH > 1
            ? ` — ${lagH.toFixed(1)}h behind the newest batch; re-run the "CI" workflow`
            : ', matches newest batch')
      : 'sitemap-index.xml unreadable',
  );

  const news = await get('/sitemap-news.xml');
  const stories = [...news.body.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => new URL(m[1]!).pathname)
    .slice(0, 5);
  const paths = [
    '/',
    '/ads.txt',
    '/robots.txt',
    '/sitemap-index.xml',
    '/sitemap-news.xml',
    '/weekly/',
    '/about/',
    '/privacy/',
    ...stories,
  ];
  const pages = await Promise.all(paths.map(async (p) => ({ p, ...(await get(p)) })));
  const bad = pages.filter((x) => x.status !== 200);
  report(
    'Live pages',
    bad.length || stories.length === 0 ? 'FAIL' : 'OK',
    bad.length
      ? `non-200: ${bad.map((x) => `${x.p} (${x.status})`).join(', ')}`
      : `${pages.length} pages 200 (incl. ${stories.length} newest stories)`,
  );

  const story = pages.find((x) => x.p === stories[0]);
  if (story?.body) {
    const missing = [
      !/<title>[^<]{10,}<\/title>/.test(story.body) && 'title',
      !/<meta name="description" content="[^"]{50,}"/.test(story.body) && 'meta description',
      !story.body.includes('application/ld+json') && 'JSON-LD',
      !/<link rel="canonical"/.test(story.body) && 'canonical',
    ].filter(Boolean);
    report(
      'Story page SEO',
      missing.length ? 'FAIL' : 'OK',
      missing.length
        ? `${stories[0]} missing ${missing.join(', ')}`
        : `${stories[0]}: title, description, canonical, JSON-LD present`,
    );
  }

  const ads = pages.find((x) => x.p === '/ads.txt');
  report(
    'ads.txt',
    /google\.com, pub-\d+/.test(ads?.body ?? '') ? 'OK' : 'FAIL',
    ads?.body.trim().split('\n')[0] ?? 'missing',
  );
}

// ---------- Weekly article ----------
const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y = t.getUTCFullYear();
  return { y, w: Math.ceil(((+t - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7) };
};
const lastWeek = isoWeek(new Date(now - 7 * 86_400_000));
const name = `${lastWeek.y}-w${String(lastWeek.w).padStart(2, '0')}.md`;
const file = readdirSync('src/content/weekly').find((f) => f === name);
const published =
  file && /^draft:\s*false/m.test(readFileSync(`src/content/weekly/${file}`, 'utf8'));
report(
  'Weekly article',
  published ? 'OK' : 'WARN',
  published
    ? `${name} published`
    : `${name} ${file ? 'still a draft' : 'not written'} — npm run weekly:draft -- --ai`,
);

// ---------- Output ----------
const icon = { OK: '✅', WARN: '⚠️ ', FAIL: '❌' } as const;
const worst: Status = results.some((r) => r.status === 'FAIL')
  ? 'FAIL'
  : results.some((r) => r.status === 'WARN')
    ? 'WARN'
    : 'OK';
console.log(
  `\nEarthViral health — last ${hours}h — ${new Date(now).toISOString().slice(0, 16)}Z\n`,
);
const width = Math.max(...results.map((r) => r.check.length));
for (const r of results) console.log(`${icon[r.status]} ${r.check.padEnd(width)}  ${r.detail}`);

console.log('\nBatches (UTC)  calls fallback failover grounding(flag/cut) min');
for (const b of batches) {
  const p = b.p;
  console.log(
    `  ${b.id.replace('batch-', '')}  ${String(p.aiCalls ?? '-').padStart(5)} ${String(p.fallbackSummaries ?? 0).padStart(8)} ${`${p.failover?.written ?? 0}/${p.failover?.tried ?? 0}`.padStart(8)} ${`${p.grounding?.flagged ?? 0}/${p.grounding?.dropped ?? 0}`.padStart(19)} ${((p.durationMs ?? 0) / 60_000).toFixed(1).padStart(4)}`,
  );
}
if (topTerms.length)
  console.log(
    `\nMost flagged summary terms: ${topTerms.map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(', ')}`,
  );
if (editorialItems.size)
  console.log(
    `\nEditorial checks (last ${hours}h; review the "review"/"unresolved" ones by hand):\n${[
      ...editorialItems.values(),
    ]
      .map((i) => `  [${i.kind}] ${i.story}  ${i.detail} — ${i.outcome}`)
      .join('\n')}`,
  );
if (samples.length)
  console.log(
    `\nAI failures:\n${samples.map(({ b, s }) => `  ${b.id}: [${s.category}] ${s.detail.slice(0, 120)}`).join('\n')}`,
  );

console.log(
  `\nVerdict: ${icon[worst]} ${worst === 'OK' ? 'healthy' : worst === 'WARN' ? 'needs attention' : 'broken'}\n`,
);
process.exitCode = worst === 'FAIL' ? 1 : 0;

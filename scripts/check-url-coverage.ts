/**
 * "No URL left behind" check: run after `npm run build`.
 *
 *   node scripts/check-url-coverage.ts      # exit 1 if a live sitemap URL would 404
 *   URL_COVERAGE=warn node scripts/…        # report only, always exit 0
 *
 * Reads the live site's sitemaps and checks that each URL is still a page in dist/ or has a
 * redirect in dist/_redirects. Pull requests enforce it (a code change that drops pages is
 * stopped before merge); the 3-hour batch and main deploys run it with URL_COVERAGE=warn, so
 * data always updates on schedule and missing URLs are reported in the `data-quality` issue.
 *
 * Env: SITE_URL (default https://earthviral.com), URL_COVERAGE (enforce | warn). With
 * GITHUB_OUTPUT set it writes `missing=<count>` and url-coverage-report.md. If the live site
 * can't be read the check is skipped with a warning. Sample-data builds are skipped. Uses only
 * Node built-ins.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCoverage, parseRedirects, sitemapLocs } from './lib/urlCoverage.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const siteUrl = (process.env.SITE_URL?.trim() || 'https://earthviral.com').replace(/\/$/, '');

const meta = JSON.parse(
  readFileSync(join(ROOT, 'src', 'data', 'generated', 'batch-meta.json'), 'utf8'),
) as { isSeed?: boolean };
if (meta.isSeed) {
  console.log('Sample data build: URL coverage not checked.');
  process.exit(0);
}
if (!existsSync(join(DIST, 'index.html')))
  throw new Error('dist/ is missing: run `npm run build` first.');

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'user-agent': 'EarthViralUrlCoverage/1.0' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

let livePaths: string[];
try {
  const children = sitemapLocs(await fetchText(`${siteUrl}/sitemap-index.xml`));
  const pages = await Promise.all(children.map(async (u) => sitemapLocs(await fetchText(u))));
  livePaths = pages.flat().map((u) => new URL(u).pathname);
} catch (err) {
  console.log(
    `::warning::URL coverage not checked: live sitemaps unreadable (${err instanceof Error ? err.message : err})`,
  );
  process.exit(0);
}

const pageExists = (path: string) =>
  existsSync(path.endsWith('/') ? join(DIST, path, 'index.html') : join(DIST, path));
const redirectsFile = join(DIST, '_redirects');
const redirects = parseRedirects(
  existsSync(redirectsFile) ? readFileSync(redirectsFile, 'utf8') : '',
);
const result = checkCoverage(livePaths, pageExists, redirects);

const warnOnly = process.env.URL_COVERAGE?.trim() === 'warn';
const line = `Live sitemap URLs: ${result.checked}; still served: ${result.checked - result.redirected - result.missing.length}; redirected: ${result.redirected}; missing: ${result.missing.length}`;
console.log(line);
const report = result.missing.length
  ? [
      `### URLs that would 404: ${result.missing.length}`,
      'In the live sitemaps, but the new build neither serves nor redirects them:',
      ...result.missing.slice(0, 50).map((p) => `- \`${p}\``),
      result.missing.length > 50 ? `- …and ${result.missing.length - 50} more` : '',
      '',
      'Add a 301 for each (see mergeRetired / removedHubPages in scripts/lib/builders/writeStaticJson.ts), or keep the page.',
    ].join('\n')
  : `### URL coverage: ok\n${line}`;
if (result.missing.length) console.log(`\n${report}`);
if (process.env.GITHUB_OUTPUT) {
  writeFileSync(join(ROOT, 'url-coverage-report.md'), report);
  appendFileSync(process.env.GITHUB_OUTPUT, `missing=${result.missing.length}\n`);
}
if (result.missing.length) {
  if (warnOnly) console.log('::warning::URL_COVERAGE=warn: reported, not blocking.');
  else process.exit(1);
}

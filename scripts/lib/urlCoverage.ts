/**
 * "No URL left behind": every URL the live site lists in its sitemaps must still be served by
 * the next deploy, as a page or a 301. A page that vanishes without a redirect becomes a 404
 * for every search engine that indexed it (the hub pages fixed by #50 were found weeks late,
 * in Search Console). Pure, so it is unit-tested; scripts/check-url-coverage.ts does the I/O.
 */

/** Exact-path rules from a Cloudflare Pages `_redirects` file: path → target. */
export function parseRedirects(text: string): Map<string, string> {
  const rules = new Map<string, string>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [from, to] = trimmed.split(/\s+/);
    if (from && to) rules.set(from, to);
  }
  return rules;
}

/** `<loc>` values of a sitemap or sitemap index. */
export const sitemapLocs = (xml: string): string[] =>
  [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!.trim());

export interface CoverageResult {
  checked: number;
  /** Live URLs (paths) the new build neither serves nor redirects. */
  missing: string[];
  redirected: number;
}

export function checkCoverage(
  livePaths: Iterable<string>,
  pageExists: (path: string) => boolean,
  redirects: Map<string, string>,
): CoverageResult {
  const missing: string[] = [];
  let checked = 0;
  let redirected = 0;
  for (const path of new Set(livePaths)) {
    checked++;
    if (pageExists(path)) continue;
    if (redirects.has(path)) redirected++;
    else missing.push(path);
  }
  return { checked, missing: missing.sort(), redirected };
}

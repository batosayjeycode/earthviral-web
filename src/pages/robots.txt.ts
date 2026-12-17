import type { APIRoute } from 'astro';
import { batchMeta } from '../lib/data.ts';
import { SITE, absoluteUrl } from '../lib/site.ts';

/**
 * Seed (sample) and staging builds are blocked entirely and list no sitemap. Production
 * builds allow everything except `/api/` (the per-visitor geo Function, so rendering crawlers
 * keep the default header) and `/pagefind/` (the search index: only loaded when a visitor opens
 * search, never needed to render a page, so crawling it just spends crawl budget), and list the
 * sitemap. Staging privacy relies on Cloudflare Access, not on this file.
 */
export const GET: APIRoute = () => {
  const body = SITE.isStaging
    ? '# Staging environment — not for indexing\nUser-agent: *\nDisallow: /\n'
    : batchMeta.isSeed
      ? '# Sample data build — not for indexing\nUser-agent: *\nDisallow: /\n'
      : `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /pagefind/\n\nSitemap: ${absoluteUrl('/sitemap-index.xml')}\n`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};

import type { APIRoute } from 'astro';
import { batchMeta } from '../lib/data.ts';
import { absoluteUrl } from '../lib/site.ts';

/**
 * Seed (sample) builds are blocked entirely; real builds allow everything except `/api/` (the
 * per-visitor geo Function, so rendering crawlers keep the default header) and `/pagefind/`
 * (the search index: only loaded when a visitor opens search, never needed to render a page,
 * so crawling it just spends crawl budget), and list the sitemap.
 */
export const GET: APIRoute = () => {
  const body = batchMeta.isSeed
    ? '# Sample data build — not for indexing\nUser-agent: *\nDisallow: /\n'
    : `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /pagefind/\n\nSitemap: ${absoluteUrl('/sitemap-index.xml')}\n`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};

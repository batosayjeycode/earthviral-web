import type { APIRoute } from 'astro';
import { batchMeta } from '../lib/data.ts';
import { coreEntries, latest, newsWindowStories, storiesByMonth } from '../lib/routes.ts';
import { absoluteUrl } from '../lib/site.ts';
import { escapeXml, xmlResponse } from '../lib/xml.ts';

/**
 * Plan §9.4 (1): pointers to every child sitemap, each stamped with the newest lastmod it
 * contains, so Google only refetches the child sitemaps that actually changed.
 */
export const GET: APIRoute = async () => {
  const fallback = batchMeta.generatedAt;
  const children: Array<[string, string]> = [
    [
      '/sitemap-core.xml',
      latest(
        (await coreEntries()).map((e) => e.lastmod),
        fallback,
      ),
    ],
    [
      '/sitemap-news.xml',
      latest(
        (await newsWindowStories()).map((c) => c.lastUpdatedBatchAt),
        fallback,
      ),
    ],
    ...[...(await storiesByMonth()).entries()].map(([m, stories]): [string, string] => [
      `/sitemap-stories-${m}.xml`,
      latest(
        stories.map((c) => c.lastUpdatedBatchAt),
        fallback,
      ),
    ]),
  ];
  const body = children
    .map(
      ([path, lastmod]) =>
        `  <sitemap><loc>${escapeXml(absoluteUrl(path))}</loc><lastmod>${lastmod}</lastmod></sitemap>`,
    )
    .join('\n');
  return xmlResponse(
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`,
  );
};

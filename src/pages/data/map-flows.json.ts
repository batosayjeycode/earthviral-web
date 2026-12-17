import type { APIRoute } from 'astro';
import { batchMeta, getClusters, getCountries } from '../../lib/data.ts';
import { newsFlows, type NewsFlowsPayload } from '../../lib/newsFlows.ts';

/** News flows for the homepage map (src/lib/newsFlows.ts), loaded with the map after first paint. */
export const GET: APIRoute = async () => {
  const [clusters, countries] = await Promise.all([getClusters(), getCountries()]);
  const body: NewsFlowsPayload = {
    generatedAt: batchMeta.generatedAt,
    flows: newsFlows(clusters, countries, batchMeta.generatedAt),
  };
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};

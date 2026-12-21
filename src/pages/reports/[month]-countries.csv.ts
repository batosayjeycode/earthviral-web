/** /reports/{yyyy-mm}-countries.csv — the monthly report's country table (PLAN.md T3.3). */
import type { APIRoute, GetStaticPaths } from 'astro';
import { getReports, type PublishedReport } from '../../lib/data.ts';
import { countriesCsv } from '../../lib/monthlyReport.ts';

export const getStaticPaths = (async () =>
  (await getReports()).map((r) => ({
    params: { month: r.month },
    props: { r },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props }) =>
  new Response(countriesCsv((props as { r: PublishedReport }).r.report), {
    headers: { 'content-type': 'text/csv; charset=utf-8' },
  });

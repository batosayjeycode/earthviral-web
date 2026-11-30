import type { APIRoute } from 'astro';
import { logoPng } from '../lib/ogImage.ts';

export const GET: APIRoute = async () =>
  new Response(await logoPng(180), { headers: { 'Content-Type': 'image/png' } });

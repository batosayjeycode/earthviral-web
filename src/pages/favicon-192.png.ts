import type { APIRoute } from 'astro';
import { logoPng } from '../lib/ogImage.ts';

/** PNG favicon at a multiple of 48 px, the size Google Search asks for. */
export const GET: APIRoute = async () =>
  new Response(await logoPng(192), { headers: { 'Content-Type': 'image/png' } });

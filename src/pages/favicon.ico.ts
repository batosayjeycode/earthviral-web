import type { APIRoute } from 'astro';
import { faviconIco } from '../lib/ogImage.ts';

export const GET: APIRoute = async () =>
  new Response(await faviconIco(), { headers: { 'Content-Type': 'image/x-icon' } });

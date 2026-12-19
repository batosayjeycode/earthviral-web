/**
 * Build-time social cards (plan §9.3: `/og/[cluster-id].png`), rendered with satori → resvg.
 * Fonts are embedded from Fontsource (Space Grotesk, Plus Jakarta Sans — both SIL OFL-1.1,
 * which permits embedding). Satori needs WOFF/TTF, so the static (non-variable) packages are used.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import type { IntensityTier } from './taxonomy.ts';

const require = createRequire(import.meta.url);
const fontFile = (pkg: string, file: string) => readFile(require.resolve(`${pkg}/files/${file}`));

type Fonts = Parameters<typeof satori>[1]['fonts'];
let fontsPromise: Promise<Fonts> | undefined;
let extendedPromise: Promise<Fonts> | undefined;
function fonts() {
  fontsPromise ??= Promise.all([
    fontFile('@fontsource/space-grotesk', 'space-grotesk-latin-700-normal.woff'),
    fontFile('@fontsource/plus-jakarta-sans', 'plus-jakarta-sans-latin-400-normal.woff'),
    fontFile('@fontsource/plus-jakarta-sans', 'plus-jakarta-sans-latin-600-normal.woff'),
  ]).then(([display, body, bodySemi]) => [
    { name: 'Space Grotesk', data: display, weight: 700 as const, style: 'normal' as const },
    { name: 'Plus Jakarta Sans', data: body, weight: 400 as const, style: 'normal' as const },
    { name: 'Plus Jakarta Sans', data: bodySemi, weight: 600 as const, style: 'normal' as const },
  ]);
  return fontsPromise;
}

/**
 * Plus the Latin Extended and Vietnamese subsets, for cards quoting original headlines (Polish,
 * Turkish, Vietnamese…). Not used by the per-story OG cards: satori parses every font on each
 * render, and their headlines are EarthViral's English ones.
 */
function extendedFonts() {
  extendedPromise ??= Promise.all([
    fonts(),
    fontFile('@fontsource/space-grotesk', 'space-grotesk-latin-ext-700-normal.woff'),
    fontFile('@fontsource/space-grotesk', 'space-grotesk-vietnamese-700-normal.woff'),
    fontFile('@fontsource/plus-jakarta-sans', 'plus-jakarta-sans-latin-ext-400-normal.woff'),
    fontFile('@fontsource/plus-jakarta-sans', 'plus-jakarta-sans-vietnamese-400-normal.woff'),
    fontFile('@fontsource/plus-jakarta-sans', 'plus-jakarta-sans-latin-ext-600-normal.woff'),
    fontFile('@fontsource/plus-jakarta-sans', 'plus-jakarta-sans-vietnamese-600-normal.woff'),
  ]).then(([base, d1, d2, b1, b2, s1, s2]) => [
    ...base,
    ...[d1, d2].map((data) => ({
      name: 'Space Grotesk',
      data,
      weight: 700 as const,
      style: 'normal' as const,
    })),
    ...[b1, b2].map((data) => ({
      name: 'Plus Jakarta Sans',
      data,
      weight: 400 as const,
      style: 'normal' as const,
    })),
    ...[s1, s2].map((data) => ({
      name: 'Plus Jakarta Sans',
      data,
      weight: 600 as const,
      style: 'normal' as const,
    })),
  ]);
  return extendedPromise;
}

// Minimal hyperscript for satori's React-element-shaped input (no React needed).
export type Node = { type: string; props: Record<string, unknown> };
export const h = (
  type: string,
  style: Record<string, unknown>,
  ...children: Array<Node | string>
): Node => ({
  type,
  props: {
    style: { display: 'flex', ...style },
    children: children.length === 1 ? children[0] : children,
  },
});

export const TIER_COLOR: Record<IntensityTier, { fg: string; bg: string; border: string }> = {
  quiet: { fg: '#94a3b8', bg: 'rgba(30,41,59,0.6)', border: '#1e293b' },
  active: { fg: '#06b6d4', bg: 'rgba(6,182,212,0.12)', border: 'rgba(6,182,212,0.5)' },
  high: { fg: '#00f0ff', bg: 'rgba(0,240,255,0.12)', border: 'rgba(0,240,255,0.55)' },
  surge: { fg: '#f5f3ff', bg: 'rgba(139,92,246,0.35)', border: 'rgba(168,85,247,0.8)' },
};

/** PNG bytes backed by a plain ArrayBuffer (accepted as a `Response` body under TS 6 DOM types). */
export type Png = Uint8Array<ArrayBuffer>;

const WIDTH = 1200;
const HEIGHT = 630;
const PAD_X = 72;
const PAD_Y = 64;
/** Rows get an explicit width: satori sizes flex children to their text otherwise and overflows. */
const CONTENT_W = WIDTH - 2 * PAD_X;

export function wordmark(size = 34): Node {
  const ring = Math.round(size * 0.88);
  return h(
    'div',
    {
      alignItems: 'center',
      gap: 14,
      fontFamily: 'Space Grotesk',
      fontSize: size,
      color: '#ffffff',
    },
    h('div', { width: ring, height: ring, borderRadius: 999, border: '4px solid #00f0ff' }),
    h('div', {}, h('span', {}, 'Earth'), h('span', { color: '#00f0ff' }, 'Viral')),
  );
}

/** Render a satori tree to PNG; `extended` adds the Latin Extended and Vietnamese fonts. */
export async function renderCard(
  tree: Node,
  { width = WIDTH, height = HEIGHT, extended = false } = {},
): Promise<Png> {
  const svg = await satori(tree as unknown as Parameters<typeof satori>[0], {
    width,
    height,
    fonts: await (extended ? extendedFonts() : fonts()),
  });
  // Satori already converted text to paths; skipping the system-font scan cuts ~1.5 s per card.
  return new Uint8Array(
    new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: false } })
      .render()
      .asPng(),
  );
}

const render = (tree: Node) => renderCard(tree);

const frame = (...children: Node[]) =>
  h(
    'div',
    {
      // Satori sizes the root as content-box: width/height exclude padding, so subtract it
      // (a 1200×630 box plus padding overflowed the canvas and clipped the bottom row).
      width: CONTENT_W,
      height: HEIGHT - 2 * PAD_Y,
      flexDirection: 'column',
      justifyContent: 'space-between',
      paddingTop: PAD_Y,
      paddingBottom: PAD_Y,
      paddingLeft: PAD_X,
      paddingRight: PAD_X,
      backgroundColor: '#050811',
      backgroundImage: 'radial-gradient(circle at 85% 20%, #10305a 0%, #050811 55%)',
      color: '#e2e8f0',
      fontFamily: 'Plus Jakarta Sans',
    },
    ...children,
  );

export async function storyCard(opts: {
  headline: string;
  countryName: string;
  categoryName: string;
  viralScore: number;
  tier: IntensityTier;
  /** "8 outlets · 3 countries" (storyCardStats). */
  stats?: string;
}): Promise<Png> {
  const tier = TIER_COLOR[opts.tier];
  const size = opts.headline.length > 90 ? 50 : opts.headline.length > 60 ? 58 : 66;
  return render(
    frame(
      h(
        'div',
        { width: CONTENT_W, justifyContent: 'space-between', alignItems: 'center' },
        wordmark(),
        h(
          'div',
          {
            alignItems: 'center',
            gap: 10,
            padding: '10px 22px',
            borderRadius: 999,
            border: `2px solid ${tier.border}`,
            backgroundColor: tier.bg,
            color: tier.fg,
            fontFamily: 'Space Grotesk',
            fontSize: 34,
          },
          `${opts.viralScore}/100`,
        ),
      ),
      h(
        'div',
        { width: CONTENT_W, flexDirection: 'column', gap: 24 },
        h(
          'div',
          {
            fontSize: 26,
            fontWeight: 600,
            color: '#00f0ff',
            letterSpacing: 2,
            textTransform: 'uppercase',
          },
          `Viral in ${opts.countryName}`,
        ),
        h(
          'div',
          {
            width: CONTENT_W,
            fontFamily: 'Space Grotesk',
            fontSize: size,
            lineHeight: 1.12,
            color: '#ffffff',
          },
          opts.headline,
        ),
      ),
      h(
        'div',
        {
          width: CONTENT_W,
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 24,
          color: '#94a3b8',
        },
        h(
          'div',
          { alignItems: 'center', gap: 20 },
          h(
            'div',
            { padding: '6px 16px', borderRadius: 999, border: '2px solid #1e293b' },
            opts.categoryName,
          ),
          ...(opts.stats ? [h('div', { color: '#e2e8f0', fontWeight: 600 }, opts.stats)] : []),
        ),
        h('div', {}, 'earthviral.com'),
      ),
    ),
  );
}

/** Daily digest card: the date and the day's top 3 headlines. */
export async function digestCard(opts: {
  dateLabel: string;
  headlines: string[];
  storyCount: number;
  countryCount: number;
}): Promise<Png> {
  const clip = (s: string) => (s.length > 64 ? `${s.slice(0, 62).trimEnd()}…` : s);
  return render(
    frame(
      h(
        'div',
        { width: CONTENT_W, justifyContent: 'space-between', alignItems: 'center' },
        wordmark(),
        h(
          'div',
          { fontSize: 26, fontWeight: 600, color: '#00f0ff', letterSpacing: 2 },
          'DAILY DIGEST',
        ),
      ),
      h(
        'div',
        { width: CONTENT_W, flexDirection: 'column', gap: 22 },
        h(
          'div',
          { fontFamily: 'Space Grotesk', fontSize: 54, lineHeight: 1.08, color: '#ffffff' },
          `Top viral news · ${opts.dateLabel}`,
        ),
        ...opts.headlines.slice(0, 3).map((headline, i) =>
          h(
            'div',
            {
              width: CONTENT_W,
              gap: 18,
              alignItems: 'flex-start',
              fontSize: 30,
              color: '#e2e8f0',
            },
            h('div', { fontFamily: 'Space Grotesk', color: '#00f0ff', width: 32 }, `${i + 1}`),
            h('div', { width: CONTENT_W - 50, lineHeight: 1.25 }, clip(headline)),
          ),
        ),
      ),
      h(
        'div',
        {
          width: CONTENT_W,
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 24,
          color: '#94a3b8',
        },
        h('div', {}, `${opts.storyCount} stories · ${opts.countryCount} countries`),
        h('div', {}, 'earthviral.com'),
      ),
    ),
  );
}

export async function defaultCard(): Promise<Png> {
  return render(
    frame(
      wordmark(),
      h(
        'div',
        { width: CONTENT_W, flexDirection: 'column', gap: 20 },
        h(
          'div',
          { fontFamily: 'Space Grotesk', fontSize: 72, lineHeight: 1.08, color: '#ffffff' },
          'What the world is talking about right now',
        ),
        h(
          'div',
          { fontSize: 30, color: '#94a3b8' },
          'Viral news intensity by country, refreshed every 3 hours.',
        ),
      ),
      h('div', { fontSize: 24, color: '#64748b' }, 'earthviral.com'),
    ),
  );
}

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#050811"/><g fill="none" stroke="#00F0FF" stroke-width="1.8"><circle cx="16" cy="16" r="10"/><ellipse cx="16" cy="16" rx="4.5" ry="10"/><path d="M6 16h20"/></g><circle cx="22" cy="10" r="2.4" fill="#A855F7"/></svg>`;

/**
 * Square raster of the globe mark (same artwork as public/favicon.svg). 512 px is the
 * Organization.logo in structured data; smaller sizes are the PNG/ICO favicons, which Google
 * Search needs (a multiple of 48 px) because it does not reliably use SVG-only favicons.
 */
export async function logoPng(size = 512): Promise<Png> {
  return new Uint8Array(
    new Resvg(LOGO_SVG, { fitTo: { mode: 'width', value: size }, font: { loadSystemFonts: false } })
      .render()
      .asPng(),
  );
}

/** `/favicon.ico`: a single 48×48 PNG wrapped in an ICO container (valid since Windows Vista). */
export async function faviconIco(): Promise<Uint8Array<ArrayBuffer>> {
  const png = await logoPng(48);
  const ico = new Uint8Array(new ArrayBuffer(6 + 16 + png.length));
  const v = new DataView(ico.buffer);
  v.setUint16(2, 1, true); // type: icon
  v.setUint16(4, 1, true); // one image
  ico[6] = 48; // width
  ico[7] = 48; // height
  v.setUint16(10, 1, true); // colour planes
  v.setUint16(12, 32, true); // bits per pixel
  v.setUint32(14, png.length, true); // image size
  v.setUint32(18, 22, true); // image offset
  ico.set(png, 22);
  return ico;
}

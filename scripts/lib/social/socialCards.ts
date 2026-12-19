/**
 * Postable social graphics (PLAN.md T2.3), 1080×1350 (4:5, the tallest image X, LinkedIn and
 * Instagram show uncropped in a feed). Rendered with the OG card renderer (src/lib/ogImage.ts:
 * satori → resvg, self-hosted OFL fonts) by `npm run social:cards`; never part of the build.
 *
 *  - attentionMapCard: the day's world map, countries shaded by stories first reported, and
 *    the day's Top 5 (the digest's balanced Top list).
 *  - spreadCard: one event's pickup order across countries, with hours and outlets.
 *  - framingCard: three countries' original headlines on one event.
 *
 * Headlines quoted are outlets' own (the "How the world covers it" representative headline,
 * policy-checked there); nothing here is AI-written. Flags are country codes: satori draws no
 * emoji without image assets.
 */
import { Resvg } from '@resvg/resvg-js';
import { geoEqualEarth, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import world from 'world-atlas/countries-110m.json' with { type: 'json' };
import { h, renderCard, wordmark, type Node, type Png } from '../../../src/lib/ogImage.ts';

export const CARD_W = 1080;
export const CARD_H = 1350;
const PAD = 64;
const INNER = CARD_W - 2 * PAD;
const CYAN = '#00f0ff';
const MUTED = '#94a3b8';

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Latin-script text only: the embedded fonts have no CJK, Arabic, Thai… glyphs. */
export const renderable = (text: string) =>
  /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]*$/u.test(text);

const frame = (...children: Node[]) =>
  h(
    'div',
    {
      width: INNER,
      height: CARD_H - 2 * PAD,
      flexDirection: 'column',
      justifyContent: 'space-between',
      padding: PAD,
      backgroundColor: '#050811',
      backgroundImage: 'radial-gradient(circle at 80% 10%, #10305a 0%, #050811 55%)',
      color: '#e2e8f0',
      fontFamily: 'Plus Jakarta Sans',
    },
    ...children,
  );

const header = (label: string, sub: string) =>
  h(
    'div',
    { width: INNER, flexDirection: 'column', gap: 26 },
    h(
      'div',
      { width: INNER, justifyContent: 'space-between', alignItems: 'center' },
      wordmark(38),
      h('div', { fontSize: 24, color: MUTED }, sub),
    ),
    h(
      'div',
      { fontSize: 26, fontWeight: 600, color: CYAN, letterSpacing: 3, textTransform: 'uppercase' },
      label,
    ),
  );

const footer = (left: string) =>
  h(
    'div',
    {
      width: INNER,
      justifyContent: 'space-between',
      alignItems: 'center',
      fontSize: 24,
      color: MUTED,
      borderTop: '2px solid #1e293b',
      paddingTop: 22,
    },
    h('div', {}, left),
    h('div', { fontFamily: 'Space Grotesk', color: '#ffffff', fontSize: 28 }, 'earthviral.com'),
  );

const codePill = (code: string) =>
  h(
    'div',
    {
      fontFamily: 'Space Grotesk',
      fontSize: 22,
      color: CYAN,
      border: '2px solid rgba(0,240,255,0.45)',
      borderRadius: 8,
      padding: '2px 8px',
    },
    code,
  );

const card = (tree: Node) => renderCard(tree, { width: CARD_W, height: CARD_H, extended: true });

// ── Map ──────────────────────────────────────────────────────────────────────

/** Fill for a country's story count that day: none, 1, 2–3, 4–6, 7+. */
export function shade(count: number): string {
  if (count >= 7) return '#a855f7';
  if (count >= 4) return '#00f0ff';
  if (count >= 2) return '#0891b2';
  if (count >= 1) return '#155e75';
  return '#111c30';
}

/** Equal Earth world map as a PNG data URI, countries filled by `counts` (ISO numeric → n). */
export function worldMapImage(counts: ReadonlyMap<string, number>, width: number, height: number) {
  const topo = world as unknown as Topology<{ countries: GeometryCollection }>;
  const countries = feature(topo, topo.objects.countries).features.filter(
    (f) => f.properties && (f.properties as { name?: string }).name !== 'Antarctica',
  );
  const projection = geoEqualEarth().fitSize([width, height], {
    type: 'FeatureCollection',
    features: countries,
  });
  const path = geoPath(projection).digits(1);
  const shapes = countries
    .map(
      (f) =>
        `<path d="${path(f) ?? ''}" fill="${shade(counts.get(String(f.id)) ?? 0)}" stroke="#050811" stroke-width="0.8"/>`,
    )
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapes}</svg>`;
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: width * 2 } }).render().asPng();
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
}

const legend = () =>
  h(
    'div',
    { gap: 22, alignItems: 'center', fontSize: 20, color: MUTED },
    h('div', {}, 'Stories first reported:'),
    ...(
      [
        [1, '1'],
        [2, '2–3'],
        [4, '4–6'],
        [7, '7+'],
      ] as const
    ).map(([n, label]) =>
      h(
        'div',
        { gap: 8, alignItems: 'center' },
        h('div', { width: 18, height: 18, borderRadius: 4, backgroundColor: shade(n) }),
        h('div', {}, label),
      ),
    ),
  );

const img = (src: string, width: number, height: number): Node => ({
  type: 'img',
  props: { src, width, height, style: { width, height } },
});

// ── Cards ────────────────────────────────────────────────────────────────────

export interface TopItem {
  countryCode: string;
  headline: string;
  outlets: number;
  /** Other countries covering the same event. */
  alsoIn: number;
}

const outletsLabel = (n: number) => `${n} ${n === 1 ? 'outlet' : 'outlets'}`;
const countriesLabel = (n: number) => `${n} ${n === 1 ? 'country' : 'countries'}`;

export function attentionMapCard(opts: {
  dateLabel: string;
  /** ISO numeric → stories first reported that day. */
  counts: ReadonlyMap<string, number>;
  top: readonly TopItem[];
  storyCount: number;
  countryCount: number;
}): Promise<Png> {
  const mapH = 420;
  return card(
    frame(
      header('Daily global attention map', opts.dateLabel),
      h(
        'div',
        { width: INNER, flexDirection: 'column', gap: 14 },
        img(worldMapImage(opts.counts, INNER, mapH), INNER, mapH),
        legend(),
      ),
      h(
        'div',
        { width: INNER, flexDirection: 'column', gap: 18 },
        h('div', { fontFamily: 'Space Grotesk', fontSize: 34, color: '#ffffff' }, 'Top 5 stories'),
        ...opts.top
          .slice(0, 5)
          .map((t, i) =>
            h(
              'div',
              { width: INNER, gap: 16, alignItems: 'flex-start' },
              h(
                'div',
                { fontFamily: 'Space Grotesk', fontSize: 30, color: CYAN, width: 28 },
                `${i + 1}`,
              ),
              codePill(t.countryCode),
              h(
                'div',
                { width: INNER - 150, flexDirection: 'column', gap: 4 },
                h(
                  'div',
                  { fontSize: 26, fontWeight: 600, color: '#ffffff', lineHeight: 1.25 },
                  clip(t.headline, 58),
                ),
                h(
                  'div',
                  { fontSize: 21, color: MUTED },
                  `${outletsLabel(t.outlets)}${t.alsoIn ? ` · also covered in ${countriesLabel(t.alsoIn)}` : ''}`,
                ),
              ),
            ),
          ),
      ),
      footer(`${opts.storyCount} stories · ${countriesLabel(opts.countryCount)}`),
    ),
  );
}

export interface SpreadRow {
  countryCode: string;
  countryName: string;
  /** Hours after the first country's first report. */
  hours: number;
  outlets: number;
}

/** "first report", "+5 h", "+2 days" */
export function lagLabel(hours: number): string {
  if (hours < 1) return hours === 0 ? 'first report' : '+<1 h';
  if (hours < 48) return `+${Math.round(hours)} h`;
  return `+${Math.round(hours / 24)} days`;
}

export function spreadCard(opts: {
  headline: string;
  dateLabel: string;
  rows: readonly SpreadRow[];
  /** Distinct outlets across all the countries (one outlet can cover it in two). */
  totalOutlets: number;
}): Promise<Png> {
  const rows = opts.rows.slice(0, 8);
  const maxH = Math.max(1, ...rows.map((r) => r.hours));
  const TRACK = INNER - 330;
  return card(
    frame(
      header('How a story spread', opts.dateLabel),
      h(
        'div',
        {
          fontFamily: 'Space Grotesk',
          fontSize: 50,
          lineHeight: 1.1,
          color: '#ffffff',
          width: INNER,
        },
        clip(opts.headline, 90),
      ),
      h(
        'div',
        { width: INNER, flexDirection: 'column', gap: 26 },
        ...rows.map((r, i) =>
          h(
            'div',
            { width: INNER, alignItems: 'center', gap: 20 },
            h(
              'div',
              { width: 310, flexDirection: 'column', gap: 2 },
              h(
                'div',
                { gap: 10, alignItems: 'center' },
                codePill(r.countryCode),
                h(
                  'div',
                  { fontSize: 26, fontWeight: 600, color: '#ffffff' },
                  clip(r.countryName, 16),
                ),
              ),
              h(
                'div',
                { fontSize: 21, color: MUTED },
                `${lagLabel(i === 0 ? 0 : r.hours)} · ${outletsLabel(r.outlets)}`,
              ),
            ),
            // Timeline track: the dot sits at the country's first report.
            h(
              'div',
              {
                width: TRACK,
                height: 8,
                borderRadius: 999,
                backgroundColor: '#1e293b',
                position: 'relative',
              },
              h('div', {
                position: 'absolute',
                left: 0,
                top: 0,
                width: Math.max(8, Math.round((r.hours / maxH) * TRACK)),
                height: 8,
                borderRadius: 999,
                backgroundColor: 'rgba(0,240,255,0.35)',
              }),
              h('div', {
                position: 'absolute',
                left: Math.round((r.hours / maxH) * (TRACK - 24)),
                top: -8,
                width: 24,
                height: 24,
                borderRadius: 999,
                backgroundColor: i === 0 ? '#a855f7' : CYAN,
              }),
            ),
          ),
        ),
      ),
      footer(
        `${countriesLabel(rows.length)} · ${outletsLabel(opts.totalOutlets)} · first reports seen`,
      ),
    ),
  );
}

export interface FramingItem {
  countryCode: string;
  countryName: string;
  publisherName: string;
  /** The outlet's own headline, as published. */
  headline: string;
}

export function framingCard(opts: {
  title: string;
  dateLabel: string;
  items: readonly FramingItem[];
}): Promise<Png> {
  return card(
    frame(
      header('One story, three headlines', opts.dateLabel),
      h(
        'div',
        {
          fontFamily: 'Space Grotesk',
          fontSize: 40,
          lineHeight: 1.12,
          color: '#ffffff',
          width: INNER,
        },
        clip(opts.title, 90),
      ),
      h(
        'div',
        { width: INNER, flexDirection: 'column', gap: 28 },
        ...opts.items.slice(0, 3).map((it) =>
          h(
            'div',
            {
              width: INNER - 56,
              flexDirection: 'column',
              gap: 12,
              padding: 28,
              borderRadius: 20,
              border: '2px solid #1e293b',
              backgroundColor: 'rgba(15,23,42,0.6)',
            },
            h(
              'div',
              { gap: 12, alignItems: 'center', fontSize: 22, color: MUTED },
              codePill(it.countryCode),
              h('div', { fontWeight: 600, color: '#ffffff', fontSize: 24 }, it.countryName),
              h('div', {}, `· ${clip(it.publisherName, 28)}`),
            ),
            h(
              'div',
              {
                fontSize: 32,
                fontWeight: 600,
                lineHeight: 1.25,
                color: '#ffffff',
                width: INNER - 56,
              },
              `“${clip(it.headline, 120)}”`,
            ),
          ),
        ),
      ),
      footer('Headlines as each outlet published them'),
    ),
  );
}

/**
 * "News flow" on the homepage map: arcs from the country that reported an event first to the
 * countries that followed (src/lib/newsFlows.ts), with a comet that travels each arc.
 *
 * Performance: all drawing is MapLibre's own WebGL (no extra library, no DOM per arc). The
 * comet is a `line-gradient` whose stops move along `line-progress`: one paint update per
 * phase per frame, throttled to ~25 fps, for the newest MAX_LIVE arcs only, and only while
 * the map is visible, the tab is shown, the layer is on and reduced motion is off. Static arcs
 * cost nothing per frame. Arcs are split into three phase groups so comets leave at different
 * times instead of all at once.
 */
import type { ExpressionSpecification, Map as MLMap, MapMouseEvent } from 'maplibre-gl';
import type { FeatureCollection, LineString, Point } from 'geojson';
import { greatCircle } from '../../lib/greatCircle.ts';
import type { NewsFlow } from '../../lib/newsFlows.ts';

const CYAN = '#00F0FF';
const SURGE = '#A855F7';
const PHASES = 3;
/** One comet trip, then a rest before the next (ms). */
const TRIP_MS = 2600;
const REST_MS = 1400;
const CYCLE_MS = TRIP_MS + REST_MS;
/** ~25 fps: smooth for a slow-moving comet, and a third fewer paint updates than 30 fps. */
const FRAME_MS = 40;
/** Only the newest flows carry a comet; older ones stay as static arcs (less work, less clutter). */
const MAX_LIVE = 12;
const TAIL = 0.22;

const LAYERS = ['flows-base', 'flows-ends', ...phaseIds()] as const;
/** Pointer slop around an arc, in pixels (the arcs are thin). */
const HIT_PX = 7;
function phaseIds() {
  return Array.from({ length: PHASES }, (_, i) => `flows-comet-${i}`);
}

/** Gradient for a comet whose head is at `p` (0–1+ along the arc); hidden outside a trip. */
function cometGradient(p: number | null): ExpressionSpecification {
  const clear = 'rgba(0,240,255,0)';
  if (p === null || p <= 0)
    return ['interpolate', ['linear'], ['line-progress'], 0, clear, 1, clear];
  const head = Math.min(p, 1);
  const tail = Math.max(0, p - TAIL);
  const raw: Array<[number, string]> = [
    [0, clear],
    [tail, clear],
    [tail + (p - tail) * 0.4, 'rgba(168,85,247,0.6)'],
    [head, CYAN],
    [head + 0.003, clear],
    [1, clear],
  ];
  // Stops must strictly increase and stay within 0–1.
  const stops: (number | string)[] = [];
  let prev = -1;
  for (const [at, color] of raw) {
    if (at > 1 || at <= prev) continue;
    stops.push(at, color);
    prev = at;
  }
  if (stops.length < 4) return ['interpolate', ['linear'], ['line-progress'], 0, clear, 1, clear];
  return ['interpolate', ['linear'], ['line-progress'], ...stops] as ExpressionSpecification;
}

export interface FlowHover {
  flow: NewsFlow;
  x: number;
  y: number;
}

export interface NewsFlowLayer {
  /** The arc under a map point, if any (the map's click handler leaves those clicks to us). */
  flowAt(point: { x: number; y: number }): NewsFlow | undefined;
  setVisible(on: boolean): void;
  /** Map on screen and tab shown; the animation runs only while active. */
  setActive(active: boolean): void;
  setReducedMotion(reduced: boolean): void;
  destroy(): void;
}

export function addNewsFlowLayer(
  map: MLMap,
  flows: NewsFlow[],
  opts: {
    beforeId?: string;
    onHover: (hover: FlowHover | null) => void;
    /** Click or tap on an arc: pin its card. */
    onOpen: (hover: FlowHover) => void;
    reducedMotion: boolean;
  },
): NewsFlowLayer {
  const lines: FeatureCollection<LineString> = {
    type: 'FeatureCollection',
    features: flows.map((f, i) => ({
      type: 'Feature',
      id: i,
      properties: { i, phase: i % PHASES, live: i < MAX_LIVE, age: f.ageHours },
      geometry: {
        type: 'LineString',
        coordinates: greatCircle(f.from.lngLat, f.to.lngLat),
      },
    })),
  };
  const ends: FeatureCollection<Point> = {
    type: 'FeatureCollection',
    features: flows.flatMap((f) => [
      {
        type: 'Feature' as const,
        properties: { role: 'from' },
        geometry: { type: 'Point' as const, coordinates: f.from.lngLat },
      },
      {
        type: 'Feature' as const,
        properties: { role: 'to' },
        geometry: { type: 'Point' as const, coordinates: f.to.lngLat },
      },
    ]),
  };

  // lineMetrics: needed for line-progress (the comet's position along each arc).
  // tolerance 0: keep every arc point, so arcs stay smooth curves at world zoom.
  map.addSource('flows', { type: 'geojson', data: lines, lineMetrics: true, tolerance: 0 });
  map.addSource('flow-ends', { type: 'geojson', data: ends });
  const before = opts.beforeId && map.getLayer(opts.beforeId) ? opts.beforeId : undefined;

  // Static arc: brighter for newer flows, and brighter toward the destination, so the
  // direction reads even with reduced motion.
  map.addLayer(
    {
      id: 'flows-base',
      type: 'line',
      source: 'flows',
      layout: { 'line-cap': 'round' },
      paint: {
        'line-width': 1.2,
        'line-opacity': ['interpolate', ['linear'], ['get', 'age'], 0, 0.75, 72, 0.5, 168, 0.3],
        'line-gradient': [
          'interpolate',
          ['linear'],
          ['line-progress'],
          0,
          'rgba(168,85,247,0.25)',
          1,
          'rgba(0,240,255,0.55)',
        ],
      },
    },
    before,
  );
  for (let phase = 0; phase < PHASES; phase++) {
    map.addLayer(
      {
        id: `flows-comet-${phase}`,
        type: 'line',
        source: 'flows',
        filter: ['all', ['==', ['get', 'phase'], phase], ['get', 'live']],
        layout: { 'line-cap': 'round' },
        paint: { 'line-width': 2.6, 'line-blur': 0.6, 'line-gradient': cometGradient(null) },
      },
      before,
    );
  }
  map.addLayer(
    {
      id: 'flows-ends',
      type: 'circle',
      source: 'flow-ends',
      paint: {
        'circle-radius': ['match', ['get', 'role'], 'from', 3.2, 2.4],
        'circle-color': ['match', ['get', 'role'], 'from', SURGE, CYAN],
        'circle-opacity': 0.9,
        'circle-blur': 0.3,
      },
    },
    before,
  );
  let visible = true;
  let active = true;
  let reduced = opts.reducedMotion;
  let raf = 0;
  let last = 0;
  const t0 = performance.now();
  const shown: Array<number | null> = Array.from({ length: PHASES }, () => null);

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (now - last < FRAME_MS) return;
    last = now;
    for (let phase = 0; phase < PHASES; phase++) {
      const t = (now - t0 + (phase * CYCLE_MS) / PHASES) % CYCLE_MS;
      const p = t < TRIP_MS ? easeInOut(t / TRIP_MS) * (1 + TAIL) : null;
      // A resting comet is already hidden: no paint update, no repaint for it.
      if (p === null && shown[phase] === null) continue;
      shown[phase] = p;
      map.setPaintProperty(`flows-comet-${phase}`, 'line-gradient', cometGradient(p));
    }
  };
  const sync = () => {
    const run = visible && active && !reduced && flows.length > 0;
    if (run && !raf) raf = requestAnimationFrame(frame);
    if (!run && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      for (const id of phaseIds()) map.setPaintProperty(id, 'line-gradient', cometGradient(null));
      shown.fill(null);
    }
    for (const id of LAYERS) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  };

  // Hit-testing queries the drawn arcs in a small box around the pointer, so no extra
  // invisible layer has to be drawn every frame just to be hoverable.
  const flowAt = (point: { x: number; y: number }): NewsFlow | undefined => {
    if (!visible) return undefined;
    const [f] = map.queryRenderedFeatures(
      [
        [point.x - HIT_PX, point.y - HIT_PX],
        [point.x + HIT_PX, point.y + HIT_PX],
      ],
      { layers: ['flows-base'] },
    );
    const i = f?.properties?.i;
    return typeof i === 'number' ? flows[i] : undefined;
  };
  let hovering = false;
  const onMove = (e: MapMouseEvent) => {
    const flow = flowAt(e.point);
    if (!flow && !hovering) return;
    hovering = Boolean(flow);
    map.getCanvas().style.cursor = flow ? 'pointer' : '';
    opts.onHover(flow ? { flow, x: e.point.x, y: e.point.y } : null);
  };
  const onClick = (e: MapMouseEvent) => {
    const flow = flowAt(e.point);
    if (flow) opts.onOpen({ flow, x: e.point.x, y: e.point.y });
  };
  map.on('mousemove', onMove);
  map.on('click', onClick);
  sync();

  return {
    flowAt,
    setVisible(on) {
      visible = on;
      if (!on) opts.onHover(null);
      sync();
    },
    setActive(on) {
      active = on;
      sync();
    },
    setReducedMotion(r) {
      reduced = r;
      sync();
    },
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      map.off('mousemove', onMove);
      map.off('click', onClick);
    },
  };
}

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

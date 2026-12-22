/**
 * The site's named metrics (PLAN T4.2): one name each, used on every page, card, report and
 * graphic, with an anchor on /about/ that explains the formula and gives a citation line.
 */

export interface Metric {
  name: string;
  anchor: string;
}

/** Per story, 0–100: coverage, velocity and search (src/lib/scoring.ts). */
export const VIRAL_ACTIVITY_SCORE: Metric = {
  name: 'Viral Activity Score',
  anchor: 'viral-activity-score',
};

/** Site-wide, 0–100: the mean score of the ATTENTION_INDEX_COUNTRIES hottest countries. */
export const ATTENTION_INDEX: Metric = {
  name: 'EarthViral Attention Index',
  anchor: 'attention-index',
};

export const ATTENTION_INDEX_COUNTRIES = 10;

export const METRICS = [VIRAL_ACTIVITY_SCORE, ATTENTION_INDEX] as const;

export const metricPath = (m: Metric) => `/about/#${m.anchor}`;

/**
 * "EarthViral Attention Index, EarthViral, https://…/about/#attention-index". Takes the URL
 * builder so this module stays importable from the batch scripts (site.ts reads Astro's env).
 */
export const citeLine = (m: Metric, absoluteUrl: (path: string) => string) =>
  `${m.name}, EarthViral, ${absoluteUrl(metricPath(m))}`;

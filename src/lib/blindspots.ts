/**
 * Global Blindspots (PLAN.md T2.6): stories big in their own country that no US or UK story
 * EarthViral tracks picked up. The claim is about EarthViral's own data only, so the wording
 * on the page says exactly that ("no matching story among the US and UK stories EarthViral
 * tracks"), never "ignored by Western media".
 *
 * A story qualifies with a score of at least MIN_SCORE, at least MIN_OUTLETS outlets, an
 * indexable page, and no US or UK story within WINDOW_HOURS that either matches it
 * (crossCountry.ts) or shares one of its specific entity tags: the second check is looser than
 * a match on purpose, since a missed match would make the claim false.
 *
 * Nor does a story that a US or UK outlet's headline matched, though that headline never became
 * a story (the batch's rolling pool of US/UK headlines, referenceCoverage.ts).
 *
 * A story whose own sources include a US or UK outlet (BBC World, The Guardian's world desk,
 * a US outlet via GDELT) never qualifies: its page would credit the coverage it says is missing
 * (/news/ru/finland-shoots-down-unmanned-object/ cited the BBC, December 2026).
 *
 * Lists keep one story per country: Indonesia has the most feeds, so its stories pass the outlet
 * bar most easily, and 15 of the first 17 blindspots were Indonesian.
 */
import { outletCountryOf } from '../../scripts/lib/fetchers/rssSources.ts';
import { MAX_TAG_STORIES, relatedCoverage } from './crossCountry.ts';
import { oneStoryPerEvent } from './globalTrending.ts';
import { countOutlets } from './publisherPolicy.ts';
import { isIndexableStory } from './spread.ts';
import type { ViralClusterStaticRecord } from './types.ts';

type Story = ViralClusterStaticRecord;

export const MIN_SCORE = 70;
export const MIN_OUTLETS = 5;
export const WINDOW_HOURS = 72;
/** Countries whose coverage the claim is about. */
export const REFERENCE_COUNTRIES: readonly string[] = ['US', 'GB'];
/** The homepage strip: at most HOME_SIZE stories from the last HOME_DAYS, hidden below HOME_MIN. */
export const HOME_SIZE = 3;
export const HOME_MIN = 2;
export const HOME_DAYS = 7;

const hours = (a: Story, b: Story) =>
  Math.abs(Date.parse(a.firstDetectedAt) - Date.parse(b.firstDetectedAt)) / 3_600_000;

const outlets = (c: Story) => countOutlets(c.sources);

const tagCounts = new WeakMap<readonly Story[], Map<string, number>>();
function specificTags(c: Story, all: readonly Story[]): string[] {
  let counts = tagCounts.get(all);
  if (!counts) {
    counts = new Map();
    for (const s of all)
      for (const t of s.entityTags) counts.set(t.slug, (counts.get(t.slug) ?? 0) + 1);
    tagCounts.set(all, counts);
  }
  return c.entityTags.map((t) => t.slug).filter((t) => (counts.get(t) ?? 0) <= MAX_TAG_STORIES);
}

/**
 * Major US and UK outlets that reach EarthViral only through GDELT, not a feed of their own.
 * Any `.uk` site counts too.
 */
const REFERENCE_OUTLET_DOMAINS = new Set([
  'apnews.com',
  'reuters.com',
  'nytimes.com',
  'washingtonpost.com',
  'wsj.com',
  'cnn.com',
  'cbsnews.com',
  'nbcnews.com',
  'abcnews.go.com',
  'foxnews.com',
  'nypost.com',
  'usatoday.com',
  'latimes.com',
  'bloomberg.com',
  'breitbart.com',
  'theguardian.com',
  'ft.com',
  'economist.com',
]);

/** A US or UK outlet: by its feed (BBC World included), the list above, or a `.uk` domain. */
export function isReferenceOutlet(domain: string): boolean {
  const d = domain.toLowerCase().replace(/^www\./, '');
  const country = outletCountryOf(d);
  if (country) return REFERENCE_COUNTRIES.includes(country);
  return REFERENCE_OUTLET_DOMAINS.has(d) || d.endsWith('.uk');
}

export function isBlindspot(c: Story, all: readonly Story[]): boolean {
  if (REFERENCE_COUNTRIES.includes(c.countryCode)) return false;
  // Its own coverage includes a US or UK outlet (BBC World reports are filed under the country
  // they are about): "no US or UK coverage" would contradict the page's own source list.
  if (c.sources.some((s) => isReferenceOutlet(s.publisherDomain))) return false;
  // A US or UK outlet ran a matching headline that never became a story (referenceCoverage.ts).
  if (c.usUkCoverage) return false;
  // About another country (T2.4): not news at home that the US and UK missed.
  if (c.aboutCountry) return false;
  if (c.viralScore < MIN_SCORE || outlets(c) < MIN_OUTLETS || !isIndexableStory(c)) return false;
  const near = (s: Story) =>
    REFERENCE_COUNTRIES.includes(s.countryCode) && hours(c, s) <= WINDOW_HOURS;
  if (relatedCoverage(c, all).some((r) => near(r.story))) return false;
  const tags = new Set(specificTags(c, all));
  return !all.some((s) => near(s) && s.entityTags.some((t) => tags.has(t.slug)));
}

/** Qualifying stories, highest score first, one per event and one per country. */
export function blindspots(stories: readonly Story[], all: readonly Story[]): Story[] {
  const seen = new Set<string>();
  return oneStoryPerEvent(
    stories.filter((c) => isBlindspot(c, all)).sort((a, b) => b.viralScore - a.viralScore),
    all,
  ).filter((c) => !seen.has(c.countryCode) && seen.add(c.countryCode));
}

/** The homepage strip: recent blindspots, or none when fewer than HOME_MIN. */
export function homeBlindspots(
  stories: readonly Story[],
  all: readonly Story[],
  referenceIso: string,
): Story[] {
  const since = Date.parse(referenceIso) - HOME_DAYS * 86_400_000;
  const picks = blindspots(
    stories.filter((c) => Date.parse(c.firstDetectedAt) >= since),
    all,
  ).slice(0, HOME_SIZE);
  return picks.length >= HOME_MIN ? picks : [];
}

/** The wording every blindspot block uses: a claim about EarthViral's data only. */
export const BLINDSPOT_NOTE =
  'Big in their own country, with no matching story among the US and UK stories EarthViral tracks within three days.';

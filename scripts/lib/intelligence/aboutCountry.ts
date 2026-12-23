/**
 * Story country vs publisher country (PLAN.md T2.4). A story is filed under the country whose
 * feeds carried it; the AI also says which country it is about. That answer is kept only when
 * the coverage itself supports it, counting the articles (headline or snippet) that mention
 * each tracked country (detectCountry.ts aliases, demonyms and major cities included):
 *
 * - another tracked country X: at least FOREIGN_MIN_ARTICLES articles mention X, and at least
 *   FOREIGN_RATIO times as many as mention the home country. Weaker evidence let through home
 *   stories whose local places are not aliases (a Supercars title won in Adelaide, a Racing
 *   NSW rule, Japan protesting Russian aircraft). X must also be the one most-mentioned other
 *   country: on a tie (a Taiwan election story naming China as often as Taiwan) the AI's pick
 *   is not trusted, since a wrong country label is worse than none. But when no article names
 *   the home country at all, the story is not home news either way: it is labelled "world"
 *   (Zelenskyy on NATO, New Zealand vs Australia, Israel in Gaza, all in other feeds; none was
 *   labelled before, so they were listed as their feed country's own news);
 * - "world" (not about one country): no article mentions the home country, the articles mention
 *   at least WORLD_MIN_COUNTRIES different other countries, and at least FOREIGN_MIN_ARTICLES
 *   articles name one (a single article on Japan Airlines that also named China was not
 *   enough).
 *
 * Anything else, including a disagreement, keeps today's behaviour: the story is about its
 * home country (no field stored).
 */
import { mentionedCountries } from './detectCountry.ts';
import { COUNTRY_BY_CODE } from '../countries.ts';

export const WORLD = 'world';
export const WORLD_MIN_COUNTRIES = 2;
export const FOREIGN_MIN_ARTICLES = 2;
export const FOREIGN_RATIO = 2;

/** Articles (headline or snippet) mentioning each tracked country. */
export function countryEvidence(
  articles: ReadonlyArray<{ title: string; snippet?: string }>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of articles)
    for (const code of new Set(mentionedCountries(`${a.title}\n${a.snippet ?? ''}`)))
      counts.set(code, (counts.get(code) ?? 0) + 1);
  return counts;
}

export type AboutDecision =
  | { about: undefined; reason: 'home' | 'missing' | 'invalid' | 'unsupported' }
  | { about: string; reason: 'foreign' | 'world' | 'tie' };

/** The validated about-country: a tracked code other than home, "world", or undefined (home). */
export function resolveAboutCountry(
  proposed: string | undefined | null,
  home: string,
  coverage: ReadonlyArray<{ title: string; snippet?: string }>,
): AboutDecision {
  // A one-source story can't have two articles naming the country: its headline and snippet
  // count as two mentions instead, so the country must be in both ("Malaysia's East Coast Rail
  // Link takes maiden trip" / "…the Malaysian line…"). One mention alone stays unsupported.
  const articles =
    coverage.length === 1 && coverage[0]!.snippet
      ? [{ title: coverage[0]!.title }, { title: coverage[0]!.snippet }]
      : coverage;
  const value = proposed?.trim();
  if (!value) return { about: undefined, reason: 'missing' };
  const code = value.toLowerCase() === WORLD ? WORLD : value.toUpperCase();
  if (code === home) return { about: undefined, reason: 'home' };
  if (code !== WORLD && !COUNTRY_BY_CODE.has(code)) return { about: undefined, reason: 'invalid' };
  const evidence = countryEvidence(articles);
  const atHome = evidence.get(home) ?? 0;
  if (code === WORLD) {
    const others = [...evidence.keys()].filter((c) => c !== home).length;
    const naming = articles.filter((a) =>
      mentionedCountries(`${a.title}\n${a.snippet ?? ''}`).some((c) => c !== home),
    ).length;
    return atHome === 0 && others >= WORLD_MIN_COUNTRIES && naming >= FOREIGN_MIN_ARTICLES
      ? { about: WORLD, reason: 'world' }
      : { about: undefined, reason: 'unsupported' };
  }
  const there = evidence.get(code) ?? 0;
  if (there < FOREIGN_MIN_ARTICLES || there < FOREIGN_RATIO * atHome)
    return { about: undefined, reason: 'unsupported' };
  const tied = [...evidence].some(([c, n]) => c !== code && c !== home && n >= there);
  if (!tied) return { about: code, reason: 'foreign' };
  return atHome === 0
    ? { about: WORLD, reason: 'tie' }
    : { about: undefined, reason: 'unsupported' };
}

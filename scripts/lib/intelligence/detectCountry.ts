/** Decide which tracked country an article is about, from its headline (and snippet). */
import { CASE_SENSITIVE_ALIASES, COUNTRIES } from '../countries.ts';

interface AliasMatcher {
  code: string;
  alias: string;
  re: RegExp;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MATCHERS: AliasMatcher[] = COUNTRIES.flatMap((c) =>
  c.aliases.map((alias) => ({
    code: c.code,
    alias,
    re: new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRe(alias)}(?![\\p{L}\\p{N}])`,
      CASE_SENSITIVE_ALIASES.has(alias) ? 'gu' : 'giu',
    ),
  })),
);

/**
 * Place names that are also common first names or surnames: "Wellington Dias" is a Brazilian
 * minister, not New Zealand (a Folha story on him was filed under NZ, December 2026);
 * "Sydney Sweeney", "Paris Hilton", "Milan Kundera", "Denzel Washington". Such a match is
 * name-like when a capitalised word sits right before or after it, and then counts only if the
 * text also names the country another way ("Floods in Wellington, New Zealand").
 */
export const NAME_PRONE_ALIASES: ReadonlySet<string> = new Set([
  'Wellington',
  'Sydney',
  'Paris',
  'Milan',
  'Washington',
  'Perth',
]);
/** Capitalised words after a place name that keep it a place ("Sydney Opera House"). */
const PLACE_WORDS = new Set(
  'Airport Agreement Accord Olympics Games Opera Harbour Harbor Region Police Fashion Marathon Metro Zoo City Council Court Hospital Mayor Summit Saint Masters Open Swans'.split(
    ' ',
  ),
);
/** Capitalised words before a place name in Title Case headlines ("Fire In Sydney"). */
const FUNCTION_WORDS = new Set(
  'A An The In At On Of To From For Near Across Around Outside Inside Into Over Under By With And Or But As Greater Central North South East West Northern Southern Eastern Western Downtown Visits Visit Hits Hit Rocks Historic Iconic Famous Old New Inter Vs'.split(
    ' ',
  ),
);

/** Name-prone places that are also common surnames ("Denzel Washington", "Hotman Paris"). */
const SURNAME_PRONE = new Set(['Washington', 'Paris']);

function nameLike(alias: string, text: string, index: number, length: number): boolean {
  const before = /(\p{Lu}[\p{L}]*)[ \t]+$/u.exec(text.slice(0, index))?.[1];
  // "In Sydney", "Hit Wellington" (Title Case headlines), "AC Milan", "FC …": a place or club.
  if (before && (FUNCTION_WORDS.has(before) || before === before.toUpperCase())) return false;
  // "Washington DC", "Paris FC", "Sydney MP": an abbreviation after it keeps it a place.
  if (/^[ \t]+\p{Lu}{2,}(?![\p{L}])/u.test(text.slice(index + length))) return false;
  // A capitalised word with lower case after it: "Wellington Dias", "Sydney Sweeney". All-caps
  // abbreviations ("Washington DC", "Paris FC", "Sydney MP") keep it a place.
  const after = /^[ \t]+(\p{Lu}\p{Ll}[\p{L}'’-]*)/u.exec(text.slice(index + length))?.[1];
  if (after && !PLACE_WORDS.has(after) && !PLACE_WORDS.has(after.split('-')[0]!)) return true;
  return !!before && SURNAME_PRONE.has(alias); // "Denzel Washington", "Hotman Paris"
}

/**
 * All tracked countries mentioned, in order of first appearance. A name-prone place name next
 * to a capitalised word is not counted unless the country is named another way.
 */
/** "US$18 billion" is an amount, not a mention of the United States. */
const CURRENCY = /\bU\.?S\.?\s?\$/g;

export function mentionedCountries(raw: string, context?: string): string[] {
  const text = raw.replace(CURRENCY, '$');
  const hits: Array<{ code: string; index: number; weak: boolean }> = [];
  for (const m of MATCHERS)
    for (const found of text.matchAll(m.re)) {
      const weak =
        NAME_PRONE_ALIASES.has(m.alias) && nameLike(m.alias, text, found.index, found[0].length);
      hits.push({ code: m.code, index: found.index, weak });
      if (!weak) break;
    }
  const strong = new Set(hits.filter((h) => !h.weak).map((h) => h.code));
  // A name-like match stands only when the country is also named another way: elsewhere in
  // the text, or in `context` (a headline's snippet).
  const corroborated = (code: string) =>
    strong.has(code) ||
    (context !== undefined && context !== raw && mentionedCountries(context).includes(code));
  hits.sort((a, b) => a.index - b.index);
  return [...new Set(hits.filter((h) => corroborated(h.code)).map((h) => h.code))];
}

/**
 * Rules:
 *  - National outlet: stays with its home country unless the headline names exactly
 *    one *other* tracked country and not the home country (e.g. Antara on Japan).
 *  - Global wire (no home country): the first country named in the headline, else the
 *    snippet; articles naming no tracked country are dropped (returns null).
 */
export function detectCountry(
  title: string,
  snippet: string,
  homeCountry: string | null,
): string | null {
  const inTitle = mentionedCountries(title, `${title}\n${snippet}`);
  if (homeCountry) {
    if (inTitle.includes(homeCountry)) return homeCountry;
    const others = inTitle.filter((c) => c !== homeCountry);
    return others.length === 1 ? others[0]! : homeCountry;
  }
  return inTitle[0] ?? mentionedCountries(snippet)[0] ?? null;
}

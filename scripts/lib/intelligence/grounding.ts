/**
 * Grounding check for AI story summaries: finds numbers and names in the summary that appear
 * nowhere in the model's input (headlines + snippets). These are the typical signs of the model
 * filling a thin input with outside knowledge or invention ("the deadliest since 1999", a
 * product name no source mentions).
 *
 * It is a heuristic, tuned to avoid false alarms rather than to catch everything:
 * - numbers of two or more digits must appear in the input (allowing "11.111" = "11,111" and
 *   Indonesian "11 ribu" = "11,000"); single digits are ignored;
 * - capitalised words must appear in the input (case-insensitive, or as a stem: "Papuan" ↔
 *   "Papua"), unless they are common words of English news style (titles, directions, months,
 *   institution words) that translations from other languages introduce.
 */
import { COUNTRIES } from '../countries.ts';

/** Capitalised words that translation and news style add legitimately; never flagged. */
const COMMON = new Set(
  `a an the and or but of in on at to for from by with as after before during following over under about into amid against between among across within without since until while when where who what which why how this that these those it its their his her they he she we our there here
  is are was were be been has have had will would could should may might must can did does do not no yes also more most than then very only just both each other another some all any many several few new latest early late
  monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december
  tue tues wed thu thur thurs fri feb apr jun jul aug sep sept oct nov dec
  north south east west northern southern eastern western northeast northwest southeast southwest central upper lower greater
  president vice prime minister ministry minister's governor mayor regent chief head deputy secretary general director spokesperson spokesman spokeswoman official officials ambassador envoy chairman chair commissioner inspector colonel general admiral lieutenant major captain sergeant brigadier police national regional provincial district city regency village province state states federal republic kingdom united union people's democratic
  party council court supreme high appeals parliament house senate assembly congress cabinet government administration opposition coalition alliance commission committee agency office department bureau authority authorities service services command forces force army navy air military defence defense security intelligence foreign interior home finance health education energy affairs trade justice transport transportation environment police's
  company corporation group holdings limited ltd inc co bank exchange market university hospital school college institute centre center foundation association organisation organization network media press news agency airport station port harbour harbor street road highway expressway bridge tunnel island islands river mount mountain lake sea strait gulf bay coast peninsula
  international global world european asian african american western eastern middle
  fire rescue civil emergency disaster management mitigation response relief protection
  immigration customs forestry agriculture fisheries maritime tourism labour labor manpower industry industrial
  procurement investment development planning public works housing welfare social religious religion culture
  tax taxation revenue audit auditor budget treasury statistics election elections electoral executive legislative
  judicial constitutional attorney prosecutor prosecutors prosecution investigation investigations anti corruption eradication
  english
  people consultative representative representatives regional coordinating law laws human rights directorate traffic
  expenditure spending task transformation trainers training reform reforms programme program project
  cancer heart medical
  women men women's men's youth junior senior cup league football professional premier championship championships champions tournament final club team
  nations asia europe africa oceania americas british england scotland wales ceo special armed award awards grand prix islamic securities
  mr mrs ms dr prof sir
  breaking update live report reports`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Words the summary may use when the input only has a local name or abbreviation for them:
 * Indonesian place names ("Jawa Timur" → "East Java") and party acronyms ("BJP" → "Bharatiya
 * Janata Party"). The key is accepted when any of its aliases is a word of the input.
 */
const ALIASES: Record<string, string[]> = {
  java: ['jawa', 'jatim', 'jateng', 'jabar'],
  sumatra: ['sumatera', 'sumut', 'sumbar', 'sumsel'],
  borneo: ['kalimantan'],
  bharatiya: ['bjp'],
  janata: ['bjp', 'rjd', 'jdu'],
  rashtriya: ['rjd'],
  dal: ['rjd', 'jdu'],
  aam: ['aap'],
  aadmi: ['aap'],
  lok: ['loksabha', 'लोकसभा'],
  sabha: ['loksabha', 'rajyasabha', 'लोकसभा', 'राज्यसभा'],
  // Translations of words that local-language sources use ("jelang Nataru" → "ahead of
  // Christmas and New Year"; "Câmara" → "Chamber of Deputies").
  christmas: ['natal', 'nataru', 'natale', 'navidad', 'noel', 'weihnachten', 'krismas'],
  year: ['tahun', 'nataru', 'tahunbaru', 'ano', 'anno'],
  correctional: ['pemasyarakatan', 'lapas', 'rutan', 'penjara'],
  narcotics: ['narkoba', 'narkotika', 'narkotik', 'narcoticos'],
  toll: ['tol'],
  chamber: ['camara', 'kadin'],
  commerce: ['kadin', 'dagang', 'perdagangan', 'comercio'],
};

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Digits of every number in the text, plus "N ribu/thousand" and "N juta/million" scaled. */
function numbersIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d[\d.,]*\d|\d/g)) out.add(m[0].replace(/[.,]/g, ''));
  for (const m of text.matchAll(
    /(\d+)(?:[.,](\d+))?\s*(ribu|thousand|rb|juta|million|miliar|billion)\b/gi,
  )) {
    const scale = /ribu|thousand|rb/i.test(m[3]!) ? 1e3 : /juta|million/i.test(m[3]!) ? 1e6 : 1e9;
    out.add(String(Math.round(Number(`${m[1]}.${m[2] ?? 0}`) * scale)));
  }
  if (/\b(half|halve[sd]?|separuh|setengah)\b/i.test(text)) out.add('50');
  return out;
}

export interface GroundingInput {
  countryName: string;
  articles: Array<{ title: string; snippet: string; publishedAt: string; publisherName: string }>;
}

export interface Ungrounded {
  numbers: string[];
  names: string[];
}

/** Numbers and names in `text` that the input never mentions. */
export function ungroundedTerms(text: string, input: GroundingInput): Ungrounded {
  const source = [
    input.countryName,
    ...input.articles.flatMap((a) => [a.title, a.snippet, a.publishedAt, a.publisherName]),
    ...COUNTRIES.map((c) => c.name),
  ].join(' \n ');
  const folded = fold(source);
  const sourceWords = new Set(folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const sourceNumbers = numbersIn(source);

  const numbers = new Set<string>();
  for (const m of text.matchAll(/\d[\d.,]*\d|\d/g)) {
    const digits = m[0].replace(/[.,]/g, '');
    if (digits.length < 2) continue;
    // "11,000" when the input says "11.111" or "11 ribu": accept a rounded figure.
    const rounded = [...sourceNumbers].some(
      (n) =>
        n === digits ||
        (digits.length >= 4 &&
          n.length === digits.length &&
          /0{2,}$/.test(digits) &&
          n.startsWith(digits.replace(/0+$/, ''))),
    );
    if (!rounded) numbers.add(m[0]);
  }

  const names = new Set<string>();
  // Only mid-sentence capitals: a sentence's first word is capitalised whatever it is. Callers
  // pass prose (bullets, context paragraph), not title-case headlines.
  for (const m of text.matchAll(/(?<![.!?:]\s|^|["“(]\s?)\b[A-Z][\p{L}'’]{2,}(?:-[\p{L}'’]+)*/gu)) {
    const parts = m[0].replace(/['’]s$/, '').split('-');
    const unknown = parts.filter((part) => {
      const word = fold(part);
      if (word.length < 3 || COMMON.has(word) || sourceWords.has(word)) return false;
      if (ALIASES[word]?.some((alias) => sourceWords.has(alias))) return false;
      // Simple plurals: "Cups" when the input or the common words have "Cup".
      const singular = word.endsWith('s') ? word.slice(0, -1) : '';
      if (singular.length >= 3 && (COMMON.has(singular) || sourceWords.has(singular))) return false;
      // Demonyms and inflections: "Papuan" ↔ "Papua", "Indonesian" ↔ "Indonesia", "Chinese" ↔ "China".
      const stem = word.slice(0, Math.max(4, word.length - 3));
      return !(word.length >= 5 && folded.includes(stem));
    });
    if (unknown.length > 0) names.add(m[0]);
  }
  return { numbers: [...numbers], names: [...names] };
}

export const isGrounded = (u: Ungrounded) => u.numbers.length === 0 && u.names.length === 0;

/** All flagged terms, for logs and retry feedback. */
export const flaggedTerms = (u: Ungrounded) => [...u.numbers, ...u.names];

/**
 * Removes sentences that contain any flagged term. Used as the last resort after a retry,
 * so an unsupported detail never reaches the page.
 */
export function dropSentences(text: string, terms: string[]): string {
  if (terms.length === 0) return text;
  const sentences = text.match(/[^.!?]+[.!?]+(?:["'”’)]+)?\s*|[^.!?]+$/g) ?? [text];
  return sentences
    .filter((s) => !terms.some((t) => s.includes(t)))
    .join('')
    .trim();
}

/**
 * Outlet counts never go into story text (editorial accuracy E2). A count written into a
 * summary ("covered by ten independent outlets") goes stale as soon as coverage grows, and
 * then contradicts the live count the page shows next to it (278 of 1,107 such texts did).
 * The model is given the breadth of coverage in words instead, and any count it still writes,
 * or that stored text already carries, becomes "multiple".
 */

/** Coverage breadth in words, for the prompt and the non-AI sentence. */
export function coverageBreadth(outlets: number): string {
  if (outlets <= 1) return 'a single outlet';
  if (outlets <= 3) return 'a few outlets';
  if (outlets <= 7) return 'several outlets';
  return 'many outlets';
}

const NUMBER_WORDS = [
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
  'thirty',
  'forty',
  'fifty',
]
  .map((w) => `[${w[0]}${w[0]!.toUpperCase()}]${w.slice(1)}`)
  .join('|');
// Up to three describing words between the number and the noun ("ten independent media
// outlets", "five Indian news outlets"). Case-sensitive, so a capitalised word is a name, not
// any word. Not "sources": "two sources said" means informants.
const COUNT = new RegExp(
  `\\b(?:[Aa]t least |[Mm]ore than |[Oo]ver |[Ss]ome )?(\\d{1,4}|${NUMBER_WORDS})((?:\\s+(?:independent|different|separate|distinct|major|other|international|domestic|local|national|regional|news|media|verified|financial|online|[A-Z][a-z]+)){0,3})\\s+(outlets|publishers|publications|news organi[sz]ations|media organi[sz]ations)\\b`,
  'g',
);

// Only counts of news coverage: "the chain has 12 outlets in Jakarta" means shops.
const ABOUT_COVERAGE =
  /\b(?:cover(?:s|ed|ing|age)?|report(?:s|ed|ing)?|publish(?:ed|ing)?|track(?:ed|ing)?|carried|picked up|independent|news|media|press|according|headlines?|articles?|attention|viral|trending)\b/i;

/** The sentence around position `at` in `text`. */
function sentenceAt(text: string, at: number): string {
  const start = Math.max(text.lastIndexOf('. ', at), text.lastIndexOf('\n', at)) + 1;
  const end = text.slice(at).search(/[.!?](\s|$)/);
  return text.slice(start, end < 0 ? undefined : at + end);
}

/** The text with every count of two or more news outlets replaced by "multiple". */
export function stripOutletCounts(text: string): string {
  return text.replace(COUNT, (match, n: string, between: string | undefined, noun: string, at) => {
    if (/^\d+$/.test(n) && Number(n) < 2) return match;
    if (!ABOUT_COVERAGE.test(sentenceAt(text, at))) return match;
    const start = at === 0 || /[.!?]\s+$/.test(text.slice(0, at));
    return `${start ? 'Multiple' : 'multiple'}${between ?? ''} ${noun}`;
  });
}

type Prose = {
  metaDescription: string;
  aiSummaryBullets: string[];
  aiContextParagraph: string;
  whyItIsViral: string;
};

/** A summary's prose fields without outlet counts; the same object when nothing changed. */
export function withoutOutletCounts<T extends Prose>(t: T): T {
  const next = {
    ...t,
    metaDescription: stripOutletCounts(t.metaDescription),
    aiSummaryBullets: t.aiSummaryBullets.map(stripOutletCounts),
    aiContextParagraph: stripOutletCounts(t.aiContextParagraph),
    whyItIsViral: stripOutletCounts(t.whyItIsViral),
  };
  const same =
    next.metaDescription === t.metaDescription &&
    next.aiContextParagraph === t.aiContextParagraph &&
    next.whyItIsViral === t.whyItIsViral &&
    next.aiSummaryBullets.every((b, i) => b === t.aiSummaryBullets[i]);
  return same ? t : next;
}

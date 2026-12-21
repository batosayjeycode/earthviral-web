/**
 * Editorial checks on AI story summaries (editorial accuracy E3, E4), on top of the grounding
 * check (grounding.ts), which only asks whether a number or name appears anywhere in the input.
 *
 * - Contested figures (E3): a death toll, injury, missing or arrest count that only one outlet
 *   reports while others report a different figure must be attributed in its sentence
 *   ("50, according to The West Australian"). The Chinakuri mine summary stated "the official
 *   death toll has reached 50" from one Australian report while Indian outlets still said 42.
 * - Unsupported titles (E4): a title before a name ("Mayor Andy Burnham") must appear with that
 *   name in at least one source. Models fill in a title from their training, which goes out of
 *   date: no source of the nuclear test veterans story called Burnham "Mayor".
 *
 * Both are heuristics tuned against false alarms: they look only at casualty-type figures and
 * at a fixed list of titles, and accept a title in any of the sources' languages.
 */
import type { GroundingInput } from './grounding.ts';

const fold = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

// ── Contested figures ────────────────────────────────────────────────────────

export type FigureKind = 'dead' | 'injured' | 'missing' | 'arrested';

/** Words that say what a number counts, in the summary (English) and the sources' languages. */
const KIND_WORDS: Record<FigureKind, string[]> = {
  dead: [
    'dead',
    'deaths',
    'death',
    'died',
    'killed',
    'kills',
    'killing',
    'fatalities',
    'bodies',
    'lives',
    'toll',
    'tewas',
    'meninggal',
    'mortos',
    'mortes',
    'morte',
    'muertos',
    'fallecidos',
    'morts',
    'tues',
    'tote',
    'toten',
  ],
  injured: [
    'injured',
    'injuries',
    'wounded',
    'hurt',
    'luka',
    'terluka',
    'feridos',
    'heridos',
    'blesses',
    'verletzte',
  ],
  missing: [
    'missing',
    'trapped',
    'unaccounted',
    'hilang',
    'terjebak',
    'desaparecidos',
    'disparus',
    'vermisst',
    'soterrados',
  ],
  arrested: [
    'arrested',
    'arrests',
    'detained',
    'custody',
    'ditangkap',
    'diamankan',
    'presos',
    'detidos',
    'detenidos',
    'arretes',
    'festgenommen',
  ],
};
const KIND_OF = new Map<string, FigureKind>(
  (Object.entries(KIND_WORDS) as Array<[FigureKind, string[]]>).flatMap(([k, words]) =>
    words.map((w) => [w, k] as const),
  ),
);
/** Words allowed between a number and what it counts ("42 coal miners were killed"). */
const FILLER = new Set(
  'people persons workers miners others more of were was have had been are is the a an orang pessoas personas personnes menschen ainda already now so far at least confirmed reportedly reported'.split(
    ' ',
  ),
);
/** Words allowed between what is counted and a number after it ("death toll has reached 50"). */
const LINKING = new Set(
  'least has have had rises rose risen rise reach reaches reached reaching climbs climbed climbing stands stood hit hits jumped jumps increased increases to at now of is was are were up mencapai menjadi sobe subiu chega chegou para a de em atinge'.split(
    ' ',
  ),
);
/** Numbers that are ages or durations, not counts: "died at 101", "62 years old". */
const AGE_BEFORE = new Set(['age', 'aged', 'usia', 'idade', 'umur']);
const AGE_AFTER = new Set(
  'years year months month days old anos tahun meses bulan ans jahre'.split(' '),
);

/** (figure, kind) pairs in a text: "42 dead", "death toll rises to 42", "killing 12". */
export function figuresIn(text: string): Array<{ figure: string; kind: FigureKind }> {
  // Clauses: a figure never borrows its kind across "," ";" or a sentence end.
  const out: Array<{ figure: string; kind: FigureKind }> = [];
  // Clause breaks keep "1,700" and "5.8" whole: a comma or point between digits is part of
  // the number.
  for (const clause of fold(text).split(/,(?!\d)|\.(?!\d)|[;:!?()\n]|\s[-–—]\s/)) {
    const tokens = clause.split(/\s+/).filter(Boolean);
    tokens.forEach((t, i) => {
      const m = t.match(/^(\d{1,3}(?:[.,]\d{3})+|\d+)$/);
      if (!m) return;
      const figure = m[1]!.replace(/[.,]/g, '');
      // Years are not casualty counts, nor are ages ("died at 101", "aged 62").
      if (figure.length === 4 && /^(19|20)\d\d$/.test(figure)) return;
      if (AGE_BEFORE.has(tokens[i - 1] ?? '') || AGE_AFTER.has(tokens[i + 1] ?? '')) return;
      if (
        tokens[i - 1] === 'at' &&
        /^(died|dies|dead|death|meninggal|morreu|murio|muere)$/.test(tokens[i - 2] ?? '')
      )
        return;
      let kind: FigureKind | undefined;
      // What follows the number names what it counts ("42 dead", "20 workers trapped").
      for (let j = i + 1; j < Math.min(tokens.length, i + 5) && !kind; j++) {
        if (/^\d/.test(tokens[j]!)) break;
        kind = KIND_OF.get(tokens[j]!);
        if (!kind && !FILLER.has(tokens[j]!)) break;
      }
      // Else what precedes it, through linking words only ("death toll has reached 50",
      // "killing 12"; not "arrested after holding 20 monks").
      for (let j = i - 1; j >= Math.max(0, i - 5) && !kind; j--) {
        kind = KIND_OF.get(tokens[j]!);
        if (!kind && !LINKING.has(tokens[j]!)) break;
      }
      if (kind) out.push({ figure, kind });
    });
  }
  return out;
}

export interface FigureIssue {
  figure: string;
  kind: FigureKind;
  /** Outlets reporting this figure (0 or 1). */
  supportedBy: string[];
  /** Other figures for the same count, with the outlets reporting them. */
  others: Array<{ figure: string; outlets: string[] }>;
  sentence: string;
}

const ATTRIBUTION =
  /\b(according to|reported by|reports? that|said|says|citing|cited|per|vary|varied|varies|differ|differs|differed|differing|conflicting|some (?:reports|accounts|outlets|sources)|others? (?:report|reported|put|say))\b/i;
/** A rival figure needs this many outlets before a lone figure counts as contested. */
export const RIVAL_MIN_OUTLETS = 2;

/** Sentences of a text. */
const sentences = (text: string) => text.split(/(?<=[.!?])\s+/).filter((s) => s.trim());

/**
 * Figures in `text` that at most one outlet reports while other outlets report a different
 * figure for the same count, in sentences that do not attribute them.
 */
export function contestedFigures(text: string, input: GroundingInput): FigureIssue[] {
  const byOutlet = new Map<string, Set<string>>(); // outlet → "kind:figure"
  for (const a of input.articles) {
    const set = byOutlet.get(a.publisherName) ?? new Set<string>();
    for (const f of figuresIn(`${a.title}. ${a.snippet}`)) set.add(`${f.kind}:${f.figure}`);
    byOutlet.set(a.publisherName, set);
  }
  const issues: FigureIssue[] = [];
  const seen = new Set<string>();
  for (const sentence of sentences(text)) {
    for (const { figure, kind } of figuresIn(sentence)) {
      const key = `${kind}:${figure}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const supportedBy = [...byOutlet].filter(([, s]) => s.has(key)).map(([o]) => o);
      if (supportedBy.length > 1) continue;
      const others = new Map<string, string[]>();
      for (const [outlet, s] of byOutlet) {
        if (s.has(key)) continue;
        for (const k of s)
          if (k.startsWith(`${kind}:`) && k !== key)
            others.set(k.slice(kind.length + 1), [
              ...(others.get(k.slice(kind.length + 1)) ?? []),
              outlet,
            ]);
      }
      // Contested only against a figure two outlets agree on (Chinakuri: 42 from three).
      // Lone rival figures are usually another incident in the same story.
      if (![...others.values()].some((o) => new Set(o).size >= RIVAL_MIN_OUTLETS)) continue;
      const named = supportedBy.some((o) => fold(sentence).includes(fold(o)));
      if (named || ATTRIBUTION.test(sentence)) continue;
      issues.push({
        figure,
        kind,
        supportedBy,
        others: [...others].map(([f, outlets]) => ({ figure: f, outlets: [...new Set(outlets)] })),
        sentence,
      });
    }
  }
  return issues;
}

const KIND_LABEL: Record<FigureKind, string> = {
  dead: 'deaths',
  injured: 'injured',
  missing: 'missing or trapped',
  arrested: 'arrests',
};

/** Feedback for the retry prompt. */
export function figureFeedback(i: FigureIssue): string {
  const others = i.others
    .map(
      (o) =>
        `${o.figure} (${o.outlets.slice(0, 3).join(', ')}${o.outlets.length > 3 ? ', …' : ''})`,
    )
    .join('; ');
  return `"${i.figure}" ${KIND_LABEL[i.kind]} is reported by ${i.supportedBy.length ? `only ${i.supportedBy[0]}` : 'no outlet'}, while other outlets report ${others}. Either attribute it in the same sentence ("according to ${i.supportedBy[0] ?? 'the outlet'}") or use the figure most outlets report, saying that reports differ.`;
}

// ── Unsupported titles ───────────────────────────────────────────────────────

/** A title in the summary, and the words that state it in the sources' languages. */
const TITLES: Array<[string, string[]]> = [
  [
    'Deputy Prime Minister',
    ['deputy prime minister', 'deputy pm', 'wakil perdana menteri', 'vice-primeiro-ministro'],
  ],
  [
    'Prime Minister',
    [
      'prime minister',
      'pm',
      'premier',
      'premie',
      'primeiro-ministro',
      'primeira-ministra',
      'primer ministro',
      'primera ministra',
      'perdana menteri',
      'premier ministre',
      'premiere ministre',
    ],
  ],
  [
    'Vice President',
    [
      'vice president',
      'vice-president',
      'wakil presiden',
      'wapres',
      'vice-presidente',
      'vicepresidente',
      'vp',
    ],
  ],
  ['President', ['president', 'presiden', 'presidente', 'presidenta', 'president-elect']],
  ['Chief Minister', ['chief minister', 'cm']],
  [
    'Chancellor',
    ['chancellor', 'kanselir', 'chanceler', 'canciller', 'chancelier', 'kanzler', 'kanzlerin'],
  ],
  [
    'Mayor',
    [
      'mayor',
      'wali kota',
      'walikota',
      'prefeito',
      'prefeita',
      'alcalde',
      'alcaldesa',
      'maire',
      'burgermeister',
      'buergermeister',
    ],
  ],
  [
    'Governor',
    [
      'governor',
      'gubernur',
      'governador',
      'governadora',
      'gobernador',
      'gobernadora',
      'gouverneur',
      'gov',
    ],
  ],
  ['Senator', ['senator', 'senador', 'senadora', 'senateur', 'sen']],
  [
    'Minister',
    [
      'minister',
      'menteri',
      'menko',
      'ministro',
      'ministra',
      'ministre',
      'secretary',
      'cabinet secretary',
      'cs',
    ],
  ],
  [
    'Secretary',
    [
      'secretary',
      'sekretaris',
      'secretario',
      'secretaria',
      'secretaire',
      'minister',
      'menteri',
      'ministro',
    ],
  ],
  ['Premier', ['premier', 'prime minister', 'pm', 'perdana menteri', 'premie']],
  ['King', ['king', 'raja', 'rei', 'rey', 'roi', 'konig', 'monarch', 'sultan']],
  ['Queen', ['queen', 'ratu', 'rainha', 'reina', 'reine', 'konigin', 'monarch']],
  ['Princess', ['princess', 'putri', 'princesa', 'princesse', 'prinzessin']],
  ['Prince', ['prince', 'pangeran', 'principe', 'prinz']],
  ['Pope', ['pope', 'paus', 'papa', 'pape', 'pontiff', 'papst']],
  ['Speaker', ['speaker', 'ketua']],
  [
    'CEO',
    [
      'ceo',
      'chief executive',
      'direktur utama',
      'dirut',
      'presidente-executivo',
      'director ejecutivo',
      'boss',
    ],
  ],
  [
    'Chairman',
    ['chairman', 'chairwoman', 'chairperson', 'chair', 'ketua', 'presidente', 'president'],
  ],
];

/** Words after a title that are not a person's name ("President Of", "Minister For"). */
const NOT_A_NAME = new Set(
  'of for and the in on at to with from ministry department council house office party government assembly court palace administration cabinet election elections said says'.split(
    ' ',
  ),
);

const TITLE_RE = new RegExp(
  `\\b(${TITLES.map(([t]) => t.replace(/ /g, '\\s+')).join('|')})\\s+((?:\\p{Lu}[\\p{L}'’-]+\\s+){0,2}\\p{Lu}[\\p{L}'’-]+)`,
  'gu',
);

const hasWord = (text: string, phrase: string) =>
  new RegExp(
    `(^|[^\\p{L}\\p{N}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`,
    'u',
  ).test(text);

export interface TitleIssue {
  title: string;
  name: string;
  /** "Mayor Andy Burnham", as the summary wrote it. */
  phrase: string;
}

/** Recent coverage across all stories, for titles a story's own sources leave out. */
export interface TitleCorpusDoc {
  text: string;
  outlet: string;
  publishedAt: string;
}

/** Days of coverage that can back a title: titles change (Burnham: Mayor, then Prime Minister). */
export const TITLE_EVIDENCE_DAYS = 14;
/** Outlets that must put the title next to the name. */
export const TITLE_EVIDENCE_OUTLETS = 2;
const FORMER = /(^|\s)(former|ex|mantan|eks|antigo|antiga|ancien|ancienne|then|late)(\s|-|$)/;

/**
 * Titles the wider coverage pairs with a name: "President Xi Jinping" is fine in a story whose
 * own sources only say "Xi", when at least two outlets in the last two weeks write "President"
 * next to "Xi". "former mayor Andy Burnham" does not back "Mayor Andy Burnham".
 */
export class TitleEvidence {
  private docs: Array<{ tokens: string[]; outlet: string }> = [];
  private index = new Map<string, number[]>();
  private cache = new Map<string, boolean>();

  constructor(docs: readonly TitleCorpusDoc[], now: Date, days = TITLE_EVIDENCE_DAYS) {
    const from = now.getTime() - days * 86_400_000;
    for (const d of docs) {
      if (Date.parse(d.publishedAt) < from) continue;
      const tokens = fold(d.text)
        .split(/[^\p{L}\p{N}-]+/u)
        .filter(Boolean);
      const i = this.docs.push({ tokens, outlet: d.outlet }) - 1;
      for (const t of new Set(tokens)) this.index.set(t, [...(this.index.get(t) ?? []), i]);
    }
  }

  supports(title: string, surname: string): boolean {
    const key = `${title}|${surname}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const words = TITLES.find(([t]) => t === title)![1];
    const outlets = new Set<string>();
    for (const i of this.index.get(surname) ?? []) {
      const { tokens, outlet } = this.docs[i]!;
      if (outlets.has(outlet)) continue;
      tokens.forEach((t, at) => {
        if (t !== surname) return;
        const window = tokens.slice(Math.max(0, at - 5), at + 4).join(' ');
        if (!FORMER.test(window) && words.some((w) => hasWord(window, w))) outlets.add(outlet);
      });
    }
    const ok = outlets.size >= TITLE_EVIDENCE_OUTLETS;
    this.cache.set(key, ok);
    return ok;
  }
}

/** Titles before a name that no source mentioning that name states. */
export function unsupportedTitles(
  text: string,
  input: GroundingInput,
  evidence?: TitleEvidence,
): TitleIssue[] {
  const docs = input.articles.map((a) => fold(`${a.title} ${a.snippet}`));
  const issues: TitleIssue[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(TITLE_RE)) {
    // Only a bare title before a name. "Former Chancellor", "acting President" are past or
    // passing roles; a qualified one ("Senate President", "Education Secretary", "NasDem
    // Chairman", "Brazil's President") names an office the sources word in many ways, and
    // cutting the title from it would leave "Senate Rodrigo Alcolumbre".
    const before = text.slice(0, m.index).match(/(\S+)\s+$/)?.[1] ?? '';
    const sentenceStart = m.index === 0 || /[.!?]\s+$/.test(text.slice(0, m.index));
    if (
      /^(former|ex|late|then|acting|interim|outgoing|incoming)$/i.test(before) ||
      /^ex-/i.test(m[0]) ||
      (!sentenceStart && /^\p{Lu}/u.test(before)) ||
      /['’]s$/.test(before)
    )
      continue;
    const title = m[1]!.replace(/\s+/g, ' ');
    const words = m[2]!.split(/\s+/);
    // Stop at the first word that is not part of a name ("Prime Minister Burnham Said").
    const cut = words.findIndex((w) => NOT_A_NAME.has(fold(w)));
    let nameWords = cut < 0 ? words : words.slice(0, cut);
    // A possessive ends the name: "Minister Fadhlina Sidek's Instagram".
    const owner = nameWords.findIndex((w) => /['’]s$/.test(w));
    if (owner >= 0) nameWords = nameWords.slice(0, owner + 1).map((w) => w.replace(/['’]s$/, ''));
    if (nameWords.length === 0) continue;
    const name = nameWords.join(' ');
    const surname = fold(nameWords.at(-1)!).replace(/['’]s$/, '');
    if (surname.length < 3 || seen.has(`${title}|${surname}`)) continue;
    seen.add(`${title}|${surname}`);
    const mentioning = docs.filter((d) => hasWord(d, surname));
    // A name no source mentions is the grounding check's to flag.
    if (mentioning.length === 0) continue;
    const words_ = TITLES.find(([t]) => t === title)![1];
    if (mentioning.some((d) => words_.some((w) => hasWord(d, w)))) continue;
    if (evidence?.supports(title, surname)) continue;
    issues.push({ title, name, phrase: `${title} ${name}` });
  }
  return issues;
}

/** Feedback for the retry prompt. */
export function titleFeedback(i: TitleIssue): string {
  return `No source calls ${i.name} "${i.title}". Use only titles the coverage states, or the name alone.`;
}

/**
 * The text without the unsupported title, keeping the name: "British Prime Minister Andy
 * Burnham said" → "Andy Burnham said". A nationality word or country code right before the
 * title goes with it, and so do "the" and "former".
 */
export function removeTitle(text: string, issue: TitleIssue): string {
  const title = issue.title.replace(/ /g, '\\s+');
  const re = new RegExp(
    `(\\b[Tt]he\\s+)?((?:[Ff]ormer|[Ll]ate)\\s+)?((?:\\p{Lu}\\p{Ll}+(?:ish|ian|an|ese|ch|i)|\\p{Lu}{2,3})\\s+)?${title}\\s+(?=${issue.name.split(/\s+/)[0]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`,
    'gu',
  );
  return text.replace(re, '');
}

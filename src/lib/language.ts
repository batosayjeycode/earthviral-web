/**
 * Language checks for headlines and summaries. The site is written in English for a global
 * audience, while the feeds carry Indonesian, Portuguese, Spanish, French and German: the AI
 * summaries must come out in English, and these checks catch the ones that did not.
 */

const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`]/g, '');

// Function words that are common in headlines and specific to one side: English, or the
// non-English languages the feeds carry (Indonesian / Malay, Portuguese, Spanish, French,
// German). Words shared by both sides ("a", "as", "no", "die"…) are left out; "in" counts as
// English, since German and Dutch are not among the feeds' languages.
const ENGLISH_WORDS = new Set(
  `the of to in for on with after over is are was were at by from amid says said and its his her
  has have had will would into against how why what who be not than this that their they been`.split(
    /\s+/,
  ),
);
const FOREIGN_WORDS = new Set(
  `yang dan di ke dari untuk dengan ini itu tak tidak akan soal usai jadi kata pada oleh bagi
  karena hingga sebagai ada telah sudah belum masih bisa harus juga atau saat setelah para dalam
  lebih kini kepada tentang atas tanpa sangat jika terkait jelang kembali bersama menjadi ketika
  namun tetap
  o os um uma de do da dos das em na nos nas que com para por ao aos e é sao diz apos sobre mais
  el la los las del en y se es con una tras al le les des du et au aux une est sur pour dans
  avec apres contre selon der und mit fur nach ist ein eine auf von`.split(/\s+/),
);
const NON_LATIN = /[\u0370-\u1fff\u3000-\uffef]/;

function languageEvidence(title: string) {
  const words = fold(title).split(/[^a-z]+/);
  return {
    english: words.filter((w) => ENGLISH_WORDS.has(w)).length,
    foreign: words.filter((w) => FOREIGN_WORDS.has(w)).length,
  };
}

/**
 * True when a headline is recognisably English: it has English function words, at least as
 * many as non-English ones (so names such as "Rio De Janeiro" don't outweigh the English).
 */
export function looksEnglish(title: string): boolean {
  if (NON_LATIN.test(title)) return false;
  const { english, foreign } = languageEvidence(title);
  return english > 0 && english >= foreign;
}

/**
 * True when a headline is recognisably not English: a non-Latin script, or more non-English
 * than English function words. Headlines with neither kind of word ("Matildas keeper reveals
 * health scare", "Bek Bali United Hadapi Trio Maut Persib") are neither English nor foreign.
 */
export function looksForeign(title: string): boolean {
  if (NON_LATIN.test(title)) return true;
  const { english, foreign } = languageEvidence(title);
  return foreign > english;
}

// Letters of scripts other than Latin. Latin includes its accented forms (Vietnamese "Hà Nội"),
// so a romanised place name in an English sentence does not count against it.
const NON_LATIN_LETTERS = /(?=\p{L})\P{Script=Latin}/gu;

/**
 * True when prose (a summary's bullets and context paragraph) is English. Unlike a headline,
 * prose always has function words: English prose has several, and at least twice as many as
 * non-English ones, which leaves room for names such as "Câmara dos Deputados".
 */
const mostlyNonLatin = (text: string) =>
  (text.match(NON_LATIN_LETTERS)?.length ?? 0) > (text.match(/\p{L}/gu)?.length ?? 0) * 0.1;

export function looksEnglishProse(text: string): boolean {
  if (mostlyNonLatin(text)) return false;
  const { english, foreign } = languageEvidence(text);
  return english >= 3 && english >= 2 * foreign;
}

/**
 * True when a story's AI text is in English: the bullets and context paragraph read as English
 * prose, and the headline is not recognisably foreign. Non-English words of the headline that
 * the prose also uses belong to names ("Os Crentes", "De La Espriella", "Las Vegas") and are not
 * counted. Stories that fail it are noindex until a batch rewrites them (`isIndexableStory`).
 */
export function isEnglishStory(story: {
  headline: string;
  aiSummaryBullets: string[];
  aiContextParagraph: string;
}): boolean {
  const prose = [...story.aiSummaryBullets, story.aiContextParagraph].join(' ');
  if (!looksEnglishProse(prose)) return false;
  if (mostlyNonLatin(story.headline)) return false;
  const proseWords = new Set(fold(prose).split(/[^a-z]+/));
  const words = fold(story.headline).split(/[^a-z]+/);
  const english = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  const foreign = words.filter((w) => FOREIGN_WORDS.has(w) && !proseWords.has(w)).length;
  return foreign <= english;
}

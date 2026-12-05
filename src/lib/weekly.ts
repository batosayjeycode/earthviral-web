/**
 * Weekly analysis articles: human-written pieces in src/content/weekly/*.md (see the README
 * there). `npm run weekly:draft` writes a data scaffold with `[WRITE: …]` prompts; an article is
 * published only once it passes `articleProblems`. A failing article is skipped with a build
 * warning instead of failing the build, so a half-finished article can never block the 3-hour
 * batch deploys.
 */

/** Marks a prompt in a draft that the author still has to replace with their own writing. */
export const WRITE_MARKER = '[WRITE';
/** A published article must say more than the data scaffold does on its own. */
export const MIN_ARTICLE_WORDS = 400;
/** Search results show roughly this much of a meta description. */
export const DESCRIPTION_LENGTH = { min: 50, max: 160 } as const;

export interface WeeklyArticleInput {
  title: string;
  description: string;
  draft: boolean;
  body: string;
}

/** Body without fenced code, link targets and Markdown syntax: roughly what a reader reads. */
const readableText = (body: string) =>
  body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/[#*_>`[\]|-]/g, ' ');

export const wordCount = (body: string) =>
  readableText(body)
    .split(/\s+/)
    .filter((w) => /\p{L}/u.test(w)).length;

/** Heading levels in the body, outside fenced code. */
export const headingLevels = (body: string) =>
  body
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .map((line) => line.match(/^(#{1,6})\s/)?.[1]?.length)
    .filter((n): n is number => n !== undefined);

/** Why an article can't be published yet; empty when it can. */
export function articleProblems(a: WeeklyArticleInput): string[] {
  const problems: string[] = [];
  if (a.draft) problems.push('draft: true');
  for (const [field, text] of [
    ['title', a.title],
    ['description', a.description],
    ['body', a.body],
  ] as const)
    if (text.includes(WRITE_MARKER))
      problems.push(`${field} still has a ${WRITE_MARKER}: …] prompt`);
  const d = a.description.trim().length;
  if (d < DESCRIPTION_LENGTH.min || d > DESCRIPTION_LENGTH.max)
    problems.push(
      `description is ${d} characters (needs ${DESCRIPTION_LENGTH.min}–${DESCRIPTION_LENGTH.max})`,
    );
  const words = wordCount(a.body);
  if (words < MIN_ARTICLE_WORDS)
    problems.push(`body has ${words} words (needs at least ${MIN_ARTICLE_WORDS})`);
  // The page title is the only h1; body sections start at ## and never skip a level.
  const levels = headingLevels(a.body);
  if (levels.some((l) => l === 1)) problems.push('body uses a # heading (start sections at ##)');
  let previous = 1;
  for (const l of levels) {
    if (l > previous + 1) {
      problems.push(`heading jumps from ${'#'.repeat(previous)} to ${'#'.repeat(l)}`);
      break;
    }
    previous = l;
  }
  return problems;
}

/**
 * Removes links to story pages that no longer exist (stories are deleted after 30 days, but
 * articles stay up), keeping the link text. Other links are left alone.
 */
export function unlinkMissingStories(html: string, livePaths: Set<string>): string {
  return html.replace(
    /<a\b[^>]*\bhref="(\/news\/[^"#?]*)[^"]*"[^>]*>([\s\S]*?)<\/a>/g,
    (link, path: string, text: string) => (livePaths.has(path) ? link : text),
  );
}

/** "7 December 2026" (UTC: article dates are calendar days, not moments). */
export const formatArticleDate = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);

/**
 * Newsletter draft from a weekly article, to paste into the newsletter editor (e.g. Beehiiv).
 *
 *   npm run newsletter:draft              # the latest published article
 *   npm run newsletter:draft -- 2026-w50  # a given week
 *
 * Writes newsletter-drafts/{slug}.html (open it in a browser, select all, copy and paste into
 * the editor: the formatting comes along) and {slug}.txt (plain text). Replace the [WRITE: …]
 * line with your own words before sending. Facts come from the published article; links carry
 * utm_source=newsletter so the site's analytics can count newsletter visits.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COUNTRIES } from './lib/countries.ts';
import { loadExistingClusters } from './lib/builders/writeStaticJson.ts';
import { WRITE_PROMPT, composeNewsletter, parseWeekly } from './lib/newsletter.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEEKLY = join(ROOT, 'src/content/weekly');
const OUT = join(ROOT, 'newsletter-drafts');
// src/lib/site.ts reads Vite's import.meta.env, which plain node doesn't have.
const SITE_URL = 'https://earthviral.com';

const published = readdirSync(WEEKLY)
  .filter((f) => /^\d{4}-w\d{2}\.md$/.test(f))
  .filter((f) => /^draft:\s*false/m.test(readFileSync(join(WEEKLY, f), 'utf8')))
  .sort();
const slug = process.argv[2] ?? published.at(-1)?.replace(/\.md$/, '');
if (!slug || !existsSync(join(WEEKLY, `${slug}.md`))) {
  console.error(
    `No published weekly article${slug ? ` "${slug}"` : ''} found in src/content/weekly.`,
  );
  process.exit(1);
}

const issue = parseWeekly(slug, readFileSync(join(WEEKLY, `${slug}.md`), 'utf8'));
const stories = new Map((await loadExistingClusters()).map((c) => [c.canonicalPath, c]));
const codes = new Map(COUNTRIES.map((c) => [c.name, c.code]));
const draft = composeNewsletter(issue, {
  siteUrl: SITE_URL,
  scoreOf: (path) => stories.get(path)?.viralScore,
  countryCode: (name) => codes.get(name),
});

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, `${slug}.html`), draft.html);
writeFileSync(join(OUT, `${slug}.txt`), draft.text);
console.log(`Newsletter draft for ${slug} (${issue.stories.length} stories in the article):`);
console.log(`  subject: ${draft.subject}`);
console.log(`  preview: ${draft.preview}`);
console.log(`  → newsletter-drafts/${slug}.html (open in a browser, copy, paste into the editor)`);
console.log(`  → newsletter-drafts/${slug}.txt`);
console.log(`Before sending, replace "${WRITE_PROMPT}" with your own words.`);

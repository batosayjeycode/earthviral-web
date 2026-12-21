/**
 * Draft the monthly Global Attention Report (PLAN.md T3.3):
 *
 *   npm run report:draft                 # last month
 *   npm run report:draft -- 2026-12      # a given month
 *   npm run report:draft -- 2026-12 --force   # overwrite an existing draft
 *
 * Writes src/content/reports/YYYY-MM.md with `draft: true`, the month's key figures and
 * `[WRITE: …]` prompts. The charts, tables and CSV are built from the stats archive at build
 * time; the file holds only the narrative. See src/content/reports/README.md for publishing.
 */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadMonthlyStats } from './lib/builders/monthlyStats.ts';
import { ROOT } from './lib/builders/writeStaticJson.ts';
import { monthlyReport, type MonthlyReport } from '../src/lib/monthlyReport.ts';

export function previousMonth(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

const list = (names: string[]) =>
  names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

export function draftReport(r: MonthlyReport, today: string): string {
  const top = r.topEvents[0];
  const busiest = r.countries.slice(0, 5).map((c) => `${c.name} (${c.stories})`);
  const lines = [
    '---',
    `title: '[WRITE: title, e.g. "${r.label}: The Stories That Crossed the Most Borders"]'`,
    `description: '[WRITE: 50–160 characters on what the data for the month shows]'`,
    `published: ${today}`,
    'aiAssisted: false',
    'draft: true',
    '---',
    '',
    `<!-- Key figures for ${r.label} (from the stats archive; the page shows them as charts):`,
    `- ${r.stories} stories over ${r.days} days in ${r.countries.length} countries; ${r.eventCount} cross-country events.`,
    `- Busiest news countries: ${list(busiest)}.`,
    top
      ? `- Widest event: "${top.headline}" (${top.day}), ${top.countries.length} countries: ${list(top.countryNames)}.`
      : '- No cross-country events.',
    r.fastest
      ? `- Fastest-spreading: "${r.fastest.headline}", ${r.fastest.countries.length} countries in ${Math.round(r.fastest.hoursToSpread * 10) / 10} h.`
      : '- No event reached 5 countries.',
    r.blindspot
      ? `- Blindspot: "${r.blindspot.event.headline}", ${r.blindspot.event.countries.length} countries, not ${list(r.blindspot.missing)}.`
      : '- No blindspot.',
    `- Top categories: ${r.categories
      .slice(0, 3)
      .map((c) => `${c.name} ${c.share}%`)
      .join(', ')}.`,
    '-->',
    '',
    `[WRITE: 2–3 paragraphs (at least 150 words) on what stood out in ${r.label}: the events that crossed the most borders, what the busiest countries missed, and anything surprising in the category mix. Describe the data; don't repeat every number, the charts below show them.]`,
    '',
  ];
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const month = args.find((a) => /^\d{4}-\d{2}$/.test(a)) ?? previousMonth(new Date());
  const file = join(ROOT, 'src', 'content', 'reports', `${month}.md`);
  if (existsSync(file) && !args.includes('--force')) {
    console.error(`${file} exists; pass --force to overwrite it.`);
    process.exit(1);
  }
  const stats = (await loadMonthlyStats(ROOT)).find((m) => m.month === month);
  if (!stats) {
    console.error(`No stats archive for ${month} (src/data/generated/stats/${month}.json).`);
    process.exit(1);
  }
  const today = new Date().toISOString().slice(0, 10);
  await writeFile(file, draftReport(monthlyReport(stats), today));
  console.log(`Wrote ${file}. Replace the [WRITE: …] prompts, set draft: false, open a PR.`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

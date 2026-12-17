/**
 * Writes a draft weekly analysis to src/content/weekly/{yyyy}-w{NN}.md from the last 7 days of
 * stories: the most viral ones, how they spread and where they came from.
 *
 *   npm run weekly:draft            # data scaffold with [WRITE: …] prompts for the author
 *   npm run weekly:draft -- --ai    # OpenAI fills the prompts in; the author reviews and edits
 *
 * Either way the file is `draft: true`: it is published only after the author has checked it,
 * sets `draft: false` and it passes lib/weekly.ts. An --ai draft sets `aiAssisted: true`, which
 * shows readers an "AI-assisted, edited by …" note. If the AI call fails, the plain scaffold is
 * written instead. Never overwrites an existing file. Never runs in the batch.
 */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'astro/zod';
import { format, resolveConfig } from 'prettier';
import { loadBatchMeta, loadExistingClusters } from './lib/builders/writeStaticJson.ts';
import {
  classifyAiError,
  DEFAULT_OPENAI_MODEL,
  requestModelJson,
  type JsonPrompt,
} from './lib/intelligence/generateAiSummaries.ts';
import {
  MIN_INDEXABLE_STORY_OUTLETS,
  isIndexableStory,
  spreadSentence,
  storySpread,
} from '../src/lib/spread.ts';
import type { ViralClusterStaticRecord } from '../src/lib/types.ts';

const DIR = fileURLToPath(new URL('../src/content/weekly/', import.meta.url));
const TOP_STORIES = 8;
const MAX_PER_COUNTRY = 2;
const DAY = 86_400_000;

/** ISO-8601 week, e.g. { year: 2026, week: 49 }. */
export function isoWeek(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); // Thursday of this week
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return { year: t.getUTCFullYear(), week: Math.ceil(((t.getTime() - yearStart) / DAY + 1) / 7) };
}

/** The most viral stories, at most MAX_PER_COUNTRY per country so one country can't fill it. */
export function pickStories(stories: ViralClusterStaticRecord[]): ViralClusterStaticRecord[] {
  const perCountry = new Map<string, number>();
  const picked: ViralClusterStaticRecord[] = [];
  for (const c of [...stories].sort((a, b) => b.viralScore - a.viralScore)) {
    const n = perCountry.get(c.countryCode) ?? 0;
    if (n >= MAX_PER_COUNTRY) continue;
    perCountry.set(c.countryCode, n + 1);
    picked.push(c);
    if (picked.length === TOP_STORIES) break;
  }
  return picked;
}

/** The parts of the article the author writes (or OpenAI drafts with --ai). */
export interface DraftText {
  title: string;
  description: string;
  intro: string[];
  /** One per picked story, in order. */
  takes: string[];
  regions: string;
  watch: string[];
}

const PROMPTS: DraftText = {
  title:
    '[WRITE: a headline for this week, e.g. "Floods, an election upset and a viral apology: the week in viral news"]',
  description: '[WRITE: one or two sentences, 50–160 characters, saying what this article covers]',
  intro: [
    "[WRITE: An introduction of two or three paragraphs: what defined this week, and what you noticed that the numbers below don't show on their own.]",
  ],
  takes: [],
  regions:
    '[WRITE: What patterns do you see across regions? Which stories crossed borders, and which stayed local?]',
  watch: ['[WRITE: Two or three developments worth following, and why.]'],
};
const TAKE_PROMPT =
  '[WRITE: In your own words: why did this story catch on, what is still unclear, and what should readers watch for next?]';

const md = (s: string) => s.replace(/([[\]*_`])/g, '\\$1');
/** A YAML string: JSON strings are valid YAML double-quoted scalars. */
const yaml = (s: string) => JSON.stringify(s);

function storySection(c: ViralClusterStaticRecord, i: number, take: string): string {
  const s = storySpread(c);
  const sources = s.outlets
    .slice(0, 4)
    .map((o) => {
      const article = c.sources.find((x) => x.publisherName === o.publisherName)!;
      return `[${md(o.publisherName)}](${article.articleUrl})`;
    })
    .join(', ');
  return [
    `### ${i + 1}. [${md(c.headline)}](${c.canonicalPath}) (${c.countryName})`,
    '',
    // No viral score: it changes every batch, so it would be stale by the time the article is read.
    `${spreadSentence(c)} Reporting: ${sources}.`,
    '',
    take,
  ].join('\n');
}

interface RegionStat {
  region: string;
  stories: number;
  top: ViralClusterStaticRecord;
}

function regionStats(stories: ViralClusterStaticRecord[]): RegionStat[] {
  const byRegion = new Map<string, ViralClusterStaticRecord[]>();
  for (const c of stories) byRegion.set(c.region, [...(byRegion.get(c.region) ?? []), c]);
  return [...byRegion.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([region, list]) => ({
      region,
      stories: list.length,
      top: [...list].sort((a, b) => b.viralScore - a.viralScore)[0]!,
    }));
}

export function draftMarkdown(
  stories: ViralClusterStaticRecord[],
  end: Date,
  text?: DraftText,
): string {
  const start = new Date(end.getTime() - 7 * DAY);
  const picked = pickStories(stories);
  const t = text ?? PROMPTS;
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const regions = regionStats(stories).map(
    (r) =>
      `- ${r.region}: ${r.stories} new stories; the most viral was "${md(r.top.headline)}" (${r.top.countryName}).`,
  );
  const watch = text ? t.watch.map((w) => `- ${w}`) : t.watch;
  return `---
title: ${yaml(t.title)}
description: ${yaml(t.description)}
published: ${day(end)}
draft: true
${text ? 'aiAssisted: true\n' : ''}# Data: ${day(start)} to ${day(end)}, ${stories.length} new stories with ${MIN_INDEXABLE_STORY_OUTLETS}+ outlets on EarthViral.
${text ? '# AI draft: check every claim against the linked reporting, rewrite what sounds generic and add\n# your own observations before setting draft: false.\n' : ''}---

${t.intro.join('\n\n')}

## The week's most viral stories

${picked.map((c, i) => storySection(c, i, t.takes[i] ?? TAKE_PROMPT)).join('\n\n')}

## Across regions

${regions.join('\n')}

${t.regions}

## What to watch next week

${watch.join('\n')}
`;
}

// ── --ai: OpenAI drafts the text ────────────────────────────────────────────

const SYSTEM_PROMPT = `You draft a weekly news analysis for EarthViral, a site that tracks which news stories draw the most attention in each country. The site's operator will review and edit your draft before publishing.

Rules:
- Use only the facts in the material provided. Do not add names, numbers, dates or events that are not in it. If something is unclear in the material, say it is unclear.
- Neutral, analytical, plain English. Explain why stories drew attention and how they connect; do not just repeat the summaries.
- Attribute contested claims ("according to …"). No speculation presented as fact. Do not name private individuals.
- Do not quote viral scores; outlet counts and timing are fine.
- Do not write in the first person and do not invent personal experiences or opinions for the operator.
- No Markdown in any field: plain sentences only.`;

const LENGTHS = {
  title: { min: 20, max: 100 },
  description: { min: 50, max: 160 },
  paragraph: { min: 150, max: 1200 },
  take: { min: 150, max: 900 },
  watch: { min: 40, max: 400 },
} as const;

const between = (r: { min: number; max: number }) =>
  z
    .string()
    .transform((s) => s.replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(r.min).max(r.max));

const outputSchema = (stories: number) =>
  z.object({
    title: between(LENGTHS.title),
    description: between(LENGTHS.description),
    intro: z.array(between(LENGTHS.paragraph)).min(2).max(3),
    takes: z.array(between(LENGTHS.take)).length(stories),
    regions: between(LENGTHS.paragraph),
    watch: z.array(between(LENGTHS.watch)).min(2).max(3),
  });

export function weeklyPrompt(
  picked: ViralClusterStaticRecord[],
  regions: RegionStat[],
  window: { start: string; end: string; stories: number },
): JsonPrompt {
  const storyBlocks = picked.map((c, i) =>
    [
      `Story ${i + 1}: ${c.headline} (${c.countryName}, ${c.categoryName})`,
      `Spread: ${spreadSentence(c)}`,
      `Summary: ${c.aiContextParagraph}`,
      ...c.aiSummaryBullets.map((b) => `- ${b}`),
      `Source headlines: ${c.sources
        .slice(0, 6)
        .map((s) => `"${s.articleTitle}" (${s.publisherName})`)
        .join('; ')}`,
    ].join('\n'),
  );
  const user = `Week: ${window.start} to ${window.end}. EarthViral published ${window.stories} new stories reported by ${MIN_INDEXABLE_STORY_OUTLETS} or more outlets.

The week's most viral stories, in order:

${storyBlocks.join('\n\n')}

New stories by region (with the most viral one):
${regions.map((r) => `- ${r.region}: ${r.stories} (${r.top.headline}, ${r.top.countryName})`).join('\n')}

Write:
- title: a specific headline for the week naming two or three of the stories (${LENGTHS.title.min}–${LENGTHS.title.max} characters).
- description: one or two sentences for search results (${LENGTHS.description.min}–${LENGTHS.description.max} characters).
- intro: 2–3 paragraphs on what defined the week and what connects the stories.
- takes: exactly ${picked.length} paragraphs, one per story in order (60–120 words each): why it drew attention, what is still unclear, what to watch.
- regions: one paragraph on patterns across regions: which stories crossed borders, which stayed local.
- watch: 2–3 short items worth following next week, each with a reason.`;
  const str = { type: 'string' };
  const arr = { type: 'array', items: str };
  const gStr = { type: 'STRING' };
  const gArr = { type: 'ARRAY', items: gStr };
  const keys = ['title', 'description', 'intro', 'takes', 'regions', 'watch'];
  return {
    name: 'weekly_analysis',
    system: SYSTEM_PROMPT,
    user,
    openAiSchema: {
      type: 'object',
      additionalProperties: false,
      required: keys,
      properties: {
        title: str,
        description: str,
        intro: arr,
        takes: arr,
        regions: str,
        watch: arr,
      },
    },
    geminiSchema: {
      type: 'OBJECT',
      required: keys,
      properties: {
        title: gStr,
        description: gStr,
        intro: gArr,
        takes: gArr,
        regions: gStr,
        watch: gArr,
      },
    },
  };
}

/** The validated draft text, or why it was rejected. */
export function parseDraftText(raw: unknown, stories: number): DraftText | { error: string } {
  const parsed = outputSchema(stories).safeParse(raw);
  if (parsed.success) return parsed.data;
  return {
    error: parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; '),
  };
}

async function aiText(
  stories: ViralClusterStaticRecord[],
  start: Date,
  end: Date,
): Promise<DraftText | null> {
  if (!process.env.OPENAI_API_KEY) {
    console.error('--ai needs OPENAI_API_KEY (in .env); writing the plain draft instead.');
    return null;
  }
  const picked = pickStories(stories);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const prompt = weeklyPrompt(picked, regionStats(stories), {
    start: day(start),
    end: day(end),
    stories: stories.length,
  });
  console.log(`Asking OpenAI (${process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL}) for a draft…`);
  try {
    const result = parseDraftText(await requestModelJson('openai', prompt), picked.length);
    if ('error' in result) {
      console.error(
        `OpenAI's draft didn't fit the format (${result.error}); writing the plain draft.`,
      );
      return null;
    }
    return result;
  } catch (err) {
    const f = classifyAiError(err);
    console.error(`OpenAI call failed (${f.category}: ${f.detail}); writing the plain draft.`);
    return null;
  }
}

async function main() {
  const useAi = process.argv.slice(2).includes('--ai');
  const meta = await loadBatchMeta();
  const end = new Date(meta?.generatedAt ?? Date.now());
  const start = new Date(end.getTime() - 7 * DAY);
  const stories = (await loadExistingClusters()).filter(
    (c) => isIndexableStory(c) && Date.parse(c.firstDetectedAt) >= start.getTime(),
  );
  const { year, week } = isoWeek(end);
  const file = join(DIR, `${year}-w${String(week).padStart(2, '0')}.md`);
  if (existsSync(file)) {
    console.error(`${file} already exists; edit it, or delete it to start over.`);
    process.exit(1);
  }
  const text = useAi ? await aiText(stories, start, end) : null;
  // Formatted like the rest of the repo, so CI's format check passes on a committed draft.
  const markdown = draftMarkdown(stories, end, text ?? undefined);
  await writeFile(file, await format(markdown, { ...(await resolveConfig(file)), filepath: file }));
  console.log(
    `Wrote ${file} (${stories.length} stories this week, top ${TOP_STORIES} listed${
      text ? ', text drafted by OpenAI: review it before publishing' : ''
    }).`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

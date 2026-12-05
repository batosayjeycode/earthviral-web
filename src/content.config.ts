import { defineCollection } from 'astro:content';
import { file, glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { categoryMasterSchema, clusterSchema, countryMasterSchema } from './lib/schemas.ts';

const GENERATED = './src/data/generated';

/** Plan §8.2 — one JSON file per viral cluster, written by the 3-hour batch. */
const clusters = defineCollection({
  loader: glob({ pattern: '**/*.json', base: `${GENERATED}/clusters` }),
  schema: clusterSchema,
});

const countries = defineCollection({
  loader: file(`${GENERATED}/countries-master.json`),
  schema: countryMasterSchema,
});

const categories = defineCollection({
  loader: file(`${GENERATED}/categories-master.json`),
  schema: categoryMasterSchema,
});

/**
 * Weekly analysis articles, written by hand (src/content/weekly/README.md). Files are named by
 * ISO week, e.g. 2026-w49.md → /weekly/2026-w49/. Publishing rules live in lib/weekly.ts.
 */
const weekly = defineCollection({
  loader: glob({ pattern: '[0-9]*.md', base: './src/content/weekly' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    /** Publication day (YYYY-MM-DD). */
    published: z.coerce.date(),
    /** Day of the last substantial edit, if any. */
    updated: z.coerce.date().optional(),
    author: z.string().default('Andy'),
    /** Drafted by `npm run weekly:draft -- --ai`: the page says so. */
    aiAssisted: z.boolean().default(false),
    /** Set to false when the article is finished. */
    draft: z.boolean().default(true),
  }),
});

export const collections = { clusters, countries, categories, weekly };

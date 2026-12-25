/**
 * Zod schemas for generated data — the single source of truth used by both
 * `src/content.config.ts` (build-time validation) and the batch pipeline
 * (`scripts/`, validates before writing). Plain-node safe: no `astro:*` imports.
 */
import { z } from 'astro/zod';
import { CATEGORY_SLUGS, INTENSITY_TIERS, REGION_NAMES } from './taxonomy.ts';

const isoDate = z.iso.datetime();
export const tierSchema = z.enum(INTENSITY_TIERS);
export const regionSchema = z.enum(REGION_NAMES);
export const categorySlugSchema = z.enum(CATEGORY_SLUGS);

/** Plan §8.2 — one JSON file per viral cluster. */
export const clusterSchema = z.object({
  id: z.string(),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  canonicalPath: z.string().startsWith('/news/').endsWith('/'),
  countryCode: z.string().length(2),
  countryName: z.string(),
  countrySlug: z.string(),
  region: regionSchema,
  categorySlug: categorySlugSchema,
  categoryName: z.string(),
  headline: z.string().min(1),
  seoTitle: z.string().max(70),
  metaDescription: z.string().max(170),
  aiSummaryBullets: z.array(z.string().min(1)).min(1),
  aiContextParagraph: z.string(),
  whyItIsViral: z.string(),
  viralScore: z.number().int().min(0).max(100),
  intensityTier: tierSchema,
  signalBreakdown: z.object({
    verifiedPublisherCount: z.number().int().min(0),
    coverageVelocityScore: z.number().min(0).max(100),
    publicSearchSignalScore: z.number().min(0).max(100),
    confidenceLabel: z.enum(['Verified Multi-Source', 'Emerging Coverage']),
  }),
  firstDetectedAt: isoDate,
  lastUpdatedBatchAt: isoDate,
  rising: z.object({ newOutlets: z.number().int().min(1), since: isoDate }).optional(),
  /** When the batch last rewrote the text to match its sources (textOffSources). */
  realignedAt: isoDate.optional(),
  /** Set when the story is about another tracked country or "world" (T2.4, aboutCountry.ts). */
  aboutCountry: z
    .string()
    .regex(/^([A-Z]{2}|world)$/)
    .optional(),
  /** When the batch backfill asked the AI about the story's country (T2.4, aboutBackfill.ts). */
  aboutCheckedAt: isoDate.optional(),
  aboutCheckedRules: z.number().int().positive().optional(),
  sourcesChecked: z.enum(['group', 'story']).optional(),
  usUkCoverage: z
    .object({
      title: z.string().min(1),
      url: z.url(),
      publisherDomain: z.string().min(1),
      publishedAt: isoDate,
    })
    .optional(),
  sources: z
    .array(
      z.object({
        publisherName: z.string(),
        publisherDomain: z.string(),
        articleTitle: z.string(),
        articleUrl: z.url(),
        publishedAt: isoDate,
        /** Feed description given to the AI summariser; kept so summaries can be audited. */
        snippet: z.string().optional(),
      }),
    )
    .min(1),
  entityTags: z.array(z.object({ name: z.string(), slug: z.string() })),
  relatedInCountrySlugs: z.array(z.string()),
  relatedInCategorySlugs: z.array(z.string()),
});

export const countryMasterSchema = z.object({
  code: z.string().length(2),
  isoNumeric: z.string(),
  name: z.string(),
  slug: z.string(),
  region: regionSchema,
  centroid: z.tuple([z.number(), z.number()]),
  viralScore: z.number().int().min(0).max(100),
  intensityTier: tierSchema,
  topicCount: z.number().int().min(0),
  topClusterIds: z.array(z.string()),
});

export const categoryMasterSchema = z.object({
  name: z.string(),
  shortName: z.string(),
  topicCount: z.number().int().min(0),
  topClusterIds: z.array(z.string()),
});

/**
 * Every field of a stored story must be in clusterSchema: the batch loads stories through it,
 * which drops keys it does not list, so a field missing here is written and then lost on the
 * next load (realignedAt, then aboutCheckedAt). This fails typecheck instead of a later batch.
 */
type SchemaKeys = keyof z.infer<typeof clusterSchema>;
type MissingFromSchema = Exclude<keyof import('./types.ts').ViralClusterStaticRecord, SchemaKeys>;
export const clusterSchemaCoversRecord: [MissingFromSchema] extends [never]
  ? true
  : MissingFromSchema = true;

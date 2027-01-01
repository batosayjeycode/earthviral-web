/**
 * Judge the proposed cross-country matches of the stored stories now, instead of waiting for
 * the next batch (which does the same: see intelligence/crossCountryReview.ts):
 *
 *   node --env-file=.env scripts/review-cross-country.ts            # Gemini check model, then OpenAI
 *   node --env-file=.env scripts/review-cross-country.ts --dry-run  # print verdicts, write nothing
 */
import { proposedCrossCountryPairs, crossCountryPairKey } from '../src/lib/crossCountry.ts';
import {
  loadCrossCountryReviews,
  loadExistingClusters,
  writeCrossCountryReviews,
} from './lib/builders/writeStaticJson.ts';
import {
  pruneCrossCountryReviews,
  reviewCrossCountry,
} from './lib/intelligence/crossCountryReview.ts';
import {
  aiCredentials,
  geminiCheckModel,
  requestModelJson,
  type JsonPrompt,
} from './lib/intelligence/generateAiSummaries.ts';

const dryRun = process.argv.includes('--dry-run');
const stories = await loadExistingClusters();
const pairs = proposedCrossCountryPairs(stories);
const before = pruneCrossCountryReviews(
  await loadCrossCountryReviews(),
  new Set(stories.map((s) => s.canonicalPath)),
);
const judges: Array<(p: JsonPrompt) => Promise<unknown>> = [];
if (process.env.GEMINI_API_KEY)
  judges.push((p) =>
    requestModelJson('gemini', p, { ...aiCredentials('gemini'), model: geminiCheckModel() }),
  );
if (process.env.OPENAI_API_KEY) judges.push((p) => requestModelJson('openai', p));
if (!judges.length) throw new Error('Set GEMINI_API_KEY or OPENAI_API_KEY');

const { reviews, stats } = await reviewCrossCountry(pairs, before, new Date(), { judges });
for (const [a, b] of pairs) {
  const v = reviews[crossCountryPairKey(a, b)]?.verdict ?? 'unjudged';
  console.log(`${v.padEnd(9)} ${a.headline}  <>  ${b.headline}`);
}
console.log(JSON.stringify(stats));
if (!dryRun) await writeCrossCountryReviews(reviews);

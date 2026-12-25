/**
 * Stored stories are filed once, by the country rule of the batch that created them
 * (detectCountry), and never checked again. When the rule improves, a story every one of whose
 * sources now belongs to another country stays where it was: a Folha story on the Brazilian
 * minister Wellington Dias under New Zealand, 13 Indonesian reports on the lawyer Hotman Paris
 * under France (December 2026). Each batch moves such a story to that country: same slug and
 * text, a new URL, and a 301 from the old one.
 *
 * Only sources from feeds with a known home country count (a GDELT article's country is not
 * known), and every one of them must agree. More than MAX_REFILES_PER_BATCH candidates means
 * the rule itself changed a lot: nothing moves and the batch says so, for a human to review.
 */
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';
import { COUNTRY_BY_CODE } from '../countries.ts';
import { detectCountry } from './detectCountry.ts';

export const MAX_REFILES_PER_BATCH = 10;

/** The country every known source of the story now files under, when it isn't the story's. */
export function misfiledCountry(
  record: ViralClusterStaticRecord,
  homeOf: (domain: string) => string | null | undefined,
): string | undefined {
  const filed = record.sources.flatMap((s) => {
    const home = homeOf(s.publisherDomain);
    return home === undefined ? [] : [detectCountry(s.articleTitle, s.snippet ?? '', home)];
  });
  if (filed.length === 0) return undefined;
  const [first] = filed;
  if (!first || first === record.countryCode || !COUNTRY_BY_CODE.has(first)) return undefined;
  return filed.every((c) => c === first) ? first : undefined;
}

/** The story filed under `code`: same slug and text, new URL. Its country label is re-decided. */
export function refileStory(
  record: ViralClusterStaticRecord,
  code: string,
): ViralClusterStaticRecord {
  const country = COUNTRY_BY_CODE.get(code)!;
  const cc = code.toLowerCase();
  const {
    aboutCountry: _about,
    aboutCheckedAt: _checked,
    aboutCheckedRules: _rules,
    ...rest
  } = record;
  return {
    ...rest,
    id: `${cc}-${record.id.split('-').slice(1).join('-')}`,
    canonicalPath: `/news/${cc}/${record.slug}/`,
    countryCode: country.code,
    countryName: country.name,
    countrySlug: country.slug,
    region: country.region,
  };
}

export interface Refile {
  from: ViralClusterStaticRecord;
  to: ViralClusterStaticRecord;
}

/**
 * Moves misfiled stories (see above). `held` is set when there were more candidates than the
 * cap: then nothing moves.
 */
export function refileMisfiled(
  records: readonly ViralClusterStaticRecord[],
  homeOf: (domain: string) => string | null | undefined,
  cap = MAX_REFILES_PER_BATCH,
): { records: ViralClusterStaticRecord[]; moved: Refile[]; held: number } {
  const moves = new Map<ViralClusterStaticRecord, string>();
  for (const r of records) {
    const code = misfiledCountry(r, homeOf);
    if (code) moves.set(r, code);
  }
  if (moves.size > cap) return { records: [...records], moved: [], held: moves.size };
  const moved: Refile[] = [];
  const out = records.map((r) => {
    const code = moves.get(r);
    if (!code) return r;
    const to = refileStory(r, code);
    moved.push({ from: r, to });
    return to;
  });
  return { records: out, moved, held: 0 };
}

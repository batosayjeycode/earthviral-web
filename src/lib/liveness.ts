/**
 * Live vs earlier stories (VAS.activeWindowHours). A story's score is recalculated only while
 * it gets new coverage, so a story that went quiet keeps its last score: ranking a hub by score
 * alone put stories 1–2 weeks old under "today" headings. Order inside each group is kept.
 */
import type { ViralClusterStaticRecord } from './types.ts';
import { VAS } from './scoring.ts';

const HOUR = 3_600_000;

export function isLive(
  c: Pick<ViralClusterStaticRecord, 'lastUpdatedBatchAt'>,
  referenceIso: string,
  windowHours = VAS.activeWindowHours,
): boolean {
  return Date.parse(referenceIso) - Date.parse(c.lastUpdatedBatchAt) <= windowHours * HOUR;
}

export function splitLive<T extends Pick<ViralClusterStaticRecord, 'lastUpdatedBatchAt'>>(
  stories: readonly T[],
  referenceIso: string,
): { live: T[]; earlier: T[] } {
  const live: T[] = [];
  const earlier: T[] = [];
  for (const s of stories) (isLive(s, referenceIso) ? live : earlier).push(s);
  return { live, earlier };
}

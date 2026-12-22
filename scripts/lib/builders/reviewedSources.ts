/**
 * Hand-reviewed unrelated sources (scripts/data/unrelated-sources-reviewed.json): article URLs
 * that joined a story they are not about. Applied by every batch, so a reviewed removal ships
 * with its PR and takes effect at the next batch, and the article can't attach to that story
 * again. A story always keeps at least one source. See scripts/prune-unrelated-sources.ts.
 */
import { readFileSync } from 'node:fs';
import { countOutlets } from '../../../src/lib/publisherPolicy.ts';
import type { ViralClusterStaticRecord } from '../../../src/lib/types.ts';

export type ReviewedSources = Record<string, string[]>;

export function loadReviewedSources(): ReviewedSources {
  return JSON.parse(
    readFileSync(new URL('../../data/unrelated-sources-reviewed.json', import.meta.url), 'utf8'),
  ) as ReviewedSources;
}

/** Removes reviewed sources in place; returns what changed, per story path. */
export function applyReviewedSources(
  clusters: ViralClusterStaticRecord[],
  reviewed: ReviewedSources,
): { removed: Map<string, number>; keptWhole: string[] } {
  const removed = new Map<string, number>();
  const keptWhole: string[] = [];
  for (const c of clusters) {
    const urls = new Set(reviewed[c.canonicalPath] ?? []);
    if (!urls.size) continue;
    const remaining = c.sources.filter((s) => !urls.has(s.articleUrl));
    if (remaining.length === c.sources.length) continue;
    if (remaining.length === 0) {
      keptWhole.push(c.canonicalPath); // never leave a story without sources
      continue;
    }
    removed.set(c.canonicalPath, c.sources.length - remaining.length);
    c.sources = remaining;
    c.signalBreakdown.verifiedPublisherCount = countOutlets(remaining);
  }
  return { removed, keptWhole };
}

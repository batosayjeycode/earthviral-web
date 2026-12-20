/**
 * One name per outlet. GDELT gives only an article's domain, so its articles were stored as
 * "independent.co.uk" beside the RSS feeds' "The Independent": the source list showed one
 * outlet twice and name-based counts disagreed with the story's real coverage. A source named
 * by its bare domain gets the outlet's real name: the RSS registry's, else the name stored
 * stories already use for that domain (the most common one).
 */
import { RSS_SOURCES } from '../fetchers/rssSources.ts';

const bare = (s: { publisherName: string; publisherDomain: string }) =>
  !s.publisherName.trim() || s.publisherName === s.publisherDomain;

export type PublisherNames = ReadonlyMap<string, string>;

/** Domain → name, from the RSS registry, then the stored sources' own names. */
export function publisherNames(
  stored: ReadonlyArray<{ publisherName: string; publisherDomain: string }>,
  registry: ReadonlyArray<{ publisherName: string; publisherDomain: string }> = RSS_SOURCES,
): PublisherNames {
  const counts = new Map<string, Map<string, number>>();
  for (const s of stored) {
    if (bare(s)) continue;
    const byName = counts.get(s.publisherDomain) ?? new Map<string, number>();
    byName.set(s.publisherName, (byName.get(s.publisherName) ?? 0) + 1);
    counts.set(s.publisherDomain, byName);
  }
  const names = new Map<string, string>();
  for (const [domain, byName] of counts)
    names.set(domain, [...byName].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0]);
  for (const r of registry) names.set(r.publisherDomain, r.publisherName);
  return names;
}

/** The source with its outlet's real name, when it was named by its bare domain. */
export function withPublisherName<T extends { publisherName: string; publisherDomain: string }>(
  s: T,
  names: PublisherNames,
): T {
  if (!bare(s)) return s;
  const name = names.get(s.publisherDomain);
  return name && name !== s.publisherName ? { ...s, publisherName: name } : s;
}

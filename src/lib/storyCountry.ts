/**
 * Story country vs publisher country (PLAN.md T2.4). A story is filed under the country whose
 * feeds carried it (its URL never changes); `aboutCountry` says when it is about another
 * tracked country or "world". Such "foreign" stories are labelled, and they don't count toward
 * their home country's intensity, map or Top lists: country hubs show them in their own strip.
 */
import { COUNTRY_BY_CODE } from '../../scripts/lib/countries.ts';
import type { ViralClusterStaticRecord } from './types.ts';

type Story = Pick<ViralClusterStaticRecord, 'aboutCountry' | 'countryName'>;

export const WORLD = 'world';

/** True when the story is about another country, or the world, not its home country. */
export const isForeignStory = (c: Pick<Story, 'aboutCountry'>): boolean => !!c.aboutCountry;

/** The stories about their own (home) country. */
export const homeStories = <T extends Pick<Story, 'aboutCountry'>>(list: readonly T[]): T[] =>
  list.filter((c) => !isForeignStory(c));

/** "Italy", or "International" for "world"; undefined for a home story. */
export function aboutName(c: Pick<Story, 'aboutCountry'>): string | undefined {
  if (!c.aboutCountry) return undefined;
  if (c.aboutCountry === WORLD) return 'International';
  return COUNTRY_BY_CODE.get(c.aboutCountry)?.name;
}

/** The label on a foreign story's page, e.g. "News about Italy, from Australia's outlets". */
export function foreignLabel(c: Story): string | undefined {
  const name = aboutName(c);
  if (!name) return undefined;
  const what = c.aboutCountry === WORLD ? 'International news' : `News about ${name}`;
  return `${what}, from ${c.countryName}'s outlets`;
}

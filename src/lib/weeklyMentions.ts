/**
 * What a weekly article says about each country and story, read from its Markdown: the ranked
 * stories ("### 3. [Title](/news/…) (Indonesia)") and the region lines ("- Asia: 166 new
 * stories; the most viral was "…" (Indonesia)."). Country hubs and story pages use it to link
 * to the week's analysis, so the site's original writing is reachable from the pages Google
 * and readers actually land on.
 */

export interface WeeklyStoryMention {
  rank: number;
  title: string;
  /** Story page the article links to, if it links one. */
  storyPath?: string;
  countryName: string;
  /** Id of the story's heading in the article, for a deep link. */
  anchor: string;
}

export interface WeeklyRegionLine {
  region: string;
  stories: number;
  topTitle: string;
  topCountry: string;
}

export interface WeeklyMentions {
  stories: WeeklyStoryMention[];
  regions: WeeklyRegionLine[];
}

/** The id Astro's Markdown gives a heading (github-slugger rules, which these headings need). */
export function headingId(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** The ranked stories and region lines of a weekly article's Markdown body. */
export function weeklyMentions(body: string): WeeklyMentions {
  const stories: WeeklyStoryMention[] = [];
  for (const m of body.matchAll(/^###\s+(\d+)\.\s+(.+?)\s*\(([^()]+)\)\s*$/gm)) {
    const [, rank, heading, countryName] = m as unknown as [string, string, string, string];
    const link = heading.match(/^\[(.+)\]\((\/news\/[^)\s]+)\)$/);
    const title = link ? link[1]! : heading;
    stories.push({
      rank: Number(rank),
      title,
      storyPath: link?.[2],
      countryName: countryName.trim(),
      anchor: headingId(`${rank}. ${title} (${countryName})`),
    });
  }
  const regions: WeeklyRegionLine[] = [];
  for (const m of body.matchAll(
    /^-\s+([^:\n]+):\s+([\d,]+)\s+new stor(?:y|ies); the most viral was ["“](.+?)["”]\s*\(([^()]+)\)/gm,
  )) {
    const [, region, n, topTitle, topCountry] = m as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    regions.push({
      region: region.trim(),
      stories: Number(n.replace(/,/g, '')),
      topTitle,
      topCountry: topCountry.trim(),
    });
  }
  return { stories, regions };
}

export interface CountryWeek {
  /** The country's stories among the article's ranked ones, best first. */
  stories: WeeklyStoryMention[];
  /** The line for the country's region, if the article has one. */
  region?: WeeklyRegionLine;
  /** The region's most viral story of the week came from this country. */
  ledRegion: boolean;
}

/** What one weekly article says about one country. */
export function countryWeek(
  mentions: WeeklyMentions,
  countryName: string,
  regionName: string,
): CountryWeek {
  const region = mentions.regions.find((r) => r.region === regionName);
  return {
    stories: mentions.stories.filter((s) => s.countryName === countryName),
    region,
    ledRegion: region?.topCountry === countryName,
  };
}

/** The newest article that ranks the story at `path`, with the story's place in it. */
export function featuredIn<A extends { mentions: WeeklyMentions }>(
  articles: readonly A[],
  path: string,
): { article: A; story: WeeklyStoryMention } | undefined {
  for (const article of articles) {
    const story = article.mentions.stories.find((s) => s.storyPath === path);
    if (story) return { article, story };
  }
  return undefined;
}

/**
 * Turns a weekly article's rendered Markdown into the magazine layout of /weekly/[slug]/:
 * the intro becomes a lede, each "### N. [Title](/news/…) (Country)" story becomes a ranked
 * card (flag, live viral score while the story page exists, source line), the "Across regions"
 * list becomes bars, and "What to watch next week" becomes a callout. The Markdown stays plain,
 * so articles are still written and fact-checked as text.
 *
 * Pure string transforms over the HTML the article Markdown renders to: unknown structure is
 * left as it is, so an article written differently still renders as prose.
 */

export interface StoryInfo {
  viralScore: number;
  intensityTier: string;
}

export interface WeeklyLayout {
  html: string;
  /** The ranked stories, for the "In this issue" list. */
  stories: Array<{ rank: number; id: string; title: string }>;
  /** Total new stories (sum of the regions list), regions and countries named in the stories. */
  totals: { stories: number | null; regions: number; countries: number };
}

/** Where the page inserts its "In this issue" list. */
export const TOC_MARKER = '<!--wk-toc-->';

const stripTags = (html: string) => html.replace(/<[^>]+>/g, '').trim();

/** "United States" → "🇺🇸" with a name → ISO code map. */
const flag = (code: string) =>
  [...code.toUpperCase()].map((ch) => String.fromCodePoint(0x1f1a5 + ch.charCodeAt(0))).join('');

export function weeklyLayout(
  html: string,
  {
    storyInfo = () => undefined,
    countryCode = () => undefined,
  }: {
    storyInfo?: (path: string) => StoryInfo | undefined;
    countryCode?: (name: string) => string | undefined;
  } = {},
): WeeklyLayout {
  const stories: WeeklyLayout['stories'] = [];
  const countries = new Set<string>();

  // Intro: everything before the first section heading.
  // TOC_MARKER marks where the "In this issue" list goes (after the lede).
  let out = html.replace(/^([\s\S]*?)(?=<h2\b)/, (intro) =>
    intro.trim() ? `<div class="wk-lede">${intro}</div>${TOC_MARKER}` : TOC_MARKER,
  );

  // Story entries: an h3 "N. …" and everything up to the next heading.
  out = out.replace(
    /<h3 id="([^"]*)">(\d+)\.\s*([\s\S]*?)<\/h3>([\s\S]*?)(?=<h[23]\b|$)/g,
    (_m, id: string, rank: string, inner: string, body: string) => {
      let heading = inner;
      let country = '';
      const named = inner.match(/\s*\(([^()]+)\)\s*$/);
      if (named) {
        heading = inner.slice(0, named.index);
        const code = countryCode(named[1]!);
        countries.add(named[1]!);
        country = `<span class="wk-country">${code ? `<span aria-hidden="true">${flag(code)}</span> ` : ''}${named[1]}</span>`;
      }
      const path = heading.match(/href="(\/news\/[^"#?]*)"/)?.[1];
      const info = path ? storyInfo(path) : undefined;
      const score = info
        ? `<span class="tier-badge wk-score" data-tier="${info.intensityTier}"><span aria-hidden="true">🔥</span> ${info.viralScore}<span class="sr-only"> viral activity score</span></span>`
        : '';
      stories.push({ rank: Number(rank), id, title: stripTags(heading) });
      // The first paragraph is the data line (first report, outlets, links to the reporting).
      const content = body.replace(/^\s*<p>/, '<p class="wk-meta">');
      return (
        `<section class="wk-story" aria-labelledby="${id}">` +
        `<div class="wk-story-head"><span class="wk-rank" aria-hidden="true">${rank}</span>` +
        `<div class="wk-story-tags">${country}${score}</div></div>` +
        `<h3 id="${id}"><span class="sr-only">${rank}. </span>${heading}</h3>${content}</section>`
      );
    },
  );

  // "Across regions": "Asia: 166 new stories; the most viral was …" → bars.
  let total: number | null = null;
  let regions = 0;
  out = out.replace(
    /(<h2 id="across-regions">[\s\S]*?<\/h2>\s*)<ul>([\s\S]*?)<\/ul>/,
    (m, head: string, items: string) => {
      const rows = [
        ...items.matchAll(/<li>([^<:]+):\s*(\d+) new stor(?:y|ies);?\s*([\s\S]*?)<\/li>/g),
      ];
      if (rows.length === 0) return m;
      const max = Math.max(...rows.map((r) => Number(r[2])));
      total = rows.reduce((n, r) => n + Number(r[2]), 0);
      regions = rows.length;
      const lis = rows
        .map(([, region, n, rest]) => {
          const share = Math.max(4, Math.round((100 * Number(n)) / max));
          const note = rest!.replace(/^the most viral was\s*/i, 'Most viral: ');
          return (
            `<li><div class="wk-region-head"><strong>${region!.trim()}</strong>` +
            `<span class="tabular">${n} ${Number(n) === 1 ? 'story' : 'stories'}</span></div>` +
            `<div class="wk-bar" aria-hidden="true"><span style="width:${share}%"></span></div>` +
            `<p>${note}</p></li>`
          );
        })
        .join('');
      return `${head}<ul class="wk-regions">${lis}</ul>`;
    },
  );

  // "What to watch next week" → a callout.
  out = out.replace(
    /(<h2 id="what-to-watch-next-week">[\s\S]*?<\/h2>\s*)<ul>/,
    (_m, head: string) => `${head}<ul class="wk-watch">`,
  );

  return { html: out, stories, totals: { stories: total, regions, countries: countries.size } };
}

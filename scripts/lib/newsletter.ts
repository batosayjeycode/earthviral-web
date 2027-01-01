/**
 * Newsletter drafts from a weekly article (`npm run newsletter:draft`). The email is a teaser
 * for the article: an opening line for the editor to write, the top stories in a sentence or
 * two each, a "by the numbers" block, and a button to the full analysis on the site.
 *
 * Every fact comes from the published (fact-checked) article itself; live viral scores come
 * from the story data. The HTML is email-safe: tables and inline styles, light background.
 */

export interface WeeklyStory {
  rank: number;
  title: string;
  /** "/news/us/…/" when the article links the story page. */
  path: string | null;
  country: string | null;
  /** "First reported by …; 7 more outlets followed within 3 hours." */
  dataLine: string;
  analysis: string;
}

export interface WeeklyIssue {
  slug: string;
  title: string;
  description: string;
  published: string;
  intro: string[];
  stories: WeeklyStory[];
  regions: Array<{ region: string; stories: number; mostViral: string }>;
  watch: string[];
}

export const unquote = (v: string) => {
  const t = v.trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replaceAll("''", "'");
  if (t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replaceAll('\\"', '"');
  return t;
};

/** Markdown inline → plain text: links keep their text, emphasis markers go. */
export const plain = (md: string) =>
  md
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .trim();

/** A weekly article's flat `key: value` front matter and the Markdown body after it. */
export function frontmatter(markdown: string): { meta: Map<string, string>; body: string } {
  const fm = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  const meta = new Map<string, string>();
  for (const line of (fm?.[1] ?? '').split('\n')) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m) meta.set(m[1]!, unquote(m[2]!));
  }
  return { meta, body: markdown.slice(fm?.[0].length ?? 0) };
}

/** Parses a weekly article's Markdown (the structure `npm run weekly:draft` writes). */
export function parseWeekly(slug: string, markdown: string): WeeklyIssue {
  const { meta, body } = frontmatter(markdown);
  const sections = body.split(/\n(?=## )/);
  const blocks = (text: string) =>
    text
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

  const intro = blocks(sections[0] ?? '').filter((b) => !b.startsWith('#'));
  const stories: WeeklyStory[] = [];
  let regions: WeeklyIssue['regions'] = [];
  let watch: string[] = [];
  for (const section of sections.slice(1)) {
    const heading =
      section
        .match(/^## (.*)/)?.[1]
        ?.trim()
        .toLowerCase() ?? '';
    if (heading.includes('most viral')) {
      for (const entry of section.split(/\n(?=### )/).slice(1)) {
        const h = entry.match(/^### (\d+)\.\s*(.*)/);
        if (!h) continue;
        const link = h[2]!.match(/\[([^\]]+)\]\(([^)]+)\)/);
        const country = h[2]!.match(/\(([^()]+)\)\s*$/)?.[1] ?? null;
        const [dataLine = '', ...rest] = blocks(entry.replace(/^### .*\n/, ''));
        stories.push({
          rank: Number(h[1]),
          title: link ? link[1]! : plain(h[2]!.replace(/\s*\([^()]+\)\s*$/, '')),
          path: link && link[2]!.startsWith('/news/') ? link[2]! : null,
          country,
          dataLine: plain(dataLine),
          analysis: plain(rest.join(' ')),
        });
      }
    } else if (heading.startsWith('across regions')) {
      regions = [...section.matchAll(/^- ([^:\n]+):\s*(\d+) new stor(?:y|ies);?\s*(.*)$/gm)].map(
        (m) => ({
          region: m[1]!.trim(),
          stories: Number(m[2]),
          mostViral: plain(m[3]!.replace(/^the most viral was\s*/i, '')),
        }),
      );
    } else if (heading.startsWith('what to watch')) {
      watch = [...section.matchAll(/^- (.*)$/gm)].map((m) => plain(m[1]!));
    }
  }
  return {
    slug,
    title: meta.get('title') ?? slug,
    description: meta.get('description') ?? '',
    published: meta.get('published') ?? '',
    intro,
    stories,
    regions,
    watch,
  };
}

/** The first `n` sentences of a paragraph. */
export function sentences(text: string, n: number): string {
  // A sentence ends at . ! ? followed by a space or the end, so "1.5 meters" stays whole.
  const parts = text.match(/\S[\s\S]*?(?:[.!?]+(?=\s|$)|$)/g) ?? [text];
  return parts
    .slice(0, n)
    .map((s) => s.trim())
    .join(' ');
}

/** "7 more outlets followed within (about) 3 hours" → { outlets: 8, hours: 3 }. */
export function spreadOf(dataLine: string): { outlets: number; hours: number } | null {
  const m = dataLine.match(
    /(\d+) more outlets? followed within (?:about )?(an hour|\d+ hours?|\d+ days?)/i,
  );
  if (!m) return null;
  const span = m[2]!.toLowerCase();
  const hours =
    span === 'an hour'
      ? 1
      : span.includes('day')
        ? Number.parseInt(span) * 24
        : Number.parseInt(span);
  return { outlets: Number(m[1]) + 1, hours };
}

/**
 * A text bar ("█████") for a count, `width` blocks for the largest. Email editors (Kit, Beehiiv)
 * strip empty, CSS-sized <div> bars on paste, and some mail apps drop them too; characters
 * survive both, and the plain-text version. A run of blocks can't wrap, so `width` stays at 10:
 * in some mail fonts a block is 1em wide, and 20 overflowed a 320 px phone screen.
 */
export function textBar(value: number, max: number, width = 10): string {
  return '█'.repeat(Math.max(1, Math.round((width * value) / (max || 1))));
}

export interface NewsletterOptions {
  siteUrl: string;
  /** Live viral score for a story path, when the story page still exists. */
  scoreOf?: (path: string) => number | undefined;
  /** "United States" → "US", for flags. */
  countryCode?: (name: string) => string | undefined;
  /** Stories in the email (the rest are in the article). */
  topN?: number;
}

export interface NewsletterDraft {
  subject: string;
  preview: string;
  html: string;
  text: string;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const flag = (code: string) =>
  [...code.toUpperCase()].map((ch) => String.fromCodePoint(0x1f1a5 + ch.charCodeAt(0))).join('');

/** Placeholder the editor replaces before sending. */
export const WRITE_PROMPT = '[WRITE: one or two sentences in your own words about this week]';

export function composeNewsletter(issue: WeeklyIssue, o: NewsletterOptions): NewsletterDraft {
  const utm = `utm_source=newsletter&utm_medium=email&utm_campaign=${issue.slug}`;
  const link = (path: string) => `${o.siteUrl}${path}${path.includes('?') ? '&' : '?'}${utm}`;
  const articleUrl = link(`/weekly/${issue.slug}/`);
  const top = issue.stories.slice(0, o.topN ?? 5);
  const fastest = issue.stories
    .map((s) => ({ s, spread: spreadOf(s.dataLine) }))
    .filter((x): x is { s: WeeklyStory; spread: { outlets: number; hours: number } } =>
      Boolean(x.spread && x.spread.outlets >= 3),
    )
    .sort((a, b) => a.spread.hours - b.spread.hours || b.spread.outlets - a.spread.outlets)[0];
  const totalStories = issue.regions.reduce((n, r) => n + r.stories, 0);
  const topRegion = [...issue.regions].sort((a, b) => b.stories - a.stories)[0];
  const span = (h: number) =>
    h <= 1 ? 'an hour' : h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;

  const numbers = [
    totalStories > 0 &&
      `${totalStories.toLocaleString('en-US')} new stories tracked across ${issue.regions.length} regions`,
    topRegion &&
      `${topRegion.region} led with ${topRegion.stories} (${Math.round((100 * topRegion.stories) / totalStories)}%)`,
    fastest &&
      `Fastest to spread: “${fastest.s.title}”, ${fastest.spread.outlets} outlets within ${span(fastest.spread.hours)}`,
  ].filter((x): x is string => Boolean(x));

  const storyRows = top.map((s) => {
    const score = s.path ? o.scoreOf?.(s.path) : undefined;
    const code = s.country ? o.countryCode?.(s.country) : undefined;
    return {
      ...s,
      score,
      where: s.country ? `${code ? `${flag(code)} ` : ''}${s.country}` : '',
      summary: sentences(s.analysis, 2),
      url: s.path ? link(s.path) : articleUrl,
    };
  });

  // ── Plain text (and Markdown-friendly) version ─────────────────────────────
  const text = [
    `Subject: ${issue.title}`,
    `Preview: ${issue.description}`,
    '',
    WRITE_PROMPT,
    '',
    'THIS WEEK’S MOST VIRAL STORIES',
    '',
    ...storyRows.flatMap((s) => [
      `${s.rank}. ${s.title}${s.where ? ` — ${s.where}` : ''}${s.score !== undefined ? ` · 🔥 ${s.score}` : ''}`,
      s.summary,
      s.url,
      '',
    ]),
    ...(numbers.length ? ['BY THE NUMBERS', '', ...numbers.map((n) => `• ${n}`), ''] : []),
    ...(issue.regions.length
      ? [
          ...issue.regions.map(
            (r) => `${textBar(r.stories, topRegion?.stories ?? 1)}  ${r.stories}  ${r.region}`,
          ),
          '',
        ]
      : []),
    ...(issue.watch.length
      ? ['WHAT TO WATCH NEXT WEEK', '', ...issue.watch.map((w) => `→ ${w}`), '']
      : []),
    `Read the full analysis: ${articleUrl}`,
  ].join('\n');

  // ── Email-safe HTML ─────────────────────────────────────────────────────────
  const font = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
  const h = (t: string) =>
    `<h2 style="${font}margin:32px 0 12px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#0891b2;">${esc(t)}</h2>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(issue.title)}</title></head>
<body style="margin:0;background:#f1f5f9;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:16px;">
<tr><td style="padding:28px 28px 8px;${font}">
<p style="margin:0;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#0891b2;font-weight:700;">The Week in Viral News · EarthViral</p>
<h1 style="margin:10px 0 0;font-size:26px;line-height:1.2;color:#0f172a;">${esc(issue.title)}</h1>
<p style="margin:12px 0 0;font-size:16px;line-height:1.55;color:#475569;">${esc(issue.description)}</p>
<p style="margin:20px 0 0;padding:12px 14px;border-radius:10px;background:#fef9c3;font-size:15px;line-height:1.5;color:#713f12;">${esc(WRITE_PROMPT)}</p>
${h('This week’s most viral stories')}
${storyRows
  .map(
    (
      s,
    ) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;border:1px solid #e2e8f0;border-radius:12px;"><tr><td style="padding:14px 16px;${font}">
<p style="margin:0;font-size:12px;color:#64748b;"><strong style="color:#0891b2;font-size:16px;">${s.rank}</strong>&nbsp;&nbsp;${esc(s.where)}${s.score !== undefined ? `&nbsp;·&nbsp;🔥 ${s.score}` : ''}</p>
<p style="margin:6px 0 0;font-size:17px;line-height:1.3;font-weight:700;"><a href="${esc(s.url)}" style="color:#0f172a;text-decoration:none;">${esc(s.title)}</a></p>
<p style="margin:6px 0 0;font-size:15px;line-height:1.55;color:#334155;">${esc(s.summary)}</p>
</td></tr></table>`,
  )
  .join('\n')}
${
  numbers.length
    ? `${h('By the numbers')}<ul style="margin:0;padding-left:20px;${font}font-size:15px;line-height:1.6;color:#334155;">${numbers.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
    : ''
}
${
  issue.regions.length
    ? `<p style="margin:16px 0 0;${font}font-size:14px;line-height:1.9;color:#0f172a;">${issue.regions
        .map(
          (r) =>
            `<span style="color:#06b6d4;">${textBar(r.stories, topRegion?.stories ?? 1)}</span>&nbsp;&nbsp;<strong>${r.stories}</strong>&nbsp;&nbsp;${esc(r.region)}`,
        )
        .join('<br>')}</p>`
    : ''
}
${
  issue.watch.length
    ? `${h('What to watch next week')}<ul style="margin:0;padding-left:20px;${font}font-size:15px;line-height:1.6;color:#334155;">${issue.watch.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
    : ''
}
<p style="margin:28px 0 8px;text-align:center;"><a href="${esc(articleUrl)}" style="display:inline-block;background:#0891b2;color:#ffffff;${font}font-weight:700;font-size:16px;text-decoration:none;padding:12px 22px;border-radius:10px;">Read the full analysis →</a></p>
</td></tr>
<tr><td style="padding:16px 28px 24px;${font}font-size:12px;line-height:1.5;color:#94a3b8;text-align:center;">EarthViral tracks viral news across 41 countries, refreshed every 3 hours. <a href="${esc(link('/'))}" style="color:#64748b;">earthviral.com</a></td></tr>
</table></td></tr></table>
</body></html>
`;
  return { subject: issue.title, preview: issue.description, html, text };
}

# Weekly analysis articles

Human-written articles published at `/weekly/{file name}/`, for example `2026-w49.md` →
`/weekly/2026-w49/`. They are the site's original writing: what you noticed about the week's
news, not a summary of other people's reporting.

## Writing one

1. `npm run weekly:draft` writes `src/content/weekly/{year}-w{week}.md` with the week's most
   viral stories, how they spread, links to their sources and `[WRITE: …]` prompts.
2. Replace every `[WRITE: …]` prompt with your own writing, including `title` and `description`.
   Cut or reorder stories freely; the data lines are a starting point.
3. Set `draft: false`, open a pull request and check the page in the preview build.

### With an AI first draft

`npm run weekly:draft -- --ai` sends the week's story data to OpenAI (`OPENAI_API_KEY` in `.env`,
`gpt-6-luna` by default; well under $0.01 per draft) and fills in the prompts. The file is still
`draft: true` and has `aiAssisted: true`, so the page says "AI-assisted" under the title and
"Drafted with AI assistance … checked against the original reporting" at the end. Articles carry
no personal byline; Google sees EarthViral as the author. Before publishing:

- check every claim against the linked reporting (the model only sees our headlines and
  summaries, and can still get things wrong);
- rewrite what sounds generic and add your own observations: that is what makes the article
  worth reading, and what reviewers such as Google AdSense look for;
- keep `aiAssisted: true` unless you rewrote it substantially yourself.

If the AI call fails, the plain draft with `[WRITE: …]` prompts is written instead.

## Newsletter

Once an article is published, `npm run newsletter:draft` (or `-- 2026-w50` for a given week)
writes `newsletter-drafts/{week}.html` and `.txt` (git-ignored): the top 5 stories in two
sentences each with their live viral scores, "by the numbers" with region bars, what to watch
and a button to the article, all taken from the published article. Open the HTML in a browser,
copy it into the newsletter editor (e.g. Beehiiv), replace the `[WRITE: …]` line with your own
words, and send. Links carry `utm_source=newsletter` so newsletter visits show up in analytics.

## Publishing rules (src/lib/weekly.ts)

An article is published only when all of these hold; otherwise the build skips it with a
`[weekly] not publishing …` warning (it never fails the build, so it can't block batch deploys):

- `draft: false`
- no `[WRITE` left in the title, description or body
- description of 50–160 characters
- at least 400 words of text
- sections start at `##` (the title is the page's only `#`) and never skip a level

## Links

- Story links (`/news/…`) become plain text once the story is deleted (after 30 days), so keep
  a link to the original reporting next to each story, as the draft does.
- Link country pages (`/country/…/`) and outside sources freely. Avoid `/topic/…` links: topic
  pages come and go with the news.
- Set `updated: YYYY-MM-DD` when you change a published article substantially.

/**
 * One-off review: which stored sources are about a different event than their story?
 *
 *   node --env-file=.env scripts/review-story-sources.ts --provider openai --out <report.json>
 *   node --env-file=.env scripts/review-story-sources.ts --provider gemini --rpm 14 \
 *     --confirm <report.json> --out <confirmed.json>
 *   node scripts/review-story-sources.ts --apply <confirmed.json>
 *   node --env-file=.env scripts/review-story-sources.ts --ping gemini   # is it up now?
 *
 * Before the same-event check (scripts/lib/intelligence/verifySources.ts), title similarity
 * attached many reports of other events to stories: two AI judges found 79 of 200 sampled
 * stored sources were off-event. This asks the model, for every stored source, whether it
 * reports the event of the story's headline and summary (the check that caught 78 of 79 wrong
 * sources and rejected 2 of 106 right ones offline).
 *
 * The first pass writes every rejected source to a report and changes nothing. `--confirm`
 * re-asks a second provider about those sources only; `--apply` adds the sources both
 * providers rejected to scripts/data/unrelated-sources-reviewed.json, which every batch
 * applies (a story always keeps at least one source).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { loadExistingClusters } from './lib/builders/writeStaticJson.ts';
import { aiCredentials, requestModelJson } from './lib/intelligence/generateAiSummaries.ts';
import { checkSources, type SourceCheck } from './lib/intelligence/verifySources.ts';

interface Rejection {
  path: string;
  headline: string;
  url: string;
  title: string;
  publisherDomain: string;
}
interface Report {
  provider: string;
  checked: number;
  unchecked: number;
  rejected: Rejection[];
}

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
/** At most `rpm` calls per minute (0: no limit), for free-tier rate limits. */
function paced<T, R>(fn: (x: T) => Promise<R>, rpm: number): (x: T) => Promise<R> {
  if (rpm <= 0) return fn;
  let nextAt = 0;
  return async (x) => {
    const wait = Math.max(0, nextAt - Date.now());
    nextAt = Math.max(Date.now(), nextAt) + 60_000 / rpm;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    return fn(x);
  };
}

const REVIEWED = new URL('./data/unrelated-sources-reviewed.json', import.meta.url);

async function review(provider: 'openai' | 'gemini', only?: Report): Promise<Report> {
  const stories = await loadExistingClusters();
  const wanted = only ? new Set(only.rejected.map((r) => `${r.path} ${r.url}`)) : null;
  const items: Array<SourceCheck & { r: Rejection }> = [];
  for (const c of stories) {
    const story = `${c.headline}. ${(c.aiSummaryBullets ?? []).join(' ')}`;
    for (const s of c.sources) {
      if (wanted && !wanted.has(`${c.canonicalPath} ${s.articleUrl}`)) continue;
      items.push({
        story,
        title: s.articleTitle,
        publisherDomain: s.publisherDomain,
        r: {
          path: c.canonicalPath,
          headline: c.headline,
          url: s.articleUrl,
          title: s.articleTitle,
          publisherDomain: s.publisherDomain,
        },
      });
    }
  }
  console.log(
    `${provider}: checking ${items.length} sources (${Math.ceil(items.length / 10)} calls)…`,
  );
  const { same, unchecked, stats } = await checkSources(
    items,
    paced((prompt) => requestModelJson(provider, prompt), Number(arg('rpm') ?? 0)),
    Number(arg('concurrency') ?? 4),
  );
  const rejected = items.filter((_, i) => !same[i] && !unchecked[i]).map((x) => x.r);
  console.log(
    `${provider}: ${rejected.length} rejected, ${stats.failed} unchecked (call failed) of ${items.length}`,
  );
  return { provider, checked: items.length, unchecked: stats.failed, rejected };
}

/** One request, no retries: is the provider answering now (quota, rate limit, key)? */
async function ping(provider: 'openai' | 'gemini') {
  const { apiKey, model } = aiCredentials(provider);
  const signal = AbortSignal.timeout(20_000);
  try {
    const res =
      provider === 'gemini'
        ? await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
              body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply OK' }] }] }),
              signal,
            },
          )
        : await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply OK' }] }),
            signal,
          });
    if (res.ok) {
      console.log(`${provider} (${model}): up`);
      return;
    }
    const body = await res.text();
    const reason = /PerDay/.test(body)
      ? 'daily quota used up'
      : res.status === 429
        ? 'rate limited (per-minute limit or quota)'
        : `HTTP ${res.status}`;
    console.log(`${provider} (${model}): down: ${reason}`);
  } catch (err) {
    console.log(
      `${provider} (${model}): down: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  process.exitCode = 1;
}

async function main() {
  const check = arg('ping');
  if (check === 'openai' || check === 'gemini') return ping(check);
  const out = arg('out');
  const apply = arg('apply');
  if (apply) {
    const report = JSON.parse(readFileSync(apply, 'utf8')) as Report;
    const reviewed = JSON.parse(readFileSync(REVIEWED, 'utf8')) as Record<string, string[]>;
    for (const r of report.rejected)
      reviewed[r.path] = [...new Set([...(reviewed[r.path] ?? []), r.url])];
    writeFileSync(REVIEWED, `${JSON.stringify(reviewed, null, 2)}\n`);
    console.log(`added ${report.rejected.length} sources to ${REVIEWED.pathname}`);
    return;
  }
  const provider = arg('provider');
  if ((provider !== 'openai' && provider !== 'gemini') || !out)
    throw new Error('usage: --provider openai|gemini --out <file> [--confirm <report>]');
  const confirm = arg('confirm');
  const first = confirm ? (JSON.parse(readFileSync(confirm, 'utf8')) as Report) : undefined;
  const report = await review(provider, first);
  writeFileSync(out, JSON.stringify(report, null, 1));
}

await main();

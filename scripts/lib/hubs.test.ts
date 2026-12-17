/** Hub pages that drop out of a batch redirect to the nearest live hub instead of 404ing. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MIN_TOPIC_STORIES, dynamicHubs, hubRedirectTarget } from '../../src/lib/hubs.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

let seq = 0;
const story = (
  opts: { country?: string; category?: string; tags?: string[]; at?: string } = {},
): ViralClusterStaticRecord => {
  const country = opts.country ?? 'indonesia';
  const n = ++seq;
  return {
    id: `s${n}`,
    slug: `s${n}`,
    canonicalPath: `/news/${country.slice(0, 2)}/s${n}/`,
    countryCode: country.slice(0, 2).toUpperCase(),
    countrySlug: country,
    categorySlug: opts.category ?? 'politics-government',
    viralScore: 50,
    firstDetectedAt: opts.at ?? '2026-11-20T00:00:00Z',
    lastUpdatedBatchAt: opts.at ?? '2026-11-20T00:00:00Z',
    entityTags: (opts.tags ?? []).map((slug) => ({ slug, name: slug })),
  } as unknown as ViralClusterStaticRecord;
};
const topicStories = (tag: string, n: number, country?: string) =>
  Array.from({ length: n }, () => story({ tags: [tag], country }));

describe('dynamic hubs', () => {
  test('lists country, country × category, archive and topic hubs', () => {
    const hubs = dynamicHubs([
      ...topicStories('jokowi', MIN_TOPIC_STORIES),
      story({ category: 'sports' }),
    ]);
    assert.equal(hubs.get('/country/indonesia/'), '/');
    assert.equal(hubs.get('/country/indonesia/sports/'), '/country/indonesia/');
    assert.equal(hubs.get('/country/indonesia/archive/'), '/country/indonesia/');
    assert.equal(hubs.get('/topic/jokowi/'), '/country/indonesia/');
  });

  test('a topic under MIN_TOPIC_STORIES is not a hub', () => {
    assert.ok(!dynamicHubs(topicStories('rare', MIN_TOPIC_STORIES - 1)).has('/topic/rare/'));
  });

  test('a topic redirects to the country of its most recent story', () => {
    const older = topicStories('g20', MIN_TOPIC_STORIES - 1, 'brazil');
    const newest = story({ tags: ['g20'], country: 'france', at: '2026-11-25T00:00:00Z' });
    assert.equal(dynamicHubs([...older, newest]).get('/topic/g20/'), '/country/france/');
  });
});

describe('hub redirect target', () => {
  const live = new Set(['/country/indonesia/']);
  test('keeps a live target', () =>
    assert.equal(hubRedirectTarget('/country/indonesia/', live), '/country/indonesia/'));
  test('falls back to the live country hub above a dead one', () =>
    assert.equal(hubRedirectTarget('/country/indonesia/archive/', live), '/country/indonesia/'));
  test('falls back to the homepage when the country is gone too', () =>
    assert.equal(hubRedirectTarget('/country/brazil/sports/', live), '/'));
  test('leaves story and digest targets alone', () => {
    assert.equal(hubRedirectTarget('/news/id/x/', live), '/news/id/x/');
    assert.equal(hubRedirectTarget('/digest/', live), '/digest/');
  });
});

describe('removed hub pages', () => {
  test('a topic and category that drop out redirect; live hubs do not', async () => {
    const { removedHubPages, mergeRetired, livePagePaths } =
      await import('./builders/writeStaticJson.ts');
    const at = '2026-12-01T00:00:00Z';
    const base = story();
    const topic = topicStories('jokowi', MIN_TOPIC_STORIES);
    const sports = story({ category: 'sports' });
    const before = [base, ...topic, sports];
    // One topic story and the only sports story are retired.
    const after = [base, ...topic.slice(1)];

    const removed = removedHubPages(before, after, at);
    assert.deepEqual(removed.map((r) => [r.path, r.redirectTo]).sort(), [
      ['/country/indonesia/sports/', '/country/indonesia/'],
      ['/topic/jokowi/', '/country/indonesia/'],
    ]);

    // The topic comes back: its redirect must not shadow the live page.
    const back = [...after, story({ tags: ['jokowi'] })];
    const merged = mergeRetired(
      removed,
      [],
      livePagePaths(back),
      new Date(at),
      new Set(dynamicHubs(back).keys()),
    );
    assert.deepEqual(
      merged.map((r) => r.path),
      ['/country/indonesia/sports/'],
    );
  });

  test('a redirect whose target hub has gone is re-pointed, not chained into a 404', async () => {
    const { mergeRetired } = await import('./builders/writeStaticJson.ts');
    const at = new Date('2026-12-01T00:00:00Z');
    const old = {
      path: '/topic/x/',
      redirectTo: '/country/brazil/',
      retiredAt: '2026-11-30T00:00:00Z',
    };
    const [r] = mergeRetired([old], [], new Set(), at, new Set(['/country/indonesia/']));
    assert.equal(r!.redirectTo, '/');
  });
});

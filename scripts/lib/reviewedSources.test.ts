/** Hand-reviewed unrelated sources, applied by every batch (scripts/lib/builders/reviewedSources.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { applyReviewedSources, loadReviewedSources } from './builders/reviewedSources.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const story = (path: string, urls: string[]) =>
  ({
    canonicalPath: path,
    sources: urls.map((u) => ({
      articleUrl: u,
      publisherDomain: `${u}.example`,
      publisherName: u,
    })),
    signalBreakdown: { verifiedPublisherCount: urls.length },
  }) as unknown as ViralClusterStaticRecord;

describe('reviewed unrelated sources', () => {
  test('removes only the reviewed URLs of that story, recounts outlets, is idempotent', () => {
    const a = story('/news/us/a/', ['x', 'y', 'z']);
    const b = story('/news/us/b/', ['y']);
    const reviewed = { '/news/us/a/': ['y', 'gone'] };
    assert.deepEqual([...applyReviewedSources([a, b], reviewed).removed], [['/news/us/a/', 1]]);
    assert.deepEqual(
      a.sources.map((s) => s.articleUrl),
      ['x', 'z'],
    );
    assert.equal(b.sources.length, 1, 'same URL on another story stays');
    assert.equal(applyReviewedSources([a, b], reviewed).removed.size, 0);
  });

  test('never leaves a story without sources', () => {
    const a = story('/news/us/a/', ['y']);
    const r = applyReviewedSources([a], { '/news/us/a/': ['y'] });
    assert.deepEqual(r.keptWhole, ['/news/us/a/']);
    assert.equal(a.sources.length, 1);
  });

  test('the shipped list parses: paths map to URL lists', () => {
    const list = loadReviewedSources();
    for (const [path, urls] of Object.entries(list)) {
      assert.match(path, /^\/news\/[a-z]{2}\/[a-z0-9-]+\/$/);
      assert.ok(urls.length > 0 && urls.every((u) => /^https?:\/\//.test(u)), path);
    }
  });
});

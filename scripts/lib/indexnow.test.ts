/** IndexNow key-file check and status explanations (scripts/indexnow.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { changedPaths, explainIndexNowStatus, keyFileProblem } from '../indexnow.ts';
import type { ViralClusterStaticRecord } from '../../src/lib/types.ts';

const KEY = 'abcd1234efgh5678';
const site = 'https://example.test';
const serve = (status: number, body = '', headers: Record<string, string> = {}) =>
  (async () => new Response(body, { status, headers })) as unknown as typeof fetch;

describe('IndexNow key file', () => {
  test('a 200 with exactly the key (trailing newline allowed) is fine', async () => {
    assert.equal(await keyFileProblem(KEY, site, serve(200, `${KEY}\n`)), null);
  });

  test('reports a missing file, a redirect, wrong content and a network error', async () => {
    assert.match((await keyFileProblem(KEY, site, serve(404)))!, /HTTP 404/);
    assert.match(
      (await keyFileProblem(KEY, site, serve(308, '', { location: '/abcd1234efgh5678' })))!,
      /redirects \(HTTP 308/,
    );
    const wrong = (await keyFileProblem(KEY, site, serve(200, 'other-key-value')))!;
    assert.match(wrong, /does not match/);
    assert.doesNotMatch(wrong, new RegExp(KEY)); // never print the secret
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    assert.match((await keyFileProblem(KEY, site, down))!, /unreachable: fetch failed/);
  });

  test('explains the documented refusal codes', () => {
    assert.match(explainIndexNowStatus(403), /key not valid/);
    assert.match(explainIndexNowStatus(422), /don't belong/);
    assert.match(explainIndexNowStatus(429), /too many/);
  });
});

describe('IndexNow changed pages', () => {
  const BATCH = '2027-01-01T08:20:00Z';
  const OLD = '2026-12-30T08:20:00Z';
  let seq = 0;
  const story = (firstDetectedAt: string, lastUpdatedBatchAt = OLD) =>
    ({
      id: `s${++seq}`,
      countryCode: 'ID',
      canonicalPath: `/news/id/s${seq}/`,
      headline: `Story ${seq}`,
      aiContextParagraph: '',
      aiSummaryBullets: [],
      seoTitle: '',
      entityTags: [],
      viralScore: 50,
      firstDetectedAt,
      lastUpdatedBatchAt,
      sources: [],
    }) as unknown as ViralClusterStaticRecord;
  const day = (date: string, updated = 0) =>
    Array.from({ length: 10 }, (_, i) => story(`${date}T03:00:00Z`, i < updated ? BATCH : OLD));
  const article = (slug: string, published: string, draft = false) => ({
    slug,
    markdown: `---\ntitle: 'Week ${slug}'\ndescription: 'A deadly fire, a ferry grounding and stories on transport and sport shaped the week.'\npublished: ${published}\ndraft: ${draft}\n---\n\n${'word '.repeat(450)}\n`,
  });

  test('submits a digest day once one of its stories changes, with the /digest/ index', () => {
    const paths = changedPaths([...day('2026-12-24', 1), ...day('2026-12-23')], BATCH, []);
    assert.ok(paths.includes('/digest/2026-12-24/'));
    assert.ok(paths.includes('/digest/'));
    assert.ok(!paths.includes('/digest/2026-12-23/'));
  });

  test('no digest pages when no digest story changed', () => {
    assert.deepEqual(changedPaths(day('2026-12-23'), BATCH, []), ['/']);
  });

  test('submits weekly articles published in the last day, not drafts or older ones', () => {
    const paths = changedPaths([], BATCH, [
      article('2026-w53', '2027-01-01'),
      article('2026-w52', '2026-12-27'),
      article('2027-w01', '2026-12-31', true),
    ]);
    assert.deepEqual(paths, ['/', '/weekly/', '/weekly/2026-w53/']);
  });
});

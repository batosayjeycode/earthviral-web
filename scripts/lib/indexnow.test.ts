/** IndexNow key-file check and status explanations (scripts/indexnow.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { explainIndexNowStatus, keyFileProblem } from '../indexnow.ts';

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

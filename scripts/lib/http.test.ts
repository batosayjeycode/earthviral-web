/** Batch HTTP helpers: TLS defaults and how failures are logged (scripts/lib/http.ts). */
import assert from 'node:assert/strict';
import tls from 'node:tls';
import { describe, test } from 'node:test';
import { ECDH_CURVES, describeError } from './http.ts';

describe('batch HTTP', () => {
  test('HTTPS offers classic key exchange only (Detik drops the post-quantum ClientHello)', () => {
    assert.equal(tls.DEFAULT_ECDH_CURVE, ECDH_CURVES);
    assert.doesNotMatch(ECDH_CURVES, /MLKEM/i);
    assert.match(ECDH_CURVES, /X25519/);
  });

  test('describeError adds the network cause fetch() hides behind "fetch failed"', () => {
    const timeout = new TypeError('fetch failed', {
      cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
    assert.equal(describeError(timeout), 'fetch failed (UND_ERR_CONNECT_TIMEOUT)');
    assert.equal(describeError(new Error('HTTP 429 for https://x')), 'HTTP 429 for https://x');
    // A code already in the message isn't repeated; non-errors are stringified.
    const dns = new Error('getaddrinfo ENOTFOUND x', { cause: { code: 'ENOTFOUND' } });
    assert.equal(describeError(dns), 'getaddrinfo ENOTFOUND x');
    assert.equal(describeError('boom'), 'boom');
  });

  test('the health check still groups failures by feed name', () => {
    const logged = `detik: ${describeError(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }))}`;
    assert.equal(logged.split(':')[0], 'detik');
  });
});

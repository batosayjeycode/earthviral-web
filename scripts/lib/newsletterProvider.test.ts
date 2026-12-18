/** The privacy page names the newsletter provider from its sign-up endpoint. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { newsletterProvider } from '../../src/lib/newsletterProvider.ts';

describe('newsletterProvider', () => {
  test('known providers by host, with their privacy policy', () => {
    assert.deepEqual(newsletterProvider('https://app.kit.com/forms/10351654/subscriptions'), {
      name: 'Kit',
      privacyUrl: 'https://kit.com/privacy',
    });
    assert.equal(
      newsletterProvider('https://app.convertkit.com/forms/1/subscriptions')?.name,
      'Kit',
    );
    assert.equal(
      newsletterProvider('https://buttondown.com/api/emails/embed-subscribe/earthviral')?.name,
      'Buttondown',
    );
  });

  test('an unknown host is named by host; nothing configured or malformed gives null', () => {
    assert.deepEqual(newsletterProvider('https://mail.example.org/subscribe'), {
      name: 'mail.example.org',
      privacyUrl: null,
    });
    assert.equal(newsletterProvider(null), null);
    assert.equal(newsletterProvider('not a url'), null);
    // A look-alike host is not the provider.
    assert.equal(
      newsletterProvider('https://kit.com.evil.example/x')?.name,
      'kit.com.evil.example',
    );
  });
});

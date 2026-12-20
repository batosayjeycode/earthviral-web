/** One name per outlet (scripts/lib/intelligence/publisherNames.ts, editorial accuracy E1). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publisherNames, withPublisherName } from './intelligence/publisherNames.ts';

const src = (publisherName: string, publisherDomain: string) => ({
  publisherName,
  publisherDomain,
});

test('a bare-domain name gets the registry name, else the most used stored name', () => {
  const names = publisherNames(
    [
      src('The Independent', 'independent.co.uk'),
      src('Independent', 'independent.co.uk'),
      src('The Independent', 'independent.co.uk'),
      src('punchng.com', 'punchng.com'),
      src('Old Name', 'aljazeera.com'),
    ],
    [src('Al Jazeera', 'aljazeera.com')],
  );
  assert.equal(
    withPublisherName(src('independent.co.uk', 'independent.co.uk'), names).publisherName,
    'The Independent',
  );
  assert.equal(
    withPublisherName(src('aljazeera.com', 'aljazeera.com'), names).publisherName,
    'Al Jazeera',
  );
  // No known name: kept as it is, the same object.
  const unknown = src('punchng.com', 'punchng.com');
  assert.equal(withPublisherName(unknown, names), unknown);
  // A real name is never changed, even when another name is more common for the domain.
  const named = src('Independent', 'independent.co.uk');
  assert.equal(withPublisherName(named, names), named);
});

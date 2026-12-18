/** Display labels in src/lib/format.ts that aren't about time zones (see timezone.test.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { liveTopicsLabel } from '../../src/lib/format.ts';

describe('live topic counts', () => {
  test('a country with nothing live never reads "0 topics"', () => {
    assert.equal(liveTopicsLabel(0), 'No stories in the last 48 h');
    assert.equal(liveTopicsLabel(0, 'viral'), 'No stories in the last 48 h');
  });

  test('singular, plural and an optional adjective', () => {
    assert.equal(liveTopicsLabel(1), '1 topic');
    assert.equal(liveTopicsLabel(7), '7 topics');
    assert.equal(liveTopicsLabel(1, 'viral'), '1 viral topic');
    assert.equal(liveTopicsLabel(12, 'viral'), '12 viral topics');
  });
});

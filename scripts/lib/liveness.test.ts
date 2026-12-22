/** Live vs earlier stories on hub grids (src/lib/liveness.ts). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isLive, splitLive } from '../../src/lib/liveness.ts';

const NOW = '2026-12-22T05:19:00Z';
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

describe('hub liveness', () => {
  test('live means new coverage within the 48 h window', () => {
    assert.equal(isLive({ lastUpdatedBatchAt: hoursAgo(1) }, NOW), true);
    assert.equal(isLive({ lastUpdatedBatchAt: hoursAgo(48) }, NOW), true);
    assert.equal(isLive({ lastUpdatedBatchAt: hoursAgo(49) }, NOW), false);
    assert.equal(isLive({ lastUpdatedBatchAt: hoursAgo(24 * 11) }, NOW), false);
  });

  test('a high-scoring story that went quiet moves below the live ones, order kept', () => {
    const list = [
      { id: 'quiet-top', lastUpdatedBatchAt: hoursAgo(24 * 11) },
      { id: 'live-a', lastUpdatedBatchAt: hoursAgo(2) },
      { id: 'quiet-b', lastUpdatedBatchAt: hoursAgo(24 * 6) },
      { id: 'live-b', lastUpdatedBatchAt: hoursAgo(30) },
    ];
    const { live, earlier } = splitLive(list, NOW);
    assert.deepEqual(
      live.map((s) => s.id),
      ['live-a', 'live-b'],
    );
    assert.deepEqual(
      earlier.map((s) => s.id),
      ['quiet-top', 'quiet-b'],
    );
  });
});

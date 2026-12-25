import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CHECK_CHUNK,
  GROUP_MAX,
  checkGroups,
  checkSources,
  groupCheckPrompt,
  parseVerdicts,
  sourceCheckPrompt,
} from './intelligence/verifySources.ts';

const item = (title: string) => ({
  story: 'Google settles privacy case',
  title,
  publisherDomain: 'x.com',
});

describe('same-event check', () => {
  test('only an explicit "same" counts; missing or malformed answers reject', () => {
    assert.deepEqual(
      parseVerdicts(
        {
          answers: [
            { id: 0, same: true },
            { id: 2, same: 'yes' },
            { id: 1, same: false },
          ],
        },
        4,
      ),
      [true, false, false, false],
    );
    assert.deepEqual(parseVerdicts(null, 2), [false, false]);
    assert.deepEqual(parseVerdicts({ answers: 'no' }, 1), [false]);
  });

  test('items go in chunks; a failed chunk is rejected and marked unchecked', async () => {
    const items = Array.from({ length: CHECK_CHUNK + 3 }, (_, i) => item(`Article ${i}`));
    let calls = 0;
    const { same, unchecked, stats } = await checkSources(
      items,
      async (prompt) => {
        if (calls++ === 1) throw new Error('HTTP 429');
        const n = prompt.user.split('\n\n').length;
        return { answers: Array.from({ length: n }, (_, id) => ({ id, same: id % 2 === 0 })) };
      },
      1,
    );
    assert.equal(stats.calls, 2);
    assert.deepEqual(same.slice(0, 4), [true, false, true, false]);
    assert.deepEqual(same.slice(CHECK_CHUNK), [false, false, false]);
    assert.deepEqual(unchecked.slice(CHECK_CHUNK), [true, true, true]);
    assert.equal(unchecked.slice(0, CHECK_CHUNK).some(Boolean), false);
    assert.equal(stats.failed, 3);
  });

  test('a new story is checked as a group; headlines past GROUP_MAX are rejected', async () => {
    const big = Array.from({ length: GROUP_MAX + 2 }, (_, i) => ({
      title: `H${i}`,
      publisherDomain: 'a.com',
    }));
    const small = [
      { title: 'Two Chinese nationals arrested over M-Pesa fraud', publisherDomain: 'a.ke' },
      {
        title: '4 Chinese nationals arrested over snatch theft in Da Nang',
        publisherDomain: 'b.vn',
      },
    ];
    const { same } = await checkGroups([small, big], async (prompt) => {
      const n = prompt.user.split('\n').length;
      return {
        event: 'x',
        answers: Array.from({ length: n }, (_, id) => ({ id, same: id === 0 || n > 2 })),
      };
    });
    assert.deepEqual(same[0], [true, false]);
    assert.equal(same[1]!.filter(Boolean).length, GROUP_MAX);
  });

  test('prompts carry every headline and a strict schema', () => {
    const p = sourceCheckPrompt([item('A'), item('B')]);
    assert.match(p.user, /#0[\s\S]*ARTICLE \(x\.com\): A[\s\S]*#1/);
    const g = groupCheckPrompt([{ title: 'H', publisherDomain: 'd.com' }]);
    assert.match(g.user, /#0 \(d\.com\): H/);
    assert.deepEqual((g.openAiSchema as { required: string[] }).required, ['event', 'answers']);
  });
});

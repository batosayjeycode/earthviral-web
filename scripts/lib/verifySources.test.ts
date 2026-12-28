import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { HttpError } from './http.ts';
import {
  CHECK_CHUNK,
  askWithFailover,
  describeFailover,
  GROUP_MAX,
  checkGroups,
  checkSources,
  groupCheckPrompt,
  parseVerdicts,
  sourceCheckPrompt,
} from './intelligence/verifySources.ts';

/** Numbered items in a prompt. */
const ids = (user: string) => (user.match(/^#\d+ /gm) ?? []).length;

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
        const n = ids(prompt.user);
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
      const n = ids(prompt.user);
      return {
        events: ['x'],
        answers: Array.from({ length: n }, (_, id) => ({ id, same: id === 0 || n > 2 })),
      };
    });
    assert.deepEqual(same[0], [true, false]);
    assert.equal(same[1]!.filter(Boolean).length, GROUP_MAX);
  });

  test('prompts carry every headline and a strict schema', () => {
    const p = sourceCheckPrompt([item('A'), item('B')]);
    assert.match(p.user, /#0 ARTICLE \(x\.com\): A\n#1 ARTICLE \(x\.com\): B/);
    const g = groupCheckPrompt([[{ title: 'H', publisherDomain: 'd.com' }]]);
    assert.match(g.user, /GROUP A:\n#0 \(d\.com\): H/);
    assert.deepEqual((g.openAiSchema as { required: string[] }).required, ['events', 'answers']);
  });

  test('a story is written once, with all its articles under it', () => {
    const other = { story: 'Klarna settles lawsuit', title: 'C', publisherDomain: 'y.com' };
    const p = sourceCheckPrompt([item('A'), item('B'), other]);
    assert.equal(p.user.match(/Google settles privacy case/g)?.length, 1);
    assert.match(
      p.user,
      /^STORY A: Google[^\n]*\n#0 [^\n]*\n#1 [^\n]*\n\nSTORY B: Klarna[^\n]*\n#2 /,
    );
  });

  test('small groups share a call; a one-headline group needs none', async () => {
    const g = (n: number, tag: string) =>
      Array.from({ length: n }, (_, i) => ({ title: `${tag}${i}`, publisherDomain: 'a.com' }));
    const prompts: string[] = [];
    const { same, stats } = await checkGroups(
      [g(3, 'a'), g(1, 'lone'), g(2, 'b'), g(GROUP_MAX - 4, 'c'), g(5, 'd')],
      async (prompt) => {
        prompts.push(prompt.user);
        const n = ids(prompt.user);
        // Reject the last headline of each call, to check verdicts map back to the right group.
        return {
          events: [],
          answers: Array.from({ length: n }, (_, id) => ({ id, same: id < n - 1 })),
        };
      },
      1,
    );
    // a(3) and b(2) share a call; c(36) would make it 41 > GROUP_MAX, so it and d go alone.
    assert.equal(stats.calls, 3);
    assert.match(prompts[0]!, /GROUP A:\n#0 \(a\.com\): a0[\s\S]*GROUP B:\n#3 \(a\.com\): b0/);
    assert.deepEqual(same[0], [true, true, true]);
    assert.deepEqual(same[1], [true]);
    assert.deepEqual(same[2], [true, false]);
    assert.equal(same[3]!.filter(Boolean).length, GROUP_MAX - 5);
    assert.deepEqual(same[4], [true, true, true, true, false]);
  });

  test('a failed group call rejects every group in it', async () => {
    const pair = [
      { title: 'x', publisherDomain: 'a.com' },
      { title: 'y', publisherDomain: 'b.com' },
    ];
    const { same, stats } = await checkGroups([pair, pair], async () => {
      throw new Error('HTTP 429');
    });
    assert.equal(stats.calls, 1);
    assert.equal(stats.failed, 4);
    assert.deepEqual(same, [
      [false, false],
      [false, false],
    ]);
  });

  test('failover is counted: who answered, why the primary failed, and calls both failed', async () => {
    const prompt = sourceCheckPrompt([item('A')]);
    let n = 0;
    const quota =
      '{"error":{"message":"quota","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}';
    const { ask, stats } = askWithFailover(
      async () => {
        if (n++ === 0) return { answers: [] };
        throw new HttpError(429, 'https://x', quota);
      },
      async () => {
        if (n === 4) throw new Error('backup down');
        return { answers: [{ id: 0, same: true }] };
      },
    );
    assert.deepEqual(await ask(prompt), { answers: [] }); // primary answers
    await ask(prompt); // primary 429, backup answers
    await ask(prompt); // same
    await assert.rejects(ask(prompt), /backup down/); // both fail
    assert.equal(stats.answered, 2);
    assert.equal(stats.failed, 1);
    assert.deepEqual(stats.reasons, { 'rate-limit': 3 });
    assert.match(stats.firstDetail ?? '', /GenerateRequestsPerDay/);
    assert.match(
      describeFailover(stats, 'openai'),
      /^2 by openai, 1 failed on both \(primary failed 3: rate-limit ×3; first: HTTP 429 \[GenerateRequestsPerDay/,
    );
  });

  test('no failover is reported plainly; without a backup the error passes through', async () => {
    const quiet = askWithFailover(async () => ({ answers: [] }), null);
    await quiet.ask(sourceCheckPrompt([item('A')]));
    assert.equal(describeFailover(quiet.stats, 'openai'), '0 by failover');
    const alone = askWithFailover(async () => {
      throw new Error('down');
    }, null);
    await assert.rejects(alone.ask(sourceCheckPrompt([item('A')])), /down/);
    assert.equal(alone.stats.answered + alone.stats.failed, 0);
    assert.deepEqual(alone.stats.reasons, { other: 1 });
  });
});

/** "My Countries" radar pins (src/lib/radar.ts, PLAN T4.1). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MAX_PINS, readPins, togglePin } from '../../src/lib/radar.ts';

describe('radar pins', () => {
  test('reads only valid codes, without repeats, at most MAX_PINS', () => {
    assert.deepEqual(readPins(null), []);
    assert.deepEqual(readPins('not json'), []);
    assert.deepEqual(readPins('{"ID":1}'), []);
    assert.deepEqual(readPins('["ID","id","ID",3,"<x>","US"]'), ['ID', 'US']);
    assert.equal(readPins(JSON.stringify(['AA', 'BB', 'CC', 'DD', 'EE', 'FF'])).length, MAX_PINS);
  });

  test('pins and unpins; a full radar changes nothing', () => {
    assert.deepEqual(togglePin([], 'ID'), { pins: ['ID'], pinned: true, full: false });
    assert.deepEqual(togglePin(['ID', 'US'], 'ID'), { pins: ['US'], pinned: false, full: false });
    const five = ['AA', 'BB', 'CC', 'DD', 'EE'];
    assert.deepEqual(togglePin(five, 'FF'), { pins: five, pinned: false, full: true });
    assert.deepEqual(togglePin(five, 'CC').pins, ['AA', 'BB', 'DD', 'EE']);
  });
});

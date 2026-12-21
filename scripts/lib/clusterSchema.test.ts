/**
 * The batch loads stored stories through clusterSchema, which drops keys it does not list:
 * a field added to ViralClusterStaticRecord but not to the schema is written and then lost on
 * the next load (realignedAt was, so every batch re-queued the same rewrites).
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { clusterSchema } from '../../src/lib/schemas.ts';
import { CLUSTERS_DIR } from './builders/writeStaticJson.ts';

/** Paths of every key in a JSON value, array items folded into "[]". */
function keyPaths(value: unknown, prefix = '', out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keyPaths(v, `${prefix}[]`, out);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.add(`${prefix}.${k}`);
      keyPaths(v, `${prefix}.${k}`, out);
    }
  return out;
}

describe('clusterSchema', () => {
  test('keeps every field of every stored story', () => {
    const lost = new Map<string, string>(); // key path → first file losing it
    let files = 0;
    for (const dir of readdirSync(CLUSTERS_DIR))
      for (const f of readdirSync(join(CLUSTERS_DIR, dir)).filter((x) => x.endsWith('.json'))) {
        const raw = JSON.parse(readFileSync(join(CLUSTERS_DIR, dir, f), 'utf8'));
        const parsed = clusterSchema.safeParse(raw);
        if (!parsed.success) continue; // invalid files are skipped (and warned about) by the loader
        files++;
        const kept = keyPaths(parsed.data);
        for (const k of keyPaths(raw)) if (!kept.has(k) && !lost.has(k)) lost.set(k, `${dir}/${f}`);
      }
    assert.ok(files > 100, `only ${files} stored stories`);
    assert.deepEqual([...lost], [], 'add these fields to clusterSchema (src/lib/schemas.ts)');
  });

  test('keeps realignedAt', () => {
    const shape = clusterSchema.shape;
    assert.ok('realignedAt' in shape);
  });
});

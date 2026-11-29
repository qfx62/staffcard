// Runs the D1 store against a real SQLite database (node:sqlite) through a tiny D1-shaped wrapper,
// using the same schema.sql that production uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { d1Store } from '../server/d1-store.mjs';

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const norm = (v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v);
  return {
    prepare(sql) {
      let args = [];
      const st = {
        bind(...a) { args = a.map(norm); return st; },
        async first() {
          const row = db.prepare(sql).get(...args);
          if (!row) return null;
          // D1 hands BLOBs back as number arrays; mimic that.
          return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? [...v] : v]));
        },
        async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
      };
      return st;
    },
  };
}

test('D1 store: JSON, upserts, atomic onlyIfNew, binary avatars', async () => {
  const s = d1Store(fakeD1());
  assert.equal(await s.get('users/1', { type: 'json' }), null);

  await s.setJSON('users/1', { a: 1 });
  await s.setJSON('users/1', { a: 2 });
  assert.deepEqual(await s.get('users/1', { type: 'json' }), { a: 2 }, 'plain set overwrites');

  assert.equal((await s.setJSON('handles/nova', { id: 'A' }, { onlyIfNew: true })).modified, true);
  assert.equal((await s.setJSON('handles/nova', { id: 'B' }, { onlyIfNew: true })).modified, false, 'second claim loses');
  assert.deepEqual(await s.get('handles/nova', { type: 'json' }), { id: 'A' });

  const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 255]).buffer;
  await s.set('avatars/1', bytes, { metadata: { type: 'image/webp' } });
  const got = await s.getWithMetadata('avatars/1', { type: 'arrayBuffer' });
  assert.deepEqual([...new Uint8Array(got.data)], [...new Uint8Array(bytes)]);
  assert.equal(got.metadata.type, 'image/webp');

  await s.setJSON('queue/role/a', { n: 1 }); await s.setJSON('queue/vouch/b', { n: 2 }); await s.setJSON('queuex/c', { n: 3 });
  assert.deepEqual((await s.list('queue/')).map((r) => r.key).sort(), ['queue/role/a', 'queue/vouch/b'], 'prefix listing');
  await s.delete('queue/role/a');
  assert.equal(await s.get('queue/role/a'), null);
});

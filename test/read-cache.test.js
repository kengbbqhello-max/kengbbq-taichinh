import test from 'node:test';
import assert from 'node:assert/strict';
import { readCache } from '../src/cloud/pg.js';

test('readCache: cùng câu đọc chỉ hỏi một lần, có ghi thì hỏi lại, mỗi nơi nhận một bản sao', async () => {
  let n = 0; const db = readCache({ all: async () => [{ a: ++n }], get: async () => undefined, run: async () => ({ changes: 1 }) });
  const x = await db.all('q', 1); x[0].a = 99;
  assert.deepEqual(await db.all('q', 1), [{ a: 1 }]); assert.deepEqual(await db.all('q', 2), [{ a: 2 }]);
  assert.equal(await db.get('g'), undefined);
  await db.run('w'); assert.deepEqual(await db.all('q', 1), [{ a: 3 }]);
});

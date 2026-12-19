import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts', 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const id = '11111111-1111-4111-8111-111111111111';

test('malformed confirmation never selects a filing target and replay hides shadow data', async () => {
  let queries = 0;
  const client = {
    auth: { getUser: async () => ({ data: { user: { id } } }) },
    async rpc(name, args) {
      queries += 1;
      assert.equal(name, 'dump_item_file');
      assert.deepEqual(args, { p_id: id, p_input: { action: 'confirm' } });
      return { data: { replayed: true, item: { id, status: 'confirmed', extracted: { question: 'Synthetic', shadow: { proposal: 'private' } } } } };
    },
  };
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', outputText)(name => {
    if (name === '@/lib/supabase/server') return { createClient: async () => client };
    if (name.startsWith('@/lib/')) return {};
    return require(name);
  }, loaded, loaded.exports);
  const send = body => loaded.exports.POST(new Request('http://localhost/confirm', { method: 'POST', body }), { params: Promise.resolve({ id }) });
  assert.equal((await send('{ malformed')).status, 400);
  assert.equal(queries, 0);
  const replay = await send(JSON.stringify({ action: 'confirm' }));
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).item.extracted, { question: 'Synthetic' });
});

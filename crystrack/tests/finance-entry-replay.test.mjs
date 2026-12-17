import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync('src/app/api/finance/entries/route.ts', 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS }});
const id = '11111111-1111-4111-8111-111111111111';

test('the authenticated route forwards exact decimal text and maps replay and rejection', async () => {
  const calls = [];
  let result = { data: { entry: { id }, replayed: false }, error: null };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id } } }) },
    async rpc(name, input) { calls.push({ name, input }); return result; },
  };
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', outputText)(
    name => name === '@/lib/supabase/server' ? { createClient: async () => client } : require(name),
    loaded, loaded.exports,
  );
  const send = (body, headers) => loaded.exports.POST(new Request('http://localhost/api/finance/entries', { method: 'POST', body, headers }));
  const payload = JSON.stringify({ requestId: id, flowKind: 'savings_release', amount: '50.00' });
  assert.equal((await send(payload)).status, 201);
  assert.equal(calls[0].name, 'finance_entry_submit');
  assert.equal(calls[0].input.p_amount, '50.00');
  assert.equal(calls[0].input.p_request_id, id);
  result.data.replayed = true;
  assert.equal((await send(payload)).status, 200);
  result = { data: null, error: { code: 'PT409', message: 'private detail' } };
  const conflict = await send(payload);
  assert.equal(conflict.status, 409);
  assert.doesNotMatch(await conflict.text(), /private detail/);
  assert.equal((await send('{ malformed')).status, 400);
  assert.equal((await send(JSON.stringify({ flowKind: 'expense', amount: '0.001' }))).status, 400);
  const before = calls.length;
  assert.equal((await send(payload, { 'X-CrysTrack-Offline-Owner': 'foreign-account' })).status, 403);
  assert.equal(calls.length, before);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const id = '11111111-1111-4111-8111-111111111111';

function moduleLoader(client) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const loaded = { exports: {} };
    cache.set(file, loaded);
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    });
    new Function('require', 'module', 'exports', outputText)(name => {
      if (name === '@/lib/supabase/server') return { createClient: async () => client };
      if (name.startsWith('@/')) return load(path.resolve('src', name.slice(2) + '.ts'));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name + '.ts'));
      return require(name);
    }, loaded, loaded.exports);
    return loaded.exports;
  }
  return load;
}

test('the authenticated route forwards exact decimal text and maps replay and rejection', async () => {
  const calls = [];
  let result = { data: { entry: { id }, replayed: false }, error: null };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id } } }) },
    async rpc(name, input) { calls.push({ name, input }); return result; },
  };
  const route = moduleLoader(client)('src/app/api/finance/entries/route.ts');
  const send = (body, headers) => route.POST(new Request('http://localhost/api/finance/entries', { method: 'POST', body, headers }));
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

test('source-aware entries forward the confirmed envelope and reject malformed or unrepeatable submissions before RPC', async () => {
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id } } }) },
    async rpc(name, input) { calls.push({ name, input }); return { data: { entry: { id }, replayed: false }, error: null }; },
  };
  const load = moduleLoader(client);
  const route = load('src/app/api/finance/entries/route.ts');
  const { confirmSourceMoney } = load('src/lib/wealth-source-money.ts');
  const sourceMoney = confirmSourceMoney('1.25', { usdNgn: 1600 }, '', new Date('2026-12-19T12:00:00Z'));
  const body = { requestId: id, flowKind: 'expense', amount: '2000.00', sourceMoney };
  const send = value => route.POST(new Request('http://localhost/api/finance/entries', { method: 'POST', body: JSON.stringify(value) }));
  assert.equal((await send(body)).status, 201);
  assert.equal(calls[0].name, 'wealth_currency_submit');
  assert.equal(calls[0].input.p_request_id, id);
  assert.equal(calls[0].input.p_operation, 'entry');
  assert.equal(calls[0].input.p_input.amount, '2000.00');
  assert.deepEqual(calls[0].input.p_source_money, sourceMoney);
  for (const invalid of [
    { ...body, requestId: undefined },
    { ...body, sourceMoney: { ...sourceMoney, amount: 'not-money' } },
    { ...body, sourceMoney: { ...sourceMoney, ngn: '2001.00' } },
    { ...body, sourceMoney: { ...sourceMoney, owner_id: id } },
  ]) assert.equal((await send(invalid)).status, 400);
  assert.equal(calls.length, 1);
});

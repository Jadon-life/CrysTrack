import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync('src/app/api/finance/entries/route.ts', 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS }});
const id = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';
const entry = { id, user_id: owner, type: 'transfer', flow_kind: 'savings_release', amount: '50.00',
  category: 'Savings', target_id: null, source: null, note: null };

function handler() {
  const scopes = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: owner } } }) },
    from(table) {
      assert.equal(table, 'money_entries');
      return {
        select(columns) {
          assert.equal(columns, '*', 'Receipt lookup must precede balance validation');
          return {
            eq(column, value) { scopes.push([column, value]); return this; },
            async maybeSingle() { return { data: entry, error: null }; },
          };
        },
      };
    },
  };
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', outputText)(
    name => name === '@/lib/supabase/server' ? { createClient: async () => client } : require(name),
    loaded, loaded.exports,
  );
  const send = body => loaded.exports.POST(new Request('http://localhost/api/finance/entries', { method: 'POST', body }));
  return { send, scopes };
}

test('savings release receipt resolves even after balance changes or a default category was applied', async () => {
  const { send, scopes } = handler();
  const payload = { requestId: id, flowKind: 'savings_release', amount: '50.00' };
  const response = await send(JSON.stringify(payload));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), entry);
  assert.deepEqual(scopes, [['id', id], ['user_id', owner]]);
  assert.equal((await send(JSON.stringify({ ...payload, amount: '51.00' }))).status, 409);
  assert.equal((await send('{ malformed')).status, 400);
});

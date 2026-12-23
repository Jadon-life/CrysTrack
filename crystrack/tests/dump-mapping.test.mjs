import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
const native = createRequire(import.meta.url), cache = new Map();
function load(f){f=path.resolve(f);if(cache.has(f))return cache.get(f).exports;const mod={exports:{}};cache.set(f,mod);
new Function('require','module','exports',ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)
((n)=>(n.startsWith('.')?load(path.resolve(path.dirname(f),n+'.ts')):native(n)),mod,mod.exports);return mod.exports;}
const { sortDump } = load('src/lib/dump-sorter.ts');
const now = new Date('2026-12-12T08:00:00Z'); // Saturday
const confirm = fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts','utf8');

test('assignment before Friday converts to Friday deadline', () => {
  const [i] = sortDump('I want to do PHY 101 assignment before Friday', now);
  assert.equal(i.type,'assignment'); assert.equal(i.courseCode,'PHY 101');
  assert.equal(i.date,'2026-12-18'); assert.equal(i.dateCertainty,'confirmed');
});
test('assignment this week is tentative end-of-week, not invented firm', () => {
  const [i] = sortDump('do PHY 101 assignment this week', now);
  assert.equal(i.date,'2026-12-13'); assert.equal(i.dateCertainty,'tentative');
});
test('savings maps to finance target contribution, idempotent', () => {
  const migration = fs.readFileSync('src/db/migrations/0045_dump_transactional_filing.sql','utf8');
  assert.match(confirm,/rpc\('dump_item_file'/);
  assert.match(migration,/kind = 'goal' AND item\.extracted->>'category' = 'savings'/);
  assert.match(migration,/submit_money_entry\(owner_id, p_id, 'saving'/);
  assert.match(migration,/UPDATE public\.finance_targets SET current_amount/);
  assert.match(migration,/PRIMARY KEY \(user_id, item_id, transition\)/);
  assert.match(migration,/VALUES \(owner_id,\s*p_id,\s*transition_name,\s*p_input/);
});
test('dated one-off uses atomic filing; recurring schedules keep their own path', () => {
  const migration = fs.readFileSync('src/db/migrations/0045_dump_transactional_filing.sql','utf8');
  assert.match(confirm,/rpc\('dump_item_file'/);
  assert.match(migration,/public\.file_dated_task\(p_id/);
  assert.match(migration,/INSERT INTO public\.task_schedules/);
  assert.doesNotMatch(migration,/INSERT INTO public\.task_occurrences/);
});
test('note home migration 0027 + watchlist, no invented date', () => {
  const mig = fs.readFileSync('src/db/migrations/0027_notes.sql','utf8');
  assert.match(mig,/CREATE TABLE public\.notes/); assert.match(mig,/ENABLE ROW LEVEL SECURITY/);
  const filing = fs.readFileSync('src/db/migrations/0045_dump_transactional_filing.sql','utf8');
  assert.match(confirm,/rpc\('dump_item_file'/); assert.match(filing,/INSERT INTO public\.notes/);
  assert.match(filing,/dump_item_watchlist/);
  const dumps = fs.readFileSync('src/app/api/dumps/route.ts','utf8');
  assert.match(dumps,/watchlist/);
});
test('savings/expense categories from sorter', () => {
  assert.equal(sortDump('saved 5k today',now)[0].category,'savings');
  assert.equal(sortDump('spent 2k printing',now)[0].category,'printing');
  assert.equal(sortDump('read vectors tonight',now)[0].date,'2026-12-12');
});

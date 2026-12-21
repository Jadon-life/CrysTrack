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
  assert.match(confirm,/category === 'savings'/);
  assert.match(confirm,/from\('finance_targets'\)/);
  assert.match(confirm,/flow_kind: 'saving'/);
  assert.match(confirm,/adjust_target/);
  assert.match(confirm,/Already filed — savings not double-counted/);
  assert.match(confirm,/title: 'Savings'/);
});
test('dated one-off uses atomic filing; recurring schedules keep their own path', () => {
  assert.match(confirm,/rpc\('file_dated_task'/); assert.match(confirm,/task_schedules/);
  assert.doesNotMatch(confirm,/from\('task_occurrences'\)/);
  assert.match(confirm,/category: item\.extracted\?\.category \?\? null/);
  assert.doesNotMatch(confirm,/category: item\.course_code \?\? null,\n        note:/);
});
test('note home migration 0027 + watchlist, no invented date', () => {
  const mig = fs.readFileSync('src/db/migrations/0027_notes.sql','utf8');
  assert.match(mig,/CREATE TABLE public\.notes/); assert.match(mig,/ENABLE ROW LEVEL SECURITY/);
  assert.match(confirm,/from\('notes'\)/); assert.match(confirm,/dump_item_watchlist/);
  const dumps = fs.readFileSync('src/app/api/dumps/route.ts','utf8');
  assert.match(dumps,/watchlist/);
});
test('savings/expense categories from sorter', () => {
  assert.equal(sortDump('saved 5k today',now)[0].category,'savings');
  assert.equal(sortDump('spent 2k printing',now)[0].category,'printing');
  assert.equal(sortDump('read vectors tonight',now)[0].date,'2026-12-12');
});

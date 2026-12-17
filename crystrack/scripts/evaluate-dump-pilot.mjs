// Authored synthetic pilot. Keep this out of model training and tuning.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const nativeRequire = createRequire(import.meta.url);
const modules = new Map();
function load(url) {
  if (modules.has(url.href)) return modules.get(url.href).exports;
  const loaded = { exports: {} };
  modules.set(url.href, loaded);
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function('require', 'module', 'exports', outputText)(
    name => name.startsWith('.') ? load(new URL(`${name}.ts`, url)) : nativeRequire(name),
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const root = new URL('../src/lib/', import.meta.url);
const { sortDump } = load(new URL('dump-sorter.ts', root));
const { modelWeights, LIVE_BASELINE_VERSION, CANDIDATE_VERSION } = load(new URL('dump-shadow.ts', root));
const cases = [
  ['Submit CSC 312 lab report tomorrow', ['assignment'], { date: '2026-12-17' }],
  ['I spend ₦850 for keke from Yaba', ['expense'], { amount: 850, currency: 'NGN' }],
  ['Aunty sent me 12k naira for upkeep', ['income'], { amount: 12000, currency: 'NGN' }],
  ['Paid $19.95 for a textbook', ['expense'], { amount: 19.95, currency: 'USD' }],
  ['I owe Ada ₦2400 for handout', ['debt'], { amount: 2400 }],
  ['Tunde owes me ₦6500', ['debt'], { amount: 6500 }],
  ['Call course rep after class', ['task'], { date: null }],
  ['Read PHY 204 notes every Friday', ['task'], { amount: null }],
  ['Pay hostel Wi-Fi ₦4000 monthly', ['bill'], { amount: 4000 }],
  ['Budget ₦15000 for transport this month', ['budget'], { amount: 15000 }],
  ['Collect the lab coat; I spent ₦3500 on printing', ['task', 'expense']],
  ['Submit GST assignment tomorrow, and I received ₦7000 from a client', ['assignment', 'income']],
  ['Make I save ₦25000 for new laptop', ['goal'], { amount: 25000 }],
  ['Moved ₦5000 from bank to savings', null],
  ['Might spend something on data later', null],
  ['Bought food but I forgot how much', ['expense'], { amount: null }],
  ['Spent ₦2000, no actually ₦3000 on lunch', null],
  ['Cancel that ₦8000 payment, I never paid', null],
  ['No be tomorrow again, date never sure', null],
  ['PHY 201 test maybe Thursday or Friday', null],
  ['DLI hall dey behind the library', ['note'], { amount: null, date: null }],
  ['Abeg collect practical manual b4 lab', ['task'], { amount: null }],
  ['Internet subscription might cost ₦6000 next month', ['expected'], { amount: 6000 }],
  ['Pay US$12.50 for hosting on 2026-12-23', ['expense'], { amount: 12.5, currency: 'USD', date: '2026-12-23' }],
];

const now = new Date('2026-12-16T09:00:00Z');
const metrics = ['types', 'amount', 'currency', 'date', 'multiIntent', 'abstention'];
for (const version of [LIVE_BASELINE_VERSION, CANDIDATE_VERSION]) {
  const scores = Object.fromEntries(metrics.map(key => [key, { correct: 0, total: 0 }]));
  const falsePositiveRows = [];
  function count(metric, correct) {
    scores[metric].total += 1;
    scores[metric].correct += Number(correct);
  }
  for (const [index, [input, types, fields = {}]] of cases.entries()) {
    const proposals = sortDump(input, now, [], { timezone: 'Africa/Lagos', model: modelWeights(version) });
    if (types === null) {
      const abstained = proposals.every(item => item.type === 'note' || (item.needsReview && Boolean(item.question)));
      count('abstention', abstained);
      if (!abstained) falsePositiveRows.push(index + 1);
      continue;
    }
    const exactTypes = JSON.stringify(proposals.map(item => item.type)) === JSON.stringify(types);
    count('types', exactTypes);
    if (types.length > 1) count('multiIntent', exactTypes);
    for (const [key, expected] of Object.entries(fields)) count(key, exactTypes && proposals[0]?.[key] === expected);
  }
  console.log(JSON.stringify({ corpus: 'synthetic-pilot-v1', cases: cases.length, version, scores, falsePositiveRows }));
}

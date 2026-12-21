import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
const native = createRequire(import.meta.url),
  cache = new Map();
function load(f) {
  f = path.resolve(f);
  if (cache.has(f)) return cache.get(f).exports;
  const mod = { exports: {} };
  cache.set(f, mod);
  new Function(
    'require',
    'module',
    'exports',
    ts.transpileModule(fs.readFileSync(f, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )(
    (n) => (n.startsWith('.') ? load(path.resolve(path.dirname(f), n + '.ts')) : native(n)),
    mod,
    mod.exports,
  );
  return mod.exports;
}
const { sortDump } = load('src/lib/dump-sorter.ts');
const models = [['live', load('src/lib/dump-model-live.ts').default], ['candidate', load('src/lib/dump-model.ts').default]];
const cases = [
  {text:"Call dentist by Jan 7",type:"task",role:"deadline",date:"2027-01-07"},
  {text:"Call dentist before Friday",type:"task",role:"deadline",date:"2026-12-24"},
  {text:"Call dentist due tomorrow",type:"task",role:"deadline",date:"2026-12-22"},
  {text:"Call dentist by Friday or Saturday",type:"task",cert:"tentative",date:null},
  {text:"PHY 101 assignment due tomorrow",type:"assignment",role:null},
  {
    "text": "I need to get a Mathematics textbook latest on the 7th of January",
    "at": "2026-12-21T12:00:00Z",
    "date": "2027-01-07",
    "cert": "confirmed",
    "role": "deadline",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook latest on the 7th of January",
    "at": "2026-12-03T12:00:00Z",
    "date": "2027-01-07",
    "cert": "confirmed",
    "role": "deadline",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook by January 7",
    "date": "2027-01-07",
    "cert": "confirmed",
    "role": "deadline",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook on January 7",
    "date": "2027-01-07",
    "cert": "confirmed",
    "role": "scheduled",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook around January 7",
    "date": "2027-01-07",
    "cert": "tentative",
    "role": "scheduled",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook no later than 7 January 2027",
    "date": "2027-01-07",
    "cert": "confirmed",
    "role": "deadline",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook on the 7th of February",
    "date": "2027-02-07",
    "cert": "confirmed",
    "role": "scheduled",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook by the 7th of January 2028",
    "date": "2028-01-07",
    "cert": "confirmed",
    "role": "deadline",
    "title": "Get Mathematics Textbook",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook by tomorrow",
    "date": "2026-12-22",
    "cert": "confirmed",
    "role": "deadline",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook on Friday",
    "date": "2026-12-25",
    "cert": "confirmed",
    "role": "scheduled",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook by 31 February",
    "date": null,
    "cert": "tentative",
    "role": null,
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook by Tuesday 22 December",
    "date": "2026-12-22",
    "cert": "confirmed",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook on Monday 22 December",
    "date": null,
    "cert": "tentative",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook maybe on 7 January",
    "date": "2027-01-07",
    "cert": "tentative",
    "role": "scheduled",
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook",
    "date": null,
    "cert": "unknown",
    "role": null,
    "type": "task"
  },
  {
    "text": "I need to get a Mathematics textbook by 2027-01-07",
    "date": "2027-01-07",
    "cert": "confirmed",
    "role": "deadline",
    "type": "task"
  }
];
const fields = {"date":"date","cert":"dateCertainty","role":"dateRole","title":"title","type":"type"};
for (const [model, weights] of models) {
  for (const [i, c] of cases.entries()) {
    test(model + ' deadline semantics ' + (i+1) + ': ' + c.text, () => {
      const items = sortDump(c.text, new Date(c.at || '2026-12-21T12:00:00Z'), [], { timezone: 'Africa/Lagos', model: weights });
      assert.equal(items.length, 1);
      for (const [key, field] of Object.entries(fields)) {
        if (Object.hasOwn(c, key)) assert.equal(items[0][field], c[key], field);
      }
    });
  }
}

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

// Full proposal contracts, including cases where no day can safely be selected.
const relativeCases = [
  ['I need to have a Maths textbook by 7th of next month', 'Have Maths Textbook', '2027-01-07', 'confirmed', 'deadline'],
  ['Call dentist by the 7th of next month', 'Call Dentist', '2027-01-07', 'confirmed', 'deadline'],
  ['Call dentist latest on the seventh of next month', 'Call Dentist', '2027-01-07', 'confirmed', 'deadline'],
  ['Call dentist on the 25th of this month', 'Call Dentist', '2026-12-25', 'confirmed', 'scheduled'],
  ['Call dentist around the 10th of next month', 'Call Dentist', '2027-01-10', 'tentative', 'scheduled'],
  ['Call dentist next month on the 15th', 'Call Dentist', '2027-01-15', 'confirmed', 'scheduled'],
  ['Call dentist on the 30th of next month', 'Call Dentist', null, 'tentative', null, '2028-01-31'],
  ['Call dentist by 31st of this month', 'Call Dentist', null, 'tentative', null, '2027-04-05'],
  ['Call dentist by 29th of next month', 'Call Dentist', '2028-02-29', 'confirmed', 'deadline', '2028-01-31'],
  ['Call dentist by 29th of next month', 'Call Dentist', null, 'tentative', null, '2027-01-31'],
  ['Call dentist by 7th of next month or 9th of next month', 'Call Dentist', null, 'tentative', null],
  ['Call dentist tomorrow or on the 12th of next month', 'Call Dentist', null, 'tentative', null],
  ['Call dentist', 'Call Dentist', null, 'unknown', null],
  ['Call dentist next month', 'Call Dentist', null, 'tentative', null],
  ['Call dentist on the 1st of next month', 'Call Dentist', '2027-01-01', 'confirmed', 'scheduled', '2026-12-31T22:59:59Z'],
  ['Call dentist on the 1st of next month', 'Call Dentist', '2027-02-01', 'confirmed', 'scheduled', '2026-12-31T23:00:00Z'],
  // An ordinal modifying a noun is not an alternative calendar day.
  ['Read the 1st chapter by the 7th of next month', 'Read 1st Chapter', '2027-01-07', 'confirmed', 'deadline'],
  ['I need to have my 2nd textbook by 7th of next month', 'Have 2nd Textbook', '2027-01-07', 'confirmed', 'deadline'],
  ['Read the 3rd chapter on the 25th of this month', 'Read 3rd Chapter', '2026-12-25', 'confirmed', 'scheduled'],
  ['Call dentist on the 7th or the 9th of next month', 'Call Dentist', null, 'tentative', null],
  // Additional natural-language probes written after the initial fixtures.
  ['Please remind me to call the printer no later than the twenty-third of next month', 'Call Printer', '2027-01-23', 'confirmed', 'deadline'],
  ['I must upload my portfolio next month on the second', 'Upload Portfolio', '2027-01-02', 'confirmed', 'scheduled'],
  ['I need to check my mailbox roughly the eleventh of this month', 'Check Mailbox', '2026-12-11', 'tentative', 'scheduled'],
  ['I need to send my CV before the third of next month', 'Send CV', '2027-01-02', 'confirmed', 'deadline'],
];
for (const [model, weights] of models) {
  for (const [text, title, date, dateCertainty, dateRole, at = '2026-12-21'] of relativeCases) {
    test(model + ' relative calendar ' + at + ' ' + text, () => {
      const items = sortDump(text, new Date(at), [], { timezone: 'Africa/Lagos', model: weights });
      assert.deepEqual(items.map(({type, title, date, dateCertainty, dateRole}) =>
        ({type, title, date, dateCertainty, dateRole})), [{type: 'task', title, date, dateCertainty, dateRole}]);
      if (date === null && dateCertainty === 'tentative') assert.ok(items[0].question);
    });
  }
}

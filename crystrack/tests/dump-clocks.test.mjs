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
const models = [['live', load('src/lib/dump-model-live.ts').default], ['candidate', load('src/lib/dump-model.ts').default]];
const {interpret}=load('src/lib/dump/decide.ts');
const cases=[
'I must finish writing by Sunday 11pm',
'Submit my MTH101 assignment by Friday 8:30 AM',
'Finish the report by 23:00 tomorrow',
'Call Mum at noon on Sunday',
'Finish writing by midnight on Monday',
'Read the first chapter by Sunday',
'Study for 4 hours tonight',
'Spend ₦1,100 on data tomorrow',
'I must finish writing by 11pm',
'Finish writing by Sunday 11pm and call Mum on Monday at 8am',
'Practise programming every Sunday at 8pm',
'Call Dad on Friday at 11 PM',
'Read notes tomorrow at 07:05',
'Call Ada by 12am tomorrow',
'Call Mum by 12 PM tomorrow',
'Submit PHY101 assignment by 10pm tomorrow',
'Study for 30 minutes tomorrow',
'Read chapter 11 tomorrow',
'Call Dad tomorrow at 25:00',
'Call Ada at 8am or 9am tomorrow',
'Call Ada by Friday or Saturday',
'I might call Dad on Sunday at 9am',
'If it rains call Dad at noon',
'I did not call Dad at 9am',
'Ada said I paid 5k',
'I spent 2k on food',
'I spent ₦1,100 on data',
'Read notes by Jan 7 at 6pm',
'Call Dad at 9:15 pm today',
'Call Mum at 00:00 tomorrow',
'Call Mum tomorrow',
'Call Mum on Sunday at 8am and read notes tomorrow at 7pm',
'Call Mum at 10am daily',
'Call Dad by Sunday 11:59pm'
];
const parse=(text,model)=>interpret(text,new Date('2026-12-21T12:00:00Z'),[],{timezone:'Africa/Lagos',model}).cards;
const sun='2026-12-27', fri='2026-12-25', tue='2026-12-22', mon='2026-12-28';
function task(title,date=null,time=null,role=date?'scheduled':null,certainty=date?'confirmed':'unknown',disposition='confirm',frequency=null,type='task',amount=null){
  return [type,title,date,time,role,certainty,disposition,frequency,amount];
}
const expected=[
 task('Finish Writing',sun,'23:00','deadline'),
 task('Submit MTH 101 Assignment',fri,'08:30','deadline','confirmed','confirm',null,'assignment'),
 task('Finish Report',tue,'23:00','deadline'),
 task('Call Mum',sun,'12:00'),
 task('Finish Writing',mon,'00:00','deadline'),
 task('Read First Chapter',sun,null,'deadline'),
 task('Study for 4 Hours','2026-12-21'),
 task('Data',tue,null,null,'confirmed','blocked',null,'expected',1100),
 task('Finish Writing',null,'23:00','deadline','unknown','clarify'),
 [task('Finish Writing',sun,'23:00','deadline'),task('Call Mum',mon,'08:00')],
 task('Practise Programming',null,'20:00',null,'unknown','confirm','weekly'),
 task('Call Dad',fri,'23:00'),
 task('Read Notes',tue,'07:05'),
 task('Call Ada',tue,'00:00','deadline'),
 task('Call Mum',tue,'12:00','deadline'),
 task('Submit PHY 101 Assignment',tue,'22:00','deadline','confirmed','confirm',null,'assignment'),
 task('Study for 30 Minutes',tue),task('Read Chapter 11',tue),
 task('Call Dad at 25:00',tue,null,'scheduled','confirmed','blocked'),
 task('Call Ada at 8am or 9am',null,null,null,'tentative','blocked'),
 task('Call Ada',null,null,null,'tentative','clarify'),
 task('I Might Call Dad',sun,'09:00','scheduled','tentative','clarify'),
 task('If It Rains Call Dad',null,'12:00','scheduled','unknown','blocked'),
 [],task('Ada said I paid 5k',null,null,null,'unknown','confirm',null,'note'),
 task('Food',null,null,null,'unknown','confirm',null,'expense',2000),
 task('Data',null,null,null,'unknown','confirm',null,'expense',1100),
 task('Read Notes','2027-01-07','18:00','deadline'),
 task('Call Dad','2026-12-21','21:15'),task('Call Mum',tue,'00:00'),task('Call Mum',tue),
 [task('Call Mum',sun,'08:00'),task('Read Notes',tue,'19:00')],
 task('Call Mum',null,'10:00',null,'unknown','confirm','daily'),
 task('Call Dad',sun,'23:59','deadline')
];
for(const [name,model] of models) cases.forEach((text,i)=>test(name+' '+text,()=>{
 const actual=parse(text,model).map(p=>{
   assert.equal(p.semantic.timezone,'Africa/Lagos');
   return [p.type,p.title,p.date,p.semantic.temporal.clockTime??null,p.dateRole??null,p.dateCertainty,p.semantic.disposition,p.frequency,p.amount];
 });
 const e=expected[i];
 assert.deepEqual(actual,!e.length||Array.isArray(e[0])?e:[e]);
}));

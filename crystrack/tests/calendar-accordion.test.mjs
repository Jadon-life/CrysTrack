import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const page=fs.readFileSync('src/app/calendar/page.tsx','utf8');
const css=fs.readFileSync('src/app/arctic-v2.css','utf8');

test('Calendar uses the approved compact month dots and six-row grid',()=>{
 assert.match(page,/const cellCount = 42/);
 assert.match(page,/calendar-weekdays/);
 assert.match(page,/calendar-dots/);
 for(const dot of ['class-dot','deadline-dot','task-dot'])assert.ok(page.includes(dot));
 assert.doesNotMatch(page,/proto-density|calendar-day-details|<details /);
 assert.match(page,/aria-current=\{today\?'date':undefined\}/);
 assert.match(page,/ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7/);
 assert.match(css,/\.arctic-calendar \.calendar-dots/);
});

test('Selected day opens the flat approved agenda with real class times, course title, venue and overlap',()=>{
 assert.match(page,/agenda-counts/);
 assert.match(page,/selectedClasses\.map/);
 assert.match(page,/shortClock\(entry.start_time\)/);
 assert.match(page,/shortClock\(entry.end_time\)/);
 assert.match(page,/course\?\.title/);
 assert.match(page,/entry\.venue/);
 assert.match(page,/overlaps/);
 assert.match(page,/q\.assignments\.map/);
 assert.match(page,/q\.tasks\.map/);
 assert.match(page,/setSelected\(key\)/);
});

test('Calendar reads owner-scoped records and guards real writes',()=>{
 assert.match(page,/fetcher\(.?\/api\/tasks/);
 assert.match(page,/fetcher\('\/api\/assignments\?'\+params\)/);
 assert.match(page,/fetcher\('\/api\/courses'\)/);
 assert.match(page,/expectedRevision:task\.daily_revision/);
 assert.match(page,/readOnly\|\|selected!==todayKey/);
 assert.match(page,/patch\(\x60\/api\/assignments\/\$\{item.id\}\/complete\x60,\{revision:item.revision\}\)/);
});

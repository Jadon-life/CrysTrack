import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (file) => fs.readFileSync(file, 'utf8');

test('History renders one chronological timeline with searchable recorded events',()=>{
 const page=read('src/app/history/page.tsx');
 assert.match(page,/history-timeline/);
 assert.match(page,/history\.map\(item=>/);
 assert.match(page,/dateTime=\{item\.created_at\}/);
 assert.match(page,/aria-label="Search activity"/);
 assert.doesNotMatch(page,/<details |Insights summary/);
 assert.match(page,/<WhatsAppDigestPanel historyOnly/);
});

test('History pages older records while preserving existing dashboard API usage', () => {
  const page = read('src/app/history/page.tsx');
  const api = read('src/app/api/history/route.ts');
  assert.match(page, /Load older activity/);
  assert.match(page, /historyUrl\(nextPage, filterType, searchTerm\)/);
  assert.match(api, /\.ilike\('metadata_json->>title',/);
  assert.match(page, /versionRef\.current/);
  assert.match(api, /\.range\(offset, offset \+ PAGE_SIZE\)/);
  assert.match(api, /\.eq\('user_id', user\.id\)/);
  assert.match(api, /\.eq\('entity_type', type\)/);
  assert.match(api, /if \(!paged\) return NextResponse\.json\(data \|\| \[\]\)/);
});

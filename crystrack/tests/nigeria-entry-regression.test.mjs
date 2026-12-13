import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const read=(p)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('Today paints within hard cap and lazy-loads upgrade cards',()=>{
  const page=read('src/app/page.tsx');
  assert.match(page,/setTimeout\(\(\) => \{ if \(active\) setLoading\(false\); \}, 4000\)/);
  assert.match(page,/dynamic\(\(\) => import\('@\/components\/dump\/dump-box'\)/);
  assert.match(page,/dynamic\(\(\) => import\('@\/components\/ai\/domain-insight-card'\)/);
  assert.doesNotMatch(page,/await fetcher\('\/api\/profile'\)\.catch/);
});
test('auth session and API calls are time-capped',()=>{
  assert.match(read('src/components/layout/auth-provider.tsx'),/Promise\.race\(\[\s*supabase\.auth\.getSession\(\)/);
  assert.match(read('src/lib/api.ts'),/AbortSignal\.timeout\(8000\)/);
});

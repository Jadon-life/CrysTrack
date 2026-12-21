import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('private backup pins the reviewed Supabase CLI and explicitly targets the CrysTrack database URL', () => {
  const script = fs.readFileSync('scripts/owner-private-backup.ps1', 'utf8');
  const docs = fs.readFileSync('docs/owner-private-backup-checklist.md', 'utf8');
  assert.match(script, /supabase --version/);
  assert.match(script, /\$cliVersion -ne '3\.7\.0'/);
  assert.equal((script.match(/--remote=\$databaseUrl/g) || []).length, 3);
  assert.doesNotMatch(script, /--db-url/);
  assert.match(docs, /Supabase CLI 3\.7\.0/);
});

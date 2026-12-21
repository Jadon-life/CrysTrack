import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('local Supabase rehearsal matches production PostgreSQL major version 17', () => {
  const config = fs.readFileSync('supabase/config.toml', 'utf8');
  const runtime = fs.readFileSync('scripts/local-supabase.mjs', 'utf8');
  const installer = fs.readFileSync('scripts/install-local-supabase.py', 'utf8');
  const imageFallback = fs.readFileSync('scripts/prepare-local-vfs-image.py', 'utf8');
  const rehearsal = fs.readFileSync('scripts/run-deadline-rehearsal.mjs', 'utf8');

  assert.match(config, /major_version\s*=\s*17/);
  assert.match(runtime, /supabase\/postgres:17\.12\.0\.009/);
  assert.match(installer, /VERSION\s*=\s*"3\.7\.0"/);
  assert.match(imageFallback, /supabase\/postgres:17\.12\.0\.009/);
  assert.ok(rehearsal.includes("if (!/^17\\./.test(postgresVersion))"));
  assert.match(rehearsal, /\^17\\\./);
  assert.doesNotMatch(imageFallback, /15\.8\.1\.085/);
});

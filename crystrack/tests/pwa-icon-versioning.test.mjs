import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('desktop and installed-app icons use versioned Arctic assets', () => {
  const manifest = fs.readFileSync('src/app/manifest.ts', 'utf8');
  const layout = fs.readFileSync('src/app/layout.tsx', 'utf8');
  const worker = fs.readFileSync('public/sw.js', 'utf8');

  assert.match(manifest, /arctic-icon-192-v2\.png/);
  assert.match(manifest, /arctic-icon-512-v2\.png/);
  assert.doesNotMatch(manifest, /\/icons\/icon-(?:192|512)\.png/);
  assert.match(layout, /manifest\.webmanifest\?v=2/);
  assert.match(layout, /ct-emblem\.webp\?v=2/);
  assert.match(layout, /arctic-icon-192-v2\.png/);
  assert.match(worker, /const VERSION = 'v5'/);
});

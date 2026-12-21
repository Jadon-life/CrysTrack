import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('PWA desktop, browser and notification icons use only versioned Arctic PNG assets', () => {
  const manifest = fs.readFileSync('src/app/manifest.ts', 'utf8');
  const layout = fs.readFileSync('src/app/layout.tsx', 'utf8');
  const worker = fs.readFileSync('public/sw.js', 'utf8');

  assert.match(manifest, /id: '\/'/);
  assert.match(manifest, /scope: '\/'/);
  assert.match(manifest, /arctic-icon-192-v3\.png/);
  assert.match(manifest, /arctic-icon-512-v3\.png/);
  assert.match(manifest, /purpose: 'any'/);
  assert.doesNotMatch(manifest, /\/icons\/icon-(?:192|512)\.png|arctic-icon-.*-v2\.png/);

  assert.match(layout, /manifest\.webmanifest\?v=3/);
  assert.match(layout, /arctic-icon-192-v3\.png/);
  assert.match(layout, /arctic-icon-512-v3\.png/);
  assert.doesNotMatch(layout, /ct-emblem\.webp\?v=|arctic-icon-.*-v2\.png/);

  assert.match(worker, /const VERSION = 'v6'/);
  assert.match(worker, /icon: '\/icons\/arctic-icon-192-v3\.png'/);
  assert.doesNotMatch(worker, /\/icons\/icon-192\.png|arctic-icon-.*-v2\.png/);

  assert.equal(fs.existsSync('public/icons/icon-192.png'), false);
  assert.equal(fs.existsSync('public/icons/icon-512.png'), false);
  assert.equal(fs.existsSync('public/icons/arctic-icon-192-v3.png'), true);
  assert.equal(fs.existsSync('public/icons/arctic-icon-512-v3.png'), true);
});

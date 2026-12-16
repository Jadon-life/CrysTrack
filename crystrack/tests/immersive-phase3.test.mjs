import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd(); const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('prototype environment is aurora scene with guarded Three.js', () => {
  const renderer = read('src/components/layout/environment-background.tsx');
  assert.match(renderer, /AuroraScene/);
  assert.match(renderer, /ssr: false/);
  assert.doesNotMatch(renderer, /<video|youtube\.com\/iframe_api|new Image\(/);
});

test('authenticated layout mounts Arctic shell with the required opening reveal', () => {
  const layout = read('src/components/layout/app-layout.tsx');
  assert.match(layout, /<EnvironmentBackground \/>/); // auth pages only
  assert.match(layout, /<ArcticShell>/);
  assert.doesNotMatch(layout, /<TopNavigation/);
  // The old immersive ceremony stays retired; the Arctic v2 opening reveal
  // (prompt section 3) is required and mounted once by the shell.
  assert.doesNotMatch(layout, /ImmersiveCeremony|immersive-ceremony/);
  const shell = read('src/components/layout/arctic-shell.tsx');
  assert.match(shell, /<ArcticIntro contentRef=\{contentRef\} markRef=\{markRef\}/);
  const intro = read('src/components/layout/arctic-intro.tsx');
  assert.match(intro, /delay: 0\.28/); // ~280ms hold
  assert.match(intro, /duration: 0\.92, ease: 'power3\.inOut'/); // diagonal move
  assert.match(intro, /duration: 0\.92, ease: 'power2\.inOut'/); // circular aperture
  assert.match(intro, /prefers-reduced-motion: reduce/);
  assert.match(intro, /ct-emblem\.webp/); // same mark as header/favicon
});

test('settings compatibility shim stays non-rendering', () => {
  const toggle = read('src/components/settings/immersive-intro-toggle.tsx');
  assert.match(toggle, /return null/);
  assert.doesNotMatch(toggle, /Preview|previewImmersiveCeremony|setImmersiveIntrosEnabled/);
});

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
  assert.match(layout, /function AuthEnvironment/);
  assert.ok(layout.includes('/arctic/forest.webp'));
  assert.doesNotMatch(layout, /EnvironmentBackground/);
  assert.match(layout, /<ArcticShell>/);
  assert.doesNotMatch(layout, /<TopNavigation/);
  // The old immersive ceremony stays retired; the Arctic v2 opening reveal
  // (prompt section 3) is required and mounted once by the shell.
  assert.doesNotMatch(layout, /ImmersiveCeremony|immersive-ceremony/);
  const shell = read('src/components/layout/arctic-shell.tsx');
  assert.match(shell, /<ArcticIntro contentRef=\{contentRef\} markRef=\{markRef\}/);
  const intro = read('src/components/layout/arctic-intro.tsx');
  const timing = ['HOLD_MS', 'TRAVEL_MS', 'APERTURE_OFFSET_MS'].map(name =>
    Number(intro.match(new RegExp(`const ${name} = (\\d+);`))?.[1]));
  assert.ok(timing.every(value => value > 0));
  assert.equal(timing.reduce((total, value) => total + value, 0), 2400);
  assert.match(intro, /easeInOut\(elapsed \/ TRAVEL_MS, 4\)/); // power3.inOut
  assert.match(intro, /easeInOut\(\(elapsed - APERTURE_OFFSET_MS\) \/ TRAVEL_MS, 3\)/); // power2.inOut
  assert.match(intro, /prefers-reduced-motion: reduce/);
  assert.match(intro, /ct-emblem\.webp/); // same mark as header/favicon
});

test('settings compatibility shim stays non-rendering', () => {
  const toggle = read('src/components/settings/immersive-intro-toggle.tsx');
  assert.match(toggle, /return null/);
  assert.doesNotMatch(toggle, /Preview|previewImmersiveCeremony|setImmersiveIntrosEnabled/);
});

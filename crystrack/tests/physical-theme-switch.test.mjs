import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (path) => fs.readFileSync(path, 'utf8');

test('theme rocker is actual Three.js geometry with visible physical depth', () => {
  const component = read('src/components/navigation/physical-theme-switch.tsx');
  const scene = read('src/lib/three-rocker.ts');
  assert.match(component, /theme\.background/);
  assert.match(component, /theme\.border/);
  assert.match(component, /theme\.primary/);
  assert.match(component, /<Sun className=/);
  assert.match(component, /<Moon className=/);
  assert.doesNotMatch(component, />ON</);
  assert.doesNotMatch(component, />OFF</);
  assert.match(scene, /face = capsule\(2\.79, \.72, \.245/);
  assert.match(scene, /target = light \? -\.255 : \.255/);
  assert.match(scene, /new THREE\.CylinderGeometry/);
  assert.match(scene, /new THREE\.TorusGeometry/);
  assert.match(scene, /new THREE\.MeshPhysicalMaterial/);
  assert.match(scene, /new THREE\.WebGLRenderer/);
  assert.doesNotMatch(scene, /fillText\('ON'/);
  assert.doesNotMatch(scene, /fillText\('OFF'/);
});

test('3D hardware uses the exact Arctic Ice palette', () => {
  const scene = read('src/lib/three-rocker.ts');
  const css = read('src/app/premium-controls.css');
  assert.match(scene, /applyPalette\(palette: RockerPalette/);
  for (const hex of ['0x0B2A3D','0x104E6F','0x1E7EA0','0x4DB6D6','0xA9E4F7','0xE6F8FF']) {
    assert.match(scene, new RegExp(hex));
  }
  assert.match(css, /background: #104E6F/);
  assert.match(css, /border: 1px solid #4DB6D6/);
  assert.match(css, /color: var\(--theme-primary\)/);
});
test('Arctic Dark is the sole theme: no Adaptive/Sunset/Light switch in the visible app', () => {
  const scene = read('src/lib/three-rocker.ts');
  assert.match(scene, /powerPreference: 'low-power'/);
  assert.doesNotMatch(scene, /setAnimationLoop/);
  assert.match(scene, /renderer\.dispose\(\)/);
  // Prompt v2 section 2: Sunset/Light removed from header and Settings;
  // a saved alternate preference is normalized to Arctic Dark.
  const settings = read('src/app/settings/page.tsx');
  assert.match(settings, /Arctic Dark is the CrysTrack theme\./);
  assert.doesNotMatch(settings, /id: 'adaptive', label: 'Adaptive'/);
  assert.doesNotMatch(settings, /label: '(Sunset|Light)'/);
  const shell = read('src/components/layout/arctic-shell.tsx');
  const layout = read('src/components/layout/app-layout.tsx');
  assert.doesNotMatch(shell + layout, /PhysicalThemeSwitch|physical-theme-switch/);
  const provider = read('src/components/layout/theme-provider.tsx');
  assert.match(provider, /getThemeForPhase\('night', 'dark', 'arctic'\)/);
  assert.match(provider, /Arctic Dark sole theme: saved alternate preference normalized/);
});

test('Three.js rocker announces its dynamic guidance with supported ARIA descriptions', () => {
 const component = read('src/components/navigation/physical-theme-switch.tsx');
 assert.match(component, /aria-describedby=\{descriptionId\}/);
 assert.match(component, /const descriptionId = useId\(\)/);
 assert.match(component, /<span id=\{descriptionId\} className="sr-only">/);
 assert.match(component, /Adaptive remains in Settings, Appearance/);
 assert.doesNotMatch(component, /aria-description=/);
});

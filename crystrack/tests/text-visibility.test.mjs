import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (name) => fs.readFileSync(name, 'utf8');

test('CSS cascade: text visibility over glass, prototype next, Arctic v2 last', () => {
  const layout = read('src/app/layout.tsx');
  const imports = [...layout.matchAll(/import '\.\/([\w-]+)\.css';/g)].map((m) => m[1]);
  assert.ok(imports.indexOf('text-visibility') > imports.indexOf('premium-glass-refinement'));
  assert.deepEqual(imports.slice(-5), ['text-visibility', 'prototype-redesign', 'arctic-v2', 'dump-review', 'auth-arctic']);
  // Arctic remains the global design authority; the final files are scoped overlays.
  const review = read('src/app/dump-review.css');
  assert.match(review, /\.dump-review-dialog\s*\{/);
  const auth = read('src/app/auth-arctic.css');
  assert.match(auth, /\.auth-environment/);
});

test('visibility layer floors contrast, size and wrapping', () => {
  const css = read('src/app/text-visibility.css');
  assert.match(css, /--theme-text-muted: #A9E4F7/);
  assert.match(css, /\.text-white\\\/40[^{]*\{[^}]*rgba\(255, 255, 255, 0\.92\)/s);
  assert.match(css, /placeholder[^{]*\{[^}]*0\.78/s);
  assert.match(css, /\.text-\\\[10px\\\][^{]*\{[^}]*font-size: 12px/s);
  assert.match(css, /:where\(\.arctic-form-dialog, \.dump-review-dialog\) :is\(\.truncate,[^{]*\{[^}]*white-space: normal/s);
  assert.doesNotMatch(css, /^\.truncate\s*[,\{]/m);
  assert.match(css, /environment-background__readability/);
});

test('no page/component fades whole text cards below readable opacity', () => {
  const roots = ['src/app', 'src/components'];
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.tsx')) {
        const src = read(full);
        for (const m of src.matchAll(/opacity-(35|40|50|55)\b/g)) {
          // disabled-state opacity is floored by the visibility layer
          const before = src.slice(Math.max(0, m.index - 60), m.index);
          if (!/disabled:|cursor-wait/.test(before)) offenders.push(`${full}: ${m[0]}`);
        }
      }
    }
  };
  roots.forEach(walk);
  assert.deepEqual(offenders, []);
});

test('theme muted text and glass tint stay readable in every phase', () => {
  const theme = read('src/lib/theme.ts');
  for (const m of theme.matchAll(/textMuted: '(#[0-9a-fA-F]{6})'/g)) {
    assert.ok(['#a9e4f7', '#104e6f', '#f5c7b0', '#e7b79f'].includes(m[1].toLowerCase()), m[1]); // Arctic dark/light muted + Sunset muted
  }
  for (const m of theme.matchAll(/glassTint: 'rgba\([\d, ]+, ([\d.]+)\)'/g)) {
    assert.ok(Number(m[1]) >= 0.8, m[0]);
  }
});

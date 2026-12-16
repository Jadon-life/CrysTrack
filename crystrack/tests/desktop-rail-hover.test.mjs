import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('desktop navigation expands on pointer hover without being pinned open by mouse focus', () => {
  const css = fs.readFileSync('src/app/arctic-v2.css', 'utf8');
  const railExpansion = css.match(/\.arctic-rail:is\([^}]+\)/g) ?? [];
  assert.equal(railExpansion.length, 3, 'rail width, labels and selection use the same expansion state');
  for (const rule of railExpansion) {
    assert.match(rule, /:hover/);
    assert.match(rule, /:has\(a:focus-visible\)/, 'keyboard focus still reveals the labels');
    assert.doesNotMatch(rule, /:focus-within/, 'mouse click focus must not keep the rail expanded');
  }
});

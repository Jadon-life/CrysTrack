import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = name => fs.readFileSync(name, 'utf8');

test('login, signup and recovery use the approved Arctic CrysTrack identity', () => {
  const auth = read('src/app/auth/page.tsx');
  const reset = read('src/app/auth/reset-password/page.tsx');
  const brand = read('src/components/auth/auth-brand.tsx');
  const layout = read('src/components/layout/app-layout.tsx');
  const styles = read('src/app/auth-arctic.css');
  const rootLayout = read('src/app/layout.tsx');

  assert.match(brand, /\/arctic\/ct-emblem\.webp/);
  assert.match(auth, /AuthBrand/);
  assert.match(reset, /AuthBrand/);
  assert.doesNotMatch(auth, /Diamond/);
  assert.doesNotMatch(auth, /#4DB6D6|#A9E4F7|#1E7EA0|#104E6F/);
  assert.doesNotMatch(reset, /#4DB6D6|#A9E4F7|#1E7EA0|#104E6F/);
  assert.match(layout, /src="\/arctic\/forest\.webp"/);
  assert.match(layout, /className="auth-environment__image"/);
  assert.match(layout, /unoptimized/);
  assert.match(layout, /isAuthPage/);
  assert.doesNotMatch(layout, /EnvironmentBackground/);
  assert.match(styles, /\.auth-environment__image/);
  // Auth owns its glass surface, independent of legacy shared-card styles.
  assert.match(auth, /<AuthPanel\b/);
  assert.match(reset, /<AuthPanel\b/);
  const panel = read('src/components/auth/auth-panel.tsx');
  assert.match(panel, /auth-card/);
  assert.match(panel, /backdropFilter: 'blur\(28px\) saturate\(1\.12\)'/);
  assert.match(panel, /WebkitBackdropFilter: 'blur\(28px\) saturate\(1\.12\)'/);
  assert.doesNotMatch(auth, /<GlassCard\b/);
  assert.doesNotMatch(reset, /<GlassCard\b/);
  const cardRule = styles.match(/\.auth-environment \.auth-card\s*\{([^}]+)\}/)?.[1];
  assert.ok(cardRule, 'Scoped auth card rule must exist');
  assert.match(cardRule, /backdrop-filter: blur\(28px\) saturate\(1\.12\)/);
  assert.match(cardRule, /background:\s*rgba\(/);
  assert.match(styles, /\.auth-input:focus/);
  assert.match(styles, /\.auth-submit:hover/);
  assert.match(rootLayout, /import '\.\/auth-arctic\.css';/);
});

test('auth presentation changes preserve the real sign-in and recovery calls', () => {
  const auth = read('src/app/auth/page.tsx');
  const reset = read('src/app/auth/reset-password/page.tsx');
  assert.match(auth, /supabase\.auth\.signInWithPassword/);
  assert.match(auth, /supabase\.auth\.signUp/);
  assert.match(auth, /supabase\.auth\.resetPasswordForEmail/);
  assert.match(auth, /supabase\.auth\.resend/);
  assert.match(reset, /supabase\.auth\.getUser\(\)/);
  assert.match(reset, /supabase\.auth\.updateUser\(\{ password \}\)/);
  assert.match(reset, /supabase\.auth\.signOut\(\)/);
  assert.match(reset, /password !== confirm/);
  assert.match(auth, /if \(isRestrictedPreview\(\)\)/);
  assert.match(reset, /if \(isRestrictedPreview\(\)\)/);
});

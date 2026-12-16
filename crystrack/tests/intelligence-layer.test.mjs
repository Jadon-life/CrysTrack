import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const read = (relative) => readFileSync(join(root, relative), 'utf8');

test('AI page redirects to Today; approved design has no standalone AI dashboard', () => {
  const nav = read('src/components/navigation/nav-items.tsx');
  assert.equal(nav.includes("href: '/ai'"), false);
  assert.equal(nav.includes("href: '/insights'"), false);
  assert.match(read('src/app/ai/page.tsx'), /redirect\('\/'\)/);
  assert.doesNotMatch(read('src/app/page.tsx'), /<DomainInsightCard/);
  assert.ok(existsSync(join(root, 'src/app/api/ai/domain/[domain]/route.ts')));
});

test('goal check-ins use database-backed occurrence keys', () => {
  const route = read('src/app/api/goals/[id]/checkins/route.ts');
  const migration = read('src/db/migrations/0005_intelligence_layer.sql');
  assert.match(route, /goalCheckinWindow/);
  assert.match(route, /occurrence_key: window\.occurrenceKey/);
  assert.match(route, /error\?\.code === '23505'/);
  assert.match(migration, /goal_checkins_occurrence_unique/);
  assert.match(migration, /WHERE occurrence_key IS NOT NULL/);
});

test('daily specific and weekly occurrence logic is explicit', () => {
  const helper = read('src/lib/goals/checkin-occurrence.ts');
  assert.match(helper, /daily:\$\{dateKey\}/);
  assert.match(helper, /specific:\$\{dateKey\}/);
  assert.match(helper, /weekly:\$\{startDate\}/);
  assert.match(helper, /periodEnd >= today/);
});

test('Telegram success follows verified database persistence', () => {
  const webhook = read('src/app/api/telegram/webhook/route.ts');
  assert.match(webhook, /admin\.rpc\('link_telegram_connection'/);
  const persistIndex = webhook.indexOf("admin.rpc('link_telegram_connection'");
  const successIndex = webhook.indexOf('Telegram is now connected to CrysTrack reminders');
  assert.ok(persistIndex >= 0 && successIndex > persistIndex);
  const migration = read('src/db/migrations/0005_intelligence_layer.sql');
  assert.match(migration, /DELETE FROM telegram_connections[\s\S]*chat_id = p_chat_id/);
});

test('AI chat is read only and conversations are user scoped', () => {
  const chat = read('src/app/api/ai/chat/route.ts');
  const ai = read('src/lib/ai/intelligence.ts');
  assert.match(ai, /READ ONLY/);
  assert.match(chat, /\.eq\('user_id', user\.id\)/);
  assert.doesNotMatch(chat, /\.from\('(recurring_tasks|goals|assignments|money_entries)'\)\s*\.update/);
  assert.ok(existsSync(join(root, 'src/app/ai/page.tsx')));
});

test('AI provider requests restricted OpenRouter routing without asserting retention guarantees', () => {
  const ai = read('src/lib/ai/intelligence.ts');
  const transport = read('src/lib/ai/provider.ts');
  assert.match(transport, /openrouter\.ai\/api\/v1\/chat\/completions/);
  assert.match(ai, /OPENROUTER_FREE_MODEL/);
  assert.match(transport, /OPENROUTER_FREE_MODEL = 'openrouter\/free'/);
  assert.doesNotMatch(transport, /\bzdr:\s*true/);
  assert.match(transport, /data_collection:\s*'deny'/);
  assert.match(transport, /require_parameters:\s*true/);
  assert.match(transport, /allow_fallbacks:\s*true/);
  assert.match(ai, /reasoning:\s*\{/);
  assert.match(ai, /effort:\s*'low'/);
  assert.match(ai, /exclude:\s*true/);
  assert.match(ai, /model:\s*intelligenceChatModel\(\)/);
  assert.match(ai, /model:\s*intelligenceAnalysisModel\(\)/);
  assert.doesNotMatch(ai, /\bmodels:/);
  assert.doesNotMatch(ai, /openai\/gpt-oss-20b/);
  assert.doesNotMatch(ai, /api\.openai\.com|anthropic|gemini/i);
});

test('Wealth AI context excludes identity and sensitive private fields', () => {
  const context = read('src/lib/ai/context.ts');
  assert.match(context, /ledger_rows_processed/);
  assert.match(context, /recent_transactions/);
  assert.match(context, /transaction notes and debt counterparties are excluded/);
  assert.doesNotMatch(context, /select\([^)]*email/);
  assert.doesNotMatch(context, /select\([^)]*counterparty/);
});

test('domain AI is separate from main page loading', () => {
  const component = read('src/components/ai/domain-insight-card.tsx');
  assert.match(component, /useEffect/);
  assert.match(component, /\/api\/ai\/domain\/\$\{domain\}/);
  assert.match(component, /reuses unchanged analysis/);
});
test('paid AI rate-limit messaging does not describe the model as free', () => {
  const chat = read('src/app/api/ai/chat/route.ts');
  assert.doesNotMatch(chat, /free AI quota/i);
  assert.match(read('src/lib/ai/privacy-server.ts'), /CrysTrack AI is temporarily busy/);
});

test('domain insights require observations and cached insights are revalidated', () => {
  const ai = read('src/lib/ai/intelligence.ts');
  const route = read('src/app/api/ai/domain/[domain]/route.ts');

  assert.match(
    ai,
    /observations:\s*z\.array\([^;]+\.min\(1\)\.max\(5\)/,
  );

  assert.match(
    ai,
    /minItems:\s*1/,
  );

  assert.match(
    ai,
    /maxItems:\s*5/,
  );

  assert.match(
    ai,
    /Never return an empty observations array/,
  );

  assert.match(
    ai,
    /at least one observation must directly interpret today's deterministic routine state/,
  );

  assert.match(
    route,
    /DomainInsightSchema/,
  );

  assert.match(
    route,
    /function validatedInsight/,
  );

  assert.match(
    route,
    /DomainInsightSchema\.safeParse/,
  );

  assert.match(
    route,
    /sameFingerprintInsight/,
  );

  assert.match(
    route,
    /latestInsight/,
  );
});

test('routine guidance is optional and never presented as a best move', () => {
  const ai = read('src/lib/ai/intelligence.ts');
  const component = read(
    'src/components/ai/domain-insight-card.tsx',
  );
  const route = read(
    'src/app/api/ai/domain/[domain]/route.ts',
  );

  assert.match(
    ai,
    /Actions are optional/,
  );

  assert.match(
    ai,
    /empty actions array/,
  );

  assert.match(
    ai,
    /never restate an obvious current-state fact as an action/,
  );

  assert.match(
    ai,
    /never generate advice merely to fill the actions array/,
  );

  assert.match(
    component,
    /Suggested focus/,
  );

  assert.doesNotMatch(
    component,
    /Best next/,
  );

  assert.match(
    route,
    /DOMAIN_INSIGHT_POLICY_VERSION/,
  );

  assert.match(
    route,
    /policy_version/,
  );
});

test('CI uses supported Node and verified OpenRouter models', () => {
  const ci = read('../.github/workflows/ci.yml');
  const pkg = JSON.parse(read('package.json'));

  assert.match(ci, /node-version:\s*22/);

  assert.match(
    ci,
    /OPENROUTER_CHAT_MODEL:\s*openrouter\/free/,
  );

  assert.match(
    ci,
    /OPENROUTER_ANALYSIS_MODEL:\s*openrouter\/free/,
  );

  assert.doesNotMatch(
    ci,
    /OPENROUTER_(?:CHAT|ANALYSIS)_MODEL:[^\n]*:free/,
  );

  assert.equal(
    pkg.engines?.node,
    '>=22.0.0',
  );
});

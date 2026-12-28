import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { apiWriterInventory } from '../scripts/preview-write-audit.mjs';

// Reviewed 2026-12-28: PATCH tasks/[taskId] and goals/[id] require
// authentication and owner + revision checks in the 0055 routines.
// POST offline/key may create the caller's key. It requires a matching
// authenticated owner header, returns private no-store and grants no direct
// table access. The preview request fence denies all three before dispatch.
// Reviewed 2026-12-27: POST src/app/api/finance/savings/allocate/route.ts is authenticated,
// and its single SECURITY DEFINER RPC verifies auth.uid(), locks the owner's Wealth
// ledger, validates an active owner goal and available unallocated contributions,
// and records idempotent allocation receipts without inserting money_entries.
// Allocation tables have RLS enabled with no client policies or direct grants.
// The generic preview fence blocks this POST in synthetic preview modes.
// Reviewed 2026-12-17: POST src/app/api/dumps/cancel/route.ts (discard pending dump items) is
// authenticated and owner-scoped, and transitions only proposed/needs_review rows to dismissed.
// It does not write to the ledger or correction memory. The generic preview fence
// blocks all non-GET /api requests, including cancellation, in synthetic preview modes.
// Reviewed 2026-12-16: POST src/app/api/dumps/model/rollback/route.ts (ML
// dump-model rollback from the prototype copy) is in the inventory. It
// requires auth, reads/upserts only the caller's own dump_model_state row
// (.eq('user_id', user.id)), and the generic preview fence
// (src/lib/preview/request.ts via src/proxy.ts) blocks every non-GET /api
// request in preview modes, so it carries the same preview risk as the
// other inventoried writers. Do not remove entries to make this pass.
test('writer inventory accounts for every current mutation route and auth callback', () => {
  const expected = JSON.parse(fs.readFileSync('docs/preview-write-inventory.json', 'utf8'));
  assert.deepEqual(apiWriterInventory(), expected, 'New writers need a documented preview-risk review');
});

test('normal production profile API preserves authenticated writes (synthetic mock only)', async () => {
  let writes = 0;
  const row = { user_id: 'synthetic-user', avatar_url: null };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'synthetic-user', user_metadata: {} } } }), updateUser: async () => ({}) },
    from: () => ({ upsert: () => { writes += 1; return { select: () => ({ single: async () => ({ data: row }) }) }; } }),
  };
  const key = '__crystrack_preview_audit_client';
  globalThis[key] = client;
  const old = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'production';
  try {
    const source = fs.readFileSync('src/app/api/profile/route.ts', 'utf8')
      .replace("import { NextResponse } from 'next/server';", 'const NextResponse = { json: (body, init) => Response.json(body, init) };')
      .replace("import { createClient } from '@/lib/supabase/server';", `const createClient = async () => globalThis.${key};`)
      .replace("import { AVATAR_BUCKET } from '@/lib/profile-avatar';", "const AVATAR_BUCKET = 'profile-avatars';");
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
    const { PUT } = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(compiled.outputText));
    const response = await PUT(new Request('http://preview.example.invalid/api/profile', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timezone: 'Africa/Lagos' }),
    }));
    assert.equal(response.status, 200);
    assert.equal(writes, 1, 'The normal production writer is preserved');
  } finally {
    delete globalThis[key];
    if (old === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = old;
  }
});

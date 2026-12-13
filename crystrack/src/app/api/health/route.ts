import { NextResponse } from 'next/server';

// Public, unauthenticated health probe. It must stay cheap and must never
// depend on the caller's session: /diagnostics.html and uptime checks use
// it to prove which subsystem is red when CrysTrack will not open.
// It reports only reachability/timing -- no user data, no secrets.
export const dynamic = 'force-dynamic';

async function probeSupabaseAuth(): Promise<{ ok: boolean; ms: number | null }> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return { ok: false, ms: null };
  const started = Date.now();
  try {
    // Any HTTP answer (even 401 without an apikey) proves the Auth host is
    // reachable from the function region; only a network failure/timeout
    // is red.
    await fetch(`${base.replace(/\/$/, '')}/auth/v1/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
    return { ok: true, ms: Date.now() - started };
  } catch {
    return { ok: false, ms: Date.now() - started };
  }
}

export async function GET() {
  const supabaseAuth = await probeSupabaseAuth();
  const body = {
    ok: supabaseAuth.ok,
    service: 'crystrack',
    region: process.env.VERCEL_REGION ?? 'local',
    environment: process.env.VERCEL_ENV ?? 'development',
    serverTime: new Date().toISOString(),
    checks: {
      app: { ok: true },
      supabaseAuth,
    },
  };
  return NextResponse.json(body, {
    status: body.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}

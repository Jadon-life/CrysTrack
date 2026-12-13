// Client-side API helpers

export async function fetcher(url: string, options?: RequestInit) {
  // Flaky-network rule: no request may hang forever. 20s cap, and one
  // automatic retry for idempotent GETs (a single dropped connection on
  // Nigerian mobile data must not surface as a broken app). Writes are
  // never auto-retried -- they may already have landed server-side.
  const method = (options?.method ?? 'GET').toUpperCase();
  const attempts = method === 'GET' || method === 'HEAD' ? 2 : 1;
  let res: Response | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      res = await fetch(url, {
        ...options,
        signal: options?.signal ?? AbortSignal.timeout(20000),
        headers: {
          'Content-Type': 'application/json',
          ...options?.headers,
        },
      });
      break;
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
  if (!res) throw lastError instanceof Error ? lastError : new Error('Network request failed');
  // UI invalidation is only a fresh read; shard authority stays in source transactions.
  if (typeof window !== 'undefined' && options?.method && !['GET','HEAD'].includes(options.method) && /^\/api\/(tasks|goals|assignments|finance\/entries)(\/|$)/.test(url)) {
    window.dispatchEvent(new Event('crystrack-crystal-updated'));
  }
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function post(url: string, body: unknown) {
  return fetcher(url, { method: 'POST', body: JSON.stringify(body) });
}

export async function patch(url: string, body: unknown) {
  return fetcher(url, { method: 'PATCH', body: JSON.stringify(body) });
}

export async function del(url: string) {
  return fetcher(url, { method: 'DELETE' });
}

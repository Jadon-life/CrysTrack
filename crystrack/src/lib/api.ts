// Client-side API helpers, offline-first.
//
// Reads are network-first with an owner-scoped device cache as a safety
// net; replay-safe writes that fail on connectivity are queued in the
// outbox and confirmed in the background (see lib/offline-first.ts).
// A queued write resolves to `{ queued: true, offline: true }` so the UI
// can update optimistically and move on — never a blocking error.

import { financialFetch, mutationOwner, cacheRead, cachedRead, queueMutation, shouldServeCache } from './offline-first';

export interface QueuedResult {
  queued: true;
  offline: true;
}

export const isQueued = (value: unknown): value is QueuedResult =>
  !!value && typeof value === 'object' && (value as QueuedResult).queued === true;

export async function fetcher(url: string, options?: RequestInit) {
  // Flaky-network rule: no request may hang forever. 8s cap, and one
  // automatic retry for idempotent GETs (a single dropped connection on
  // Nigerian mobile data must not surface as a broken app). Writes are
  // never auto-retried inline -- replay-safe ones go to the outbox with
  // their original idempotency key instead.
  const method = (options?.method ?? 'GET').toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';
  const owner = mutationOwner();
  if (!isRead && /^\/api\/(finance\/(entries|savings\/allocate)|wealth\/(debts|expected))$/.test(url)) {
    const result = await financialFetch(method,url,options ?? {});
    if (result !== undefined) return result;
  }
  const attempts = isRead ? 2 : 1;
  let res: Response | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      res = await fetch(url, {
        ...options,
        signal: options?.signal ?? AbortSignal.timeout(8000),
        headers: {
          'Content-Type': 'application/json',
          ...options?.headers,
          ...(!isRead && owner ? {'X-CrysTrack-Offline-Owner':owner} : {}),
        },
      });
      break;
    } catch (error) {
      lastError = error;
      // A caller-aborted read is not a connectivity failure.
      if (options?.signal?.aborted) throw error;
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }

  if (owner!==mutationOwner() && owner) throw Error('Account changed. Refresh before continuing.');
  if (!res) {
    // Connectivity failure: serve the last good read, or queue the write.
    if (isRead) {
      const cached = await cachedRead(url);
      if (cached !== undefined) return cached;
    } else if (await tryQueue(method, url, options)) {
      return { queued: true, offline: true } satisfies QueuedResult;
    }
    throw lastError instanceof Error ? lastError : new Error('Network request failed');
  }

  // UI invalidation is only a fresh read; shard authority stays in source transactions.
  if (typeof window !== 'undefined' && !isRead && /^\/api\/(tasks|goals|assignments|finance\/entries)(\/|$)/.test(url)) {
    window.dispatchEvent(new Event('crystrack-crystal-updated'));
  }
  if (!res.ok) {
    if (shouldServeCache(res.status)) {
      if (isRead) {
        const cached = await cachedRead(url);
        if (cached !== undefined) return cached;
      } else if (await tryQueue(method, url, options)) {
        return { queued: true, offline: true } satisfies QueuedResult;
      }
    }
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }
  const data = await res.json();
  if (owner && owner!==mutationOwner()) throw Error('Account changed.');
  if (isRead && owner) void cacheRead(url, data);
  return data;
}

async function tryQueue(method: string, url: string, options?: RequestInit): Promise<boolean> {
  if (typeof options?.body !== 'string') return false;
  let body: unknown;
  try {
    body = JSON.parse(options.body);
  } catch {
    return false;
  }
  return queueMutation(method, url, body);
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

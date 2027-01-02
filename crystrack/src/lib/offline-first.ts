'use client';

/**
 * Offline-first sync engine (always on, no opt-in, no blocking UI).
 *
 * Design invariants:
 * - The network is tried first. Local data is only a safety net, never a
 *   gate: nothing here probes the server on load, and no failure here can
 *   stop the app from opening or being used.
 * - Reads: successful GET responses are kept in an owner-scoped IndexedDB
 *   read cache and served only when the network fails (offline / timeout /
 *   5xx). Auth failures (401/403) never serve cached data.
 * - Writes: only replay-safe mutations enter the outbox — ones carrying a
 *   client idempotency key the server dedupes on (routine outcomes,
 *   finance entries, dumps) or revision-guarded desired-state writes.
 *   Anything else fails exactly as it did before, so a replay can never
 *   double-count money, tasks, or rewards.
 * - Owner isolation: every cache/outbox record is keyed by owner id.
 *   Sign-out locks pending data. Only explicit device clearing removes it.
 * - An entry that may already have reached the server ("attempted") is
 *   immutable: its idempotency key and body never change, so a retry is
 *   the same request, not a second one. Unsent routine changes coalesce
 *   to the latest desired status under the original key/revision.
 * - Sync is automatic: on enqueue, reconnect, tab focus/visibility, a
 *   slow timer, service-worker Background Sync where available, and SW
 *   messages. Failures back off quietly; the UI only ever shows a small
 *   "saved on this device" pill while something is pending.
 */

import { sealOffline, unsealOffline, sameStoredOfflineValue, type OfflineEnvelope } from './offline-seal';
import { isRestrictedPreview } from './preview/mode';

export type OutboxKind = 'finance-submit' | 'routine-outcome' | 'finance-entry' | 'dump' | 'class-attendance';

export interface OutboxEntry {
  /** Stable local id (also the dedupe identity for coalescing). */
  id: string;
  owner: string;
  kind: OutboxKind;
  method: 'POST' | 'PATCH';
  url: string;
  body: Record<string, unknown>;
  /** Entries with the same coalesceKey merge while still unsent. */
  coalesceKey: string | null;
  createdAt: number;
  attempts: number;
  /** True once a send may have reached the server. Immutable after this. */
  attempted: boolean;
  nextAttemptAt: number;
  failure?: 'uncertain' | 'rejected' | 'conflict';
}

export interface ReadCacheRecord {
  key: string;
  owner: string;
  url: string;
  data: unknown;
  savedAt: number;
}

export const OUTBOX_LIMIT = 200;
export const READ_CACHE_LIMIT = 120;
export const READ_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DB_NAME = 'crystrack-offline-first-v1';
const SYNC_LOCK = 'crystrack-offline-first-sync';
const LAST_SYNC_KEY = 'crystrack-offline-last-sync';
export const OUTBOX_SIGNAL_KEY = 'crystrack-outbox-change';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOME_RE = /^\/api\/tasks\/([0-9a-f-]{36})\/occurrences\/(\d{4}-\d{2}-\d{2})\/(toggle|skip)$/i;

/**
 * Decide whether a mutation is safe to queue and replay. Returns null for
 * anything that must stay online-only. This allowlist is the double-count
 * guard: every entry must carry a server-deduped idempotency key.
 */
export function classifyMutation(
  method: string,
  url: string,
  body: unknown,
): { kind: OutboxKind; coalesceKey: string | null } | null {

  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const path = url.split('?')[0];

  if ((method==='POST' && path==='/api/finance/savings/allocate') ||
      (['POST','PATCH'].includes(method) && ['/api/wealth/debts','/api/wealth/expected'].includes(path))) {
    return typeof record.requestId==='string' && UUID_RE.test(record.requestId)
      ? {kind:'finance-submit',coalesceKey:null} : null;
  }
  if (method.toUpperCase() !== 'POST') return null;
  const outcome = OUTCOME_RE.exec(path);
  if (outcome) {
    const desired = record.desiredStatus;
    if (
      (desired === 'pending' || desired === 'completed' || desired === 'skipped') &&
      typeof record.requestId === 'string' && UUID_RE.test(record.requestId) &&
      typeof record.expectedRevision === 'number' &&
      Number.isInteger(record.expectedRevision) && record.expectedRevision > 0
    ) {
      return { kind: 'routine-outcome', coalesceKey: `outcome:${outcome[1].toLowerCase()}:${outcome[2]}` };
    }
    return null;
  }
  if (path === '/api/finance/entries') {
    if (typeof record.requestId === 'string' && UUID_RE.test(record.requestId)) {
      return { kind: 'finance-entry', coalesceKey: null };
    }
    return null;
  }
  if (path === '/api/dumps') {
    if (typeof record.idempotencyKey === 'string' && UUID_RE.test(record.idempotencyKey) &&
        typeof record.text === 'string' && record.text.trim()) {
      return { kind: 'dump', coalesceKey: null };
    }
    return null;
  }
  if (path === '/api/attendance' &&
      typeof record.requestId === 'string' && UUID_RE.test(record.requestId) &&
      typeof record.timetableId === 'string' && UUID_RE.test(record.timetableId) &&
      typeof record.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.day) &&
      typeof record.attended === 'boolean' && typeof record.revision === 'number' &&
      Number.isInteger(record.revision) && record.revision >= 0) {
    return { kind: 'class-attendance', coalesceKey: null };
  }
  return null;
}

/** GETs worth keeping for offline reading. Never auth/health/ai streams. */
export function isCacheableRead(url: string): boolean {
  const path = url.split('?')[0];
  if (!path.startsWith('/api/')) return false;
  if (path.startsWith('/api/offline/') || path.startsWith('/api/auth') || path === '/api/health') return false;
  if (path.startsWith('/api/ai')) return false;
  // Review proposals are actionable and can be cancelled in another session.
  // Never re-offer a dismissed item from a stale offline read cache.
  if (path === '/api/dumps') return false;
  if (path.startsWith('/api/push') || path.startsWith('/api/telegram')) return false;
  // WhatsApp digest/listener-token metadata and CSV export/context are
  // no-store endpoints: never persist them in the device read cache.
  if (path.startsWith('/api/whatsapp')) return false;
  if (path.startsWith('/api/wealth/csv')) return false;
  if (path.startsWith('/api/account/export')) return false;
  return true;
}

/** Serve the read cache only for connectivity failures, never auth errors. */
export function shouldServeCache(status: number | null): boolean {
  return status === null || status === 408 || status === 429 || status >= 500;
}

export function backoffMs(attempts: number, random = Math.random): number {
  const base = Math.min(5 * 60_000, 2_000 * 2 ** Math.min(attempts, 8));
  return Math.round(base * (0.75 + random() * 0.5));
}

/**
 * Merge a new unsent routine change into an existing unsent entry: keep
 * the original requestId + expectedRevision (the server has seen neither),
 * take the latest desired status and matching action URL.
 */
export function coalesceEntry(existing: OutboxEntry, next: OutboxEntry): OutboxEntry {
  if (existing.attempted || !existing.coalesceKey || existing.coalesceKey !== next.coalesceKey) {
    return next;
  }
  return {
    ...existing,
    url: next.url,
    body: { ...existing.body, desiredStatus: next.body.desiredStatus },
  };
}

/**
 * Overlay pending routine outcomes onto a cached /api/tasks response so
 * the device view matches what the user already did, without inventing
 * server state (revision/streak/rewards stay exactly as cached).
 */
export function overlayPendingOutcomes(data: unknown, entries: OutboxEntry[], day?: string | null): unknown {
  if (!Array.isArray(data)) return data;
  const pending = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind !== 'routine-outcome') continue;
    const match = OUTCOME_RE.exec(entry.url.split('?')[0]);
    const desired = entry.body.desiredStatus;
    if (match && typeof desired === 'string' && (!day || match[2] === day)) pending.set(match[1].toLowerCase(), desired);
  }
  if (!pending.size) return data;
  return data.map((task) => {
    if (!task || typeof task !== 'object') return task;
    const id = String((task as Record<string, unknown>).id ?? '').toLowerCase();
    const desired = pending.get(id);
    return desired ? { ...(task as Record<string, unknown>), today_status: desired } : task;
  });
}

export function validEntry(value: unknown, owner: string): value is OutboxEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as OutboxEntry;
  return (
    typeof e.id === 'string' && e.owner === owner &&
    (e.kind === 'finance-submit' || e.kind === 'routine-outcome' || e.kind === 'finance-entry' || e.kind === 'dump' || e.kind === 'class-attendance') &&
    (e.method === 'POST' || e.method === 'PATCH') && typeof e.url === 'string' && e.url.startsWith('/api/') &&
    !!e.body && typeof e.body === 'object' && !Array.isArray(e.body) &&
    typeof e.createdAt === 'number' && typeof e.attempts === 'number' &&
    typeof e.attempted === 'boolean' && typeof e.nextAttemptAt === 'number' &&
    classifyMutation(e.method, e.url, e.body)?.kind === e.kind
  );
}

/* ------------------------------------------------------------------ */
/* IndexedDB storage                                                   */
/* ------------------------------------------------------------------ */

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('reads')) db.createObjectStore('reads', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Device storage unavailable'));
    request.onblocked = () => reject(new Error('Device storage blocked'));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = openDb().catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

function tx<T>(store: string, write: boolean, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(store, write ? 'readwrite' : 'readonly');
        let result: T;
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = transaction.onabort = () =>
          reject(transaction.error ?? new Error('Device storage failed'));
        const request = work(transaction.objectStore(store));
        if (request) request.onsuccess = () => { result = request.result; };
      }),
  );
}

const storageAvailable = () =>
  typeof window !== 'undefined' && typeof indexedDB !== 'undefined' && !isRestrictedPreview();

/* ------------------------------------------------------------------ */
/* Owner + lifecycle                                                   */
/* ------------------------------------------------------------------ */

let currentOwner: string | null = null;
let started = false;
let syncing: Promise<void> | null = null;
let retryTimer: number | null = null;

export function offlineOwner(): string | null {
  return currentOwner;
}

function emit(name: string, detail?: Record<string, unknown>) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }
}

async function pendingEntries(owner: string): Promise<OutboxEntry[]> {
  const key = requireKey(owner);
  const all = await tx<StoredEntry[]>('outbox',false,s=>s.getAll());
  const entries=await Promise.all(all.filter(row=>row.owner===owner && row.envelope).map(async row=>{
    const entry=await unsealOffline<OutboxEntry>(key,owner,'outbox',row.id,row.envelope);
    if (!validEntry(entry,owner) || entry.id!==row.id) throw Error('Capture integrity check failed.');
    return entry;
  }));
  if (key!==activeKey) throw Error('Account changed.');
  return entries.sort((a,b)=>a.createdAt-b.createdAt);
}

export async function pendingClassAttendance(day: string) {
  const owner = currentOwner;
  if (!owner || !storageAvailable()) return [];
  const entries = await pendingEntries(owner).catch(() => []);
  if (currentOwner !== owner) return [];
  return entries.filter(entry => entry.kind === 'class-attendance' && entry.body.day === day).map(entry => entry.body);
}

export async function pendingCount(): Promise<number> {
  const { pending, failed } = await outboxStatus();
  return pending + failed;
}

export async function outboxStatus() {
  const owner = currentOwner;
  if (!storageAvailable() || !owner) return { pending: 0, failed: 0 };
  try {
    const entries = await pendingEntries(owner);
    if (currentOwner !== owner) return { pending: 0, failed: 0 };
    const failed = entries.filter(isFailedCapture).length;
    return { pending: entries.length - failed, failed };
  } catch {
    return { pending: 0, failed: 1 };
  }
}

export async function failedCaptures() {
  const owner = currentOwner;
  if (!owner || !storageAvailable()) return [];
  const entries = await pendingEntries(owner);
  return currentOwner === owner ? entries.filter(isFailedCapture) : [];
}

function isFailedCapture(entry: OutboxEntry) {
  return Boolean(entry.failure) && (entry.kind === 'finance-entry' || entry.kind === 'finance-submit' || entry.kind === 'dump');
}

/** Compare the displayed version and update it in one IndexedDB transaction. */
export async function resolveFailedCapture(displayed: OutboxEntry, action: 'retry' | 'dismiss') {
  const owner = currentOwner;
  if (!owner || !storageAvailable() || owner !== displayed.owner) throw new Error('Your offline workspace changed.');
  const before=await tx<StoredEntry>('outbox',false,s=>s.get(displayed.id));
  if(!before || before.owner!==owner) throw Error('Capture is no longer available.');
  const entry=await unsealOffline<OutboxEntry>(requireKey(owner),owner,'outbox',before.id,before.envelope);
  if(!isFailedCapture(entry) || !sameStoredOfflineValue(entry,displayed)) throw Error('Capture changed. Review it again.');
  const after=action==='retry' ? await encodeEntry({...entry,nextAttemptAt:0,failure:undefined}) : undefined;
  await replaceStored(before,after);
  await publishPending();
  if (action === 'retry') {
    scheduleRetry(3_000);
    void syncOutbox();
  }
}

async function publishPending() {
  emit('crystrack-outbox-changed', await outboxStatus());
  try { localStorage.setItem(OUTBOX_SIGNAL_KEY, crypto.randomUUID()); } catch { /* storage events are optional */ }
}


async function clearShellCaches(): Promise<void> {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'crystrack-clear-shell' });
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('crystrack-shell-')).map((k) => window.caches.delete(k)));
    }
  } catch { /* ignore */ }
}

// Clear is the only destructive action. Count and delete within the same
// transaction so a second tab cannot add an unseen capture to the deletion.
export async function clearDeviceData(owner:string, expectedCount:number):Promise<void> {
  const key=requireKey(owner);
  const database=await db();
  await new Promise<void>((resolve,reject)=>{
    const transaction=database.transaction(['reads','outbox'],'readwrite');
    for(const name of ['outbox','reads']) {
      const store=transaction.objectStore(name);
      const get=store.getAll();
      get.onsuccess=()=>{
        const mine=get.result.filter(row=>row.owner===owner);
        if (key!==activeKey || (name==='outbox' && mine.length!==expectedCount)) {
          transaction.abort();
          return;
        }
        for(const row of mine) store.delete(name==='reads' ? row.key : row.id);
      };
    }
    transaction.oncomplete=()=>resolve();
    transaction.onerror=transaction.onabort=()=>reject(Error('Pending changes or account changed. Review before clearing.'));
  });
  try { localStorage.removeItem(LAST_SYNC_KEY+owner); } catch { /* optional */ }
  await clearShellCaches();
  await publishPending();
}

export function lastSyncAt(): number | null {
  try {
    const value = Number(localStorage.getItem(LAST_SYNC_KEY+currentOwner));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * One-time migration of the old opt-in routine queue. Unsent/attempted
 * actions become outbox entries under their original requestId, so
 * nothing the user did on this device is silently dropped. A queue for a
 * different owner stays untouched until they return.
 */
async function migrateLegacyQueue(owner: string) {
  try {
    const flag = localStorage.getItem('crystrack-offline-enabled-v1');
    if (flag !== 'yes') return;
    const legacy = await new Promise<unknown>((resolve) => {
      const request = indexedDB.open('crystrack-offline-today-v1', 1);
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('device')) {
          database.close();
          resolve(null);
          return;
        }
        const get = database.transaction('device', 'readonly').objectStore('device').get('queue');
        get.onsuccess = () => { database.close(); resolve(get.result ?? null); };
        get.onerror = () => { database.close(); resolve(null); };
      };
      request.onerror = () => resolve(null);
    });
    const queue = legacy as { owner?: string; items?: Array<{ intent?: Record<string, unknown> }> } | null;
    if (!queue || queue.owner!==owner || owner!==currentOwner) return;
    if (queue && queue.owner === owner && Array.isArray(queue.items)) {
      for (const item of queue.items) {
        const intent = item.intent ?? {};
        const routineId = String(intent.routineId ?? '');
        const day = String(intent.day ?? '');
        const desiredStatus = intent.desiredStatus;
        const action = desiredStatus === 'skipped' ? 'skip' : 'toggle';
        const url = `/api/tasks/${routineId}/occurrences/${day}/${action}`;
        const body = {
          desiredStatus,
          expectedRevision: intent.expectedRevision,
          requestId: intent.requestId,
        };
        if (!classifyMutation('POST', url, body)) return;
        if (!(await pendingEntries(owner)).some(e=>e.body.requestId===intent.requestId)) {
          await enqueue({
            id: `legacy:${String(intent.requestId)}`,
            owner,
            kind: 'routine-outcome',
            method: 'POST',
            url,
            body,
            coalesceKey: `outcome:${routineId.toLowerCase()}:${day}`,
            createdAt: Date.now(),
            attempts: 0,
            attempted: true, // may already have been sent; keep immutable
            nextAttemptAt: 0,
          });
        }
      }
    }
    if (!Array.isArray(queue.items) || currentOwner!==owner) return;
    localStorage.removeItem('crystrack-offline-enabled-v1');
    indexedDB.deleteDatabase('crystrack-offline-today-v1');
  } catch {
    /* migration trouble must never block the app */
  }
}

// Never persist decryption material. A session hint is not authorization:
// only a matching authenticated RPC response unlocks this generation.
let selectedOwner: string | null = null;
let generation = 0;
let activeKey: CryptoKey | null = null;
let unlocking: Promise<void> | null = null;

type StoredEntry = { owner:string; id:string; envelope:OfflineEnvelope };
type StoredRead = Omit<ReadCacheRecord,'data'|'url'> & {envelope:OfflineEnvelope};

function requireKey(owner: string) {
  if (!activeKey || owner !== currentOwner) throw Error('Reconnect and sign in to unlock this device.');
  return activeKey;
}

export function offlineUnlocked() {
  return !!activeKey && !!currentOwner;
}

async function unlock(owner:string, epoch:number) {
  const response = await fetch('/api/offline/key', {
    method:'POST', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(10000),
    headers:{'X-CrysTrack-Offline-Owner':owner},
  });
  if (!response.ok) throw Error('Could not verify the offline account.');
  const grant = await response.json();
  if (grant.owner!==owner) throw Error('Account changed.');
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(grant.material),c=>c.charCodeAt(0)),
    'AES-GCM',false,['encrypt','decrypt']);
  if (epoch!==generation) return;
  activeKey=key;
  currentOwner=owner;
  // Expire obsolete plaintext GET responses only. Never evict outbox entries.
  await tx('reads',true,store=>{
    const cursor=store.openCursor();
    cursor.onsuccess=()=>{
      const item=cursor.result;
      if (!item) return;
      if (!item.value.envelope) item.delete();
      item.continue();
    };
  });
  // Replace each legacy plaintext value only if exactly the version read is
  // still present. A crash between entries leaves the rest recoverable.
  const existing = await tx<(StoredEntry|OutboxEntry)[]>('outbox',false,s=>s.getAll());
  for (const row of existing) {
    if (epoch!==generation) return;
    if (row.owner===owner && !('envelope' in row) && validEntry(row,owner)) {
      const sealed = await encodeEntry(row);
      await replaceStored(row,sealed);
    }
  }
  if (epoch!==generation) return;
  await migrateLegacyQueue(owner);
  if (epoch!==generation) return;
  await publishPending();
  void syncOutbox();
}

export function setOfflineOwner(owner: string | null) {
  if (!storageAvailable()) return;
  if (selectedOwner === owner && (!owner || unlocking || currentOwner)) return;
  const previous=selectedOwner;
  selectedOwner=owner;
  const epoch=++generation;
  activeKey=null;
  currentOwner=null;
  unlocking=null;
  emit('crystrack-outbox-changed',{pending:0,failed:0});
  if (previous && previous!==owner) void clearShellCaches();
  if (!owner) return;
  startEngine();
  unlocking=unlock(owner,epoch).catch(()=>{
    if (epoch!==generation) return;
    activeKey=null;
    currentOwner=null;
    emit('crystrack-outbox-changed');
    scheduleRetry(15_000);
  }).finally(()=>{ if (epoch===generation) unlocking=null; });
}

export function mutationOwner() {
  return selectedOwner;
}

async function encodeEntry(entry:OutboxEntry): Promise<StoredEntry> {
  const {owner,id}=entry;
  return {id,owner,envelope:await sealOffline(requireKey(owner),owner,'outbox',id,entry)};
}

async function replaceStored(before:StoredEntry|OutboxEntry, after?:StoredEntry) {
  const database=await db();
  await new Promise<void>((resolve,reject)=>{
    const transaction=database.transaction('outbox','readwrite');
    const store=transaction.objectStore('outbox');
    const get=store.get(before.id);
    let changed=false;
    get.onsuccess=()=>{
      if(currentOwner!==before.owner || !sameStoredOfflineValue(get.result,before)) return;
      if(after) store.put(after);
      else store.delete(before.id);
      changed=true;
    };
    transaction.oncomplete=()=>changed ? resolve() : reject(Error('Capture changed. Refresh before continuing.'));
    transaction.onerror=transaction.onabort=()=>reject(Error('Could not update the capture.'));
  });
}

function startEngine() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const kick = () => { void syncOutbox(); };
  window.addEventListener('online', kick);
  window.addEventListener('focus', kick);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') kick();
  });
  navigator.serviceWorker?.addEventListener?.('message', (event) => {
    if ((event.data as { type?: string } | null)?.type === 'crystrack-sync') kick();
  });
  window.setInterval(kick, 60_000);
  void registerServiceWorker();
}

/**
 * Register the shell worker after first paint. Registration failure is
 * silent: the app works exactly the same without it, just without an
 * offline reload. The worker is network-first for navigations and never
 * touches /api/, so it cannot strand anyone on a stale page while online.
 */
export async function registerServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (isRestrictedPreview()) return;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
    void registration.update().catch(() => null);
  } catch {
    /* offline shell is an enhancement, never a requirement */
  }
}

async function requestBackgroundSync() {
  try {
    const registration = await navigator.serviceWorker?.ready;
    const sync = (registration as unknown as {
      sync?: { register: (tag: string) => Promise<void> };
    } | undefined)?.sync;
    await sync?.register('crystrack-outbox');
  } catch {
    /* Background Sync is optional; timers/online events cover the rest */
  }
}

/* ------------------------------------------------------------------ */
/* Read cache                                                          */
/* ------------------------------------------------------------------ */

async function readKey(owner:string,url:string) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([owner,url])));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function cacheRead(url: string, data: unknown): Promise<void> {
  if (!storageAvailable() || !currentOwner || !isCacheableRead(url)) return;
  const owner = currentOwner;
  try {
    if (JSON.stringify(data)?.length > 2_000_000) return;
    const key = await readKey(owner,url);
    const cipher=requireKey(owner);
    const record:StoredRead={owner,key,savedAt:Date.now(),envelope:await sealOffline(cipher,owner,'reads',key,data)};
    if (cipher!==activeKey) return;
    await tx('reads', true, (s) => s.put(record));
    const all = await tx<ReadCacheRecord[]>('reads', false, (s) => s.getAll() as IDBRequest<ReadCacheRecord[]>);
    const mine = (all ?? []).filter((r) => r.owner === owner)
      .sort((a, b) => b.savedAt - a.savedAt);
    for (const stale of mine.slice(READ_CACHE_LIMIT)) {
      await tx('reads', true, (s) => s.delete(stale.key));
    }
  } catch {
    /* cache writes are best-effort */
  }
}

export async function cachedRead(url: string): Promise<unknown | undefined> {
  if (!storageAvailable() || !currentOwner || !isCacheableRead(url)) return undefined;
  const owner = currentOwner;
  try {
    const key=await readKey(owner,url);
    const record = await tx<StoredRead | undefined>(
      'reads', false, (s) => s.get(key) as IDBRequest<StoredRead | undefined>,
    );
    if (!record || record.owner !== owner) return undefined;
    if (Date.now() - record.savedAt > READ_CACHE_MAX_AGE_MS) return undefined;
    const cipher=requireKey(owner);
    const data=await unsealOffline(cipher,owner,'reads',record.key,record.envelope);
    if (cipher!==activeKey) return undefined;
    if (url.split('?')[0] === '/api/tasks') {
      const day = new URL(url, 'http://device.invalid').searchParams.get('date');
      return overlayPendingOutcomes(data, await pendingEntries(owner), day);
    }
    return data;
  } catch {
    return undefined;
  }
}

/** After a confirmed write, cached reads may be stale; drop them quietly. */
async function invalidateReads() {
  if (!currentOwner) return;
  const owner = currentOwner;
  try {
    const all = await tx<ReadCacheRecord[]>('reads', false, (s) => s.getAll() as IDBRequest<ReadCacheRecord[]>);
    for (const record of all ?? []) {
      if (record.owner === owner) await tx('reads', true, (s) => s.delete(record.key));
    }
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Outbox                                                              */
/* ------------------------------------------------------------------ */

async function enqueue(entry: OutboxEntry): Promise<OutboxEntry> {
  const existing = await pendingEntries(entry.owner);
  if (entry.coalesceKey) {
    const match = existing.find((e) => e.coalesceKey === entry.coalesceKey && !e.attempted);
    if (match) {
      const merged = coalesceEntry(match, entry);
      await saveEntry(merged);
      return merged;
    }
  }
  if (existing.length >= OUTBOX_LIMIT) {
    throw new Error('Too many changes are waiting to sync on this device.');
  }
  const encoded=await encodeEntry(entry);
  await tx('outbox',true,s=>s.add(encoded));
  return entry;
}

/**
 * Queue a replay-safe mutation for background sync. Returns false when
 * the mutation is not queueable or storage is unavailable, so the caller
 * surfaces the original network error instead of pretending it saved.
 */
export async function queueMutation(
  method: string,
  url: string,
  body: unknown,
): Promise<boolean> {
  const owner=selectedOwner;
  await unlocking;
  if (!storageAvailable() || !owner || owner!==currentOwner) return false;
  const classified = classifyMutation(method, url, body);
  if (!classified || classified.kind==='finance-submit') return false;
  try {
    await enqueue({
      id: crypto.randomUUID(),
      owner,
      kind: classified.kind,
      method: 'POST',
      url,
      body: body as Record<string, unknown>,
      coalesceKey: classified.coalesceKey,
      createdAt: Date.now(),
      attempts: 0,
      attempted: false,
      nextAttemptAt: 0,
    });
  } catch {
    return false;
  }
  await publishPending();
  void requestBackgroundSync();
  // If we are actually online and this was a transient failure, the sync
  // loop retries with backoff in the background either way.
  scheduleRetry(3_000);
  return true;
}

/** Write ahead of the first fetch. The prepared row is deliberately not
 * eligible for automatic replay: even a terminated tab may have committed.
 * The review button resends the original bytes and never creates a fresh ID.
 */
export async function financialFetch(method:string,url:string,options:RequestInit) {
  if (isRestrictedPreview() || typeof window==='undefined' || typeof options.body!=='string') return;
  const body=JSON.parse(options.body);
  const kind=classifyMutation(method,url,body)?.kind;
  if (kind!=='finance-entry' && kind!=='finance-submit') return;
  const owner=selectedOwner;
  if (!owner || !storageAvailable()) throw Error('Sign in and enable device storage before recording money.');
  await unlocking;
  const key=requireKey(owner);
  const send=async()=>{
    const entries=await pendingEntries(owner);
    const pending=entries.filter(e=>e.url===url && e.method===method);
    if (pending.some(e=>e.body.requestId===body.requestId)) {
      throw Error('This submission is already on this device. Review it before retrying.');
    }
    if (pending.length && !window.confirm('There is a pending transaction here. Cancel to check it first. Record a separate transaction?')) {
      throw Error('Check the pending transaction before continuing.');
    }
    const offline=!navigator.onLine;
    if (offline && kind!=='finance-entry') throw Error('Reconnect to submit this change.');
    if (key!==activeKey) throw Error('Account changed. Refresh before continuing.');
    const entry:OutboxEntry={
      owner,id:owner+':'+body.requestId,kind,method:method==='PATCH'?'PATCH':'POST',url,body,
      coalesceKey:null,createdAt:Date.now(),attempts:offline?0:1,attempted:!offline,nextAttemptAt:0,
      failure:offline?undefined:'uncertain',
    };
    await enqueue(entry);
    if (key!==activeKey) throw Error('Account changed. Review your saved submission after signing in.');
    if (offline) {
      await publishPending();
      void requestBackgroundSync();
      return {queued:true,offline:true} as const;
    }
    const unresolved = 'Outcome uncertain. Check Wealth and use Retry on the saved submission before entering another.';
    try {
      const response=await fetch(url,{...options,method,redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json','X-CrysTrack-Offline-Owner':owner}});
      if (!response.headers.get('content-type')?.includes('application/json') || response.status>=500 ||
          [401,403,408,429].includes(response.status)) throw Error(unresolved);
      const data=await response.json();
      if (key!==activeKey) throw Error(unresolved);
      if (!response.ok) {
        if (response.status===409) await saveEntry({...entry,failure:'conflict'});
        else await removeEntry(entry.id);
        throw Error(data.error || 'Check the transaction.');
      }
      await removeEntry(entry.id);
      await invalidateReads();
      emit('crystrack-crystal-updated');
      return data;
    } catch (error) {
      if (error instanceof Error && error.constructor===Error) throw error;
      throw Error(unresolved);
    } finally {
      await publishPending();
    }
  };
  return navigator.locks ? navigator.locks.request(SYNC_LOCK,send) : send();
}

function scheduleRetry(delayMs: number) {
  if (typeof window === 'undefined') return;
  if (retryTimer !== null) window.clearTimeout(retryTimer);
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void syncOutbox();
  }, Math.max(0, delayMs));
}

async function removeEntry(id: string) {
  await tx('outbox', true, (s) => s.delete(id));
}

async function saveEntry(entry: OutboxEntry) {
  const stored=await tx<StoredEntry>('outbox',false,s=>s.get(entry.id));
  if(!stored || stored.owner!==entry.owner) throw Error('Capture changed.');
  await replaceStored(stored,await encodeEntry(entry));
}

type SendResult =
  | { outcome: 'confirmed' }
  | { outcome: 'retry'; status: number | null }
  | { outcome: 'conflict' }
  | { outcome: 'drop' }
  | { outcome: 'paused' };

async function sendEntry(entry: OutboxEntry): Promise<SendResult> {
  if (currentOwner !== entry.owner) return { outcome: 'paused' };
  let response: Response;
  try {
    const body = { ...entry.body };
    if (entry.kind === 'dump' && !body.capturedAt) body.capturedAt = new Date(entry.createdAt).toISOString();
    if (entry.kind === 'finance-entry' && !body.date && !entry.attempted) body.date = new Date(entry.createdAt).toISOString();
    response = await fetch(entry.url, {
      method: entry.method,
      headers: { 'Content-Type': 'application/json', 'X-CrysTrack-Offline-Owner': entry.owner },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { outcome: 'retry', status: null };
  }
  if (response.redirected || (response.ok && !response.headers.get('content-type')?.includes('application/json'))) {
    return { outcome: 'retry', status: response.status };
  }
  if (response.ok) return { outcome: 'confirmed' };
  if (response.status === 401 || response.status === 403) return { outcome: 'paused' };
  if (response.status === 409) return { outcome: 'conflict' };
  if (shouldServeCache(response.status)) return { outcome: 'retry', status: response.status };
  // A definitive 4xx (validation, gone) will never succeed on replay.
  return { outcome: 'drop' };
}

/**
 * A routine outcome can 409 because the first attempt actually landed
 * (revision moved) or another device changed it. Re-read the day: if the
 * server already shows the desired status we are done; otherwise retry
 * once against the fresh revision with a fresh requestId. Desired-state
 * semantics mean this can never double-count.
 */
async function reconcileOutcome(entry: OutboxEntry): Promise<boolean> {
  const match = OUTCOME_RE.exec(entry.url.split('?')[0]);
  if (!match) return false;
  const [, routineId, day] = match;
  try {
    const response = await fetch(`/api/tasks?date=${day}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return false;
    const tasks = (await response.json()) as Array<Record<string, unknown>>;
    const task = Array.isArray(tasks)
      ? tasks.find((t) => String(t.id).toLowerCase() === routineId.toLowerCase())
      : undefined;
    if (!task) return true; // routine gone/archived: nothing left to apply
    if (task.today_status === entry.body.desiredStatus) return true;
    const revision = task.daily_revision;
    if (typeof revision !== 'number' || revision <= 0) return false;
    if (currentOwner !== entry.owner) return false;
    const action = entry.body.desiredStatus === 'skipped' ? 'skip' : 'toggle';
    const retry = await fetch(`/api/tasks/${routineId}/occurrences/${day}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CrysTrack-Offline-Owner': entry.owner },
      body: JSON.stringify({
        desiredStatus: entry.body.desiredStatus,
        expectedRevision: revision,
        requestId: crypto.randomUUID(),
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    return retry.ok || retry.status === 409;
  } catch {
    return false;
  }
}

async function syncPass(owner: string): Promise<void> {
  const entries = await pendingEntries(owner);
  let confirmedAny = false;
  for (const entry of entries) {
    if (currentOwner !== owner) return; // account changed mid-sync
    if (isFailedCapture(entry)) continue;
    if (entry.nextAttemptAt > Date.now()) break; // strict FIFO ordering
    // Persist "attempted" BEFORE sending: if the app dies mid-request the
    // retry is byte-identical under the same idempotency key.
    const money=entry.kind==='finance-entry' || entry.kind==='finance-submit';
    const attempted:OutboxEntry = { ...entry, attempted: true,
      body:entry.kind==='finance-entry' && !entry.body.date ? {...entry.body,date:new Date(entry.createdAt).toISOString()} : entry.body, attempts: entry.attempts + 1,
      failure:money?'uncertain':undefined };
    await saveEntry(attempted);
    const result = await sendEntry(attempted);
    if (currentOwner !== owner) return;
    if (result.outcome === 'confirmed') {
      await removeEntry(entry.id);
      confirmedAny = true;
      continue;
    }
    if (money && (result.outcome==='retry' || result.outcome==='paused')) {
      // A lost response must go through review even after process termination.
      continue;
    }
    if (result.outcome === 'paused') {
      // Signed out / session expired: keep everything for the same owner
      // to sync after signing back in. Never replay under another owner.
      await saveEntry({ ...attempted, nextAttemptAt: Date.now() + 60_000 });
      break;
    }
    if ((entry.kind === 'finance-entry' || entry.kind === 'finance-submit' || entry.kind === 'dump') &&
        (result.outcome === 'conflict' || result.outcome === 'drop')) {
      // Neither a rejection nor a conflict proves that the intended record exists.
      await saveEntry({ ...attempted, failure: result.outcome === 'conflict' ? 'conflict' : 'rejected' });
      continue;
    }
    if (result.outcome === 'conflict') {
      if (entry.kind === 'class-attendance') {
        await removeEntry(entry.id);
        emit('crystrack-outbox-dropped', { kind: entry.kind });
        continue;
      }
      const resolved = await reconcileOutcome(attempted);
      if (resolved) {
        await removeEntry(entry.id);
        confirmedAny = true;
        continue;
      }
      await saveEntry({ ...attempted, nextAttemptAt: Date.now() + backoffMs(attempted.attempts) });
      continue;
    }
    if (result.outcome === 'drop') {
      await removeEntry(entry.id);
      emit('crystrack-outbox-dropped', { kind: entry.kind });
      continue;
    }
    await saveEntry({ ...attempted, nextAttemptAt: Date.now() + backoffMs(attempted.attempts) });
    break; // connectivity is down; stop hammering, timer/online will retry
  }
  if (confirmedAny) {
    try { localStorage.setItem(LAST_SYNC_KEY+owner, String(Date.now())); } catch { /* ignore */ }
    await invalidateReads();
    emit('crystrack-offline-confirmed');
    emit('crystrack-activity-updated');
    emit('crystrack-crystal-updated');
  }
  await publishPending();
  const remaining = (await pendingEntries(owner).catch(() => [])).filter(entry => !isFailedCapture(entry));
  if (remaining.length) {
    const nextAt = Math.min(...remaining.map((e) => e.nextAttemptAt));
    scheduleRetry(Math.min(5 * 60_000, Math.max(5_000, nextAt - Date.now())));
  }
}

/** Single-flight background sync; safe to call from anywhere, any time. */
export function syncOutbox(): Promise<void> {
  if (!currentOwner && selectedOwner && !unlocking) setOfflineOwner(selectedOwner);
  if (!storageAvailable() || !currentOwner) return Promise.resolve();
  if (syncing) return syncing;
  const owner = currentOwner;
  const run = async () => {
    try {
      if (navigator.locks) {
        await navigator.locks.request(SYNC_LOCK, { ifAvailable: true }, async (lock) => {
          if (lock) await syncPass(owner);
        });
      } else {
        await syncPass(owner);
      }
    } catch {
      /* sync trouble is silent; the next trigger retries */
    }
  };
  syncing = run().finally(() => { syncing = null; });
  return syncing;
}

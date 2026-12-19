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
 *   Changing account or signing out locks the previous owner's key.
 *   Pending records for another owner are never read or replayed.
 * - An entry that may already have reached the server ("attempted") is
 *   immutable: its idempotency key and body never change, so a retry is
 *   the same request, not a second one. Unsent routine changes coalesce
 *   to the latest desired status under the original key/revision.
 * - Sync is automatic: on enqueue, reconnect, tab focus/visibility, a
 *   slow timer, service-worker Background Sync where available, and SW
 *   messages. Failures back off quietly; the UI only ever shows a small
 *   "saved on this device" pill while something is pending.
 */

import { isRestrictedPreview } from './preview/mode';
import {
  deriveOfflineKey, offlineProtectionKey, sameStoredOfflineValue, sealOffline, unsealOffline,
  type OfflineEnvelope, type OfflineProtection,
} from './offline-seal';

export type OutboxKind = 'routine-outcome' | 'finance-entry' | 'dump' | 'class-attendance';

export interface OutboxEntry {
  /** Stable local id (also the dedupe identity for coalescing). */
  id: string;
  owner: string;
  kind: OutboxKind;
  method: 'POST';
  url: string;
  body: Record<string, unknown>;
  /** Entries with the same coalesceKey merge while still unsent. */
  coalesceKey: string | null;
  createdAt: number;
  attempts: number;
  /** True once a send may have reached the server. Immutable after this. */
  attempted: boolean;
  nextAttemptAt: number;
  failure?: 'rejected' | 'conflict';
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
  if (method.toUpperCase() !== 'POST') return null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const path = url.split('?')[0];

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
  if (path.startsWith('/api/auth') || path === '/api/health') return false;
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
    (e.kind === 'routine-outcome' || e.kind === 'finance-entry' || e.kind === 'dump' || e.kind === 'class-attendance') &&
    e.method === 'POST' && typeof e.url === 'string' && e.url.startsWith('/api/') &&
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
    // Older app tabs cannot reopen the version used for sealed records.
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('reads')) db.createObjectStore('reads', { keyPath: 'key' });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); dbPromise = null; };
      resolve(request.result);
    };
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
let offlineKey: { owner: string; key: CryptoKey } | null = null;

type OfflineStore = 'outbox' | 'reads';
type DeviceRecord = OutboxEntry | ReadCacheRecord;
type SealedRecord = { owner: string; key?: string; id?: string; savedAt?: number; envelope: OfflineEnvelope };
type StoredRecord = DeviceRecord | SealedRecord;

function recordKey(record: StoredRecord, store: OfflineStore) {
  return store === 'outbox' ? ('id' in record ? record.id! : '') : ('key' in record ? record.key! : '');
}

function ownerKey(owner: string) {
  return offlineKey?.owner === owner && currentOwner === owner ? offlineKey.key : null;
}

function protectionRecord(owner: string) {
  return tx<OfflineProtection | undefined>('reads', false,
    store => store.get(offlineProtectionKey(owner)) as IDBRequest<OfflineProtection | undefined>);
}

export async function offlineProtectionStatus() {
  const owner = currentOwner;
  if (!owner || !storageAvailable() || !await protectionRecord(owner) || currentOwner !== owner) return 'off';
  return ownerKey(owner) ? 'unlocked' : 'locked';
}

function isProtection(record: StoredRecord | OfflineProtection): record is OfflineProtection {
  return 'verifier' in record;
}

async function decodeRecord<T extends DeviceRecord>(owner: string, store: OfflineStore, record: StoredRecord | undefined) {
  if (!record || record.owner !== owner || currentOwner !== owner) return undefined;
  if (!('envelope' in record)) return record as T;
  const key = ownerKey(owner);
  if (!key) return undefined;
  const data = await unsealOffline<T>(key, owner, store, recordKey(record, store), record.envelope);
  return ownerKey(owner) === key ? data : undefined;
}

async function encodeRecord(key: CryptoKey, store: OfflineStore, record: DeviceRecord): Promise<SealedRecord> {
  const id = recordKey(record, store);
  return {
    owner: record.owner,
    ...(store === 'outbox' ? { id } : { key: id, savedAt: (record as ReadCacheRecord).savedAt }),
    envelope: await sealOffline(key, record.owner, store, id, record),
  };
}

/** Compare both protection metadata and the optional prior record in the write transaction. */
async function writeDeviceRecord(storeName: OfflineStore, owner: string, id: string, record: DeviceRecord | null,
  compare?: StoredRecord) {
  const protection = await protectionRecord(owner);
  const key = ownerKey(owner);
  if (protection && !key) throw new Error('Unlock offline protection before saving.');
  if (!protection && key) throw new Error('Device protection changed in another tab.');
  const encoded = record && protection && key ? await encodeRecord(key, storeName, record) : record;
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(storeName === 'reads' ? ['reads'] : ['reads', 'outbox'], 'readwrite',
      { durability: storeName === 'outbox' ? 'strict' : 'default' });
    const store = transaction.objectStore(storeName);
    const check = transaction.objectStore('reads').get(offlineProtectionKey(owner));
    let written = false;
    transaction.oncomplete = () => written ? resolve() : reject(new Error('Your offline workspace changed. Retry the operation.'));
    transaction.onabort = transaction.onerror = () => reject(new Error('Could not update device storage.'));
    check.onsuccess = () => {
      const write = () => {
        if (currentOwner !== owner || ownerKey(owner) !== key || !sameStoredOfflineValue(protection, check.result)) return;
        if (encoded) store.put(encoded);
        else store.delete(id);
        written = true;
      };
      if (!compare) write();
      else {
        const prior = store.get(id);
        prior.onsuccess = () => { if (sameStoredOfflineValue(prior.result, compare)) write(); };
      }
    };
  });
}

export async function unlockOfflineProtection(passphrase: string) {
  const owner = currentOwner;
  if (!owner || !storageAvailable() || !crypto.subtle) throw new Error('Device protection is unavailable.');
  const existing = await protectionRecord(owner);
  if (!existing && passphrase.length < 12) throw new Error('Use at least 12 characters for your device passphrase.');
  const salt = existing ? new Uint8Array(existing.salt) : crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveOfflineKey(passphrase, salt);
  if (existing) {
    try {
      if (await unsealOffline(key, owner, 'protection', existing.key, existing.verifier) !== owner) throw new Error();
    } catch {
      throw new Error('That passphrase could not unlock this account’s device copy.');
    }
  } else {
    const [outbox, reads] = await Promise.all([
      tx<StoredRecord[]>('outbox', false, store => store.getAll()),
      tx<(StoredRecord | OfflineProtection)[]>('reads', false, store => store.getAll()),
    ]);
    const originals = {
      outbox: outbox.filter(record => record.owner === owner),
      reads: reads.filter((record): record is StoredRecord => record.owner === owner && !isProtection(record)),
    };
    const marker = offlineProtectionKey(owner);
    const protection: OfflineProtection = {
      key: marker, owner, salt: Array.from(salt),
      verifier: await sealOffline(key, owner, 'protection', marker, owner),
    };
    const encoded = await Promise.all((['outbox','reads'] as const).map(async storeName =>
      Promise.all(originals[storeName].map(record => {
        if ('envelope' in record) throw new Error('A protected record already exists. Its original copy was preserved.');
        return encodeRecord(key, storeName, record);
      }))));
    const database = await db();
    // The verifier and every encrypted replacement commit together. If
    // another tab changed the snapshot, the original records stay intact.
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(['outbox','reads'], 'readwrite', { durability: 'strict' });
      const outboxStore = transaction.objectStore('outbox');
      const readsStore = transaction.objectStore('reads');
      const observedOutbox = outboxStore.getAll();
      const observedReads = readsStore.getAll();
      let committed = false;
      transaction.oncomplete = () => committed ? resolve() : reject(new Error('The device copy changed. Try again.'));
      transaction.onabort = transaction.onerror = () => reject(new Error('Device protection could not be saved.'));
      observedReads.onsuccess = () => {
        const currentReads = observedReads.result.filter(record => record.owner === owner);
        const currentOutbox = observedOutbox.result.filter(record => record.owner === owner);
        if (currentOwner !== owner || !sameStoredOfflineValue(currentReads, originals.reads)
          || !sameStoredOfflineValue(currentOutbox, originals.outbox)) return;
        for (const record of encoded[0]) outboxStore.put(record);
        for (const record of encoded[1]) readsStore.put(record);
        readsStore.put(protection);
        committed = true;
      };
    });
  }
  if (currentOwner !== owner) throw new Error('Your offline workspace changed.');
  offlineKey = { owner, key };
  await migrateLegacyQueue(owner);
  await publishPending();
  void syncOutbox();
}

export function lockOfflineProtection() {
  offlineKey = null;
  void publishPending();
}

export function offlineOwner(): string | null {
  return currentOwner;
}

function emit(name: string, detail?: Record<string, unknown>) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }
}

async function pendingEntries(owner: string): Promise<OutboxEntry[]> {
  const all = await tx<StoredRecord[]>('outbox', false, (s) => s.getAll() as IDBRequest<StoredRecord[]>);
  return (await Promise.all((all ?? []).map(record => decodeRecord<OutboxEntry>(owner, 'outbox', record))))
    .filter((entry): entry is OutboxEntry => validEntry(entry, owner))
    .sort((a, b) => a.createdAt - b.createdAt);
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
    if (!ownerKey(owner) && await protectionRecord(owner)) {
      const stored = await tx<StoredRecord[]>('outbox', false, store => store.getAll());
      return { pending: currentOwner === owner ? stored.filter(record => record.owner === owner).length : 0, failed: 0 };
    }
    const entries = await pendingEntries(owner);
    if (currentOwner !== owner) return { pending: 0, failed: 0 };
    const failed = entries.filter(entry => entry.failure).length;
    return { pending: entries.length - failed, failed };
  } catch {
    return { pending: 0, failed: 0 };
  }
}

export async function failedCaptures() {
  const owner = currentOwner;
  if (!owner || !storageAvailable()) return [];
  const entries = await pendingEntries(owner);
  return currentOwner === owner ? entries.filter(isFailedCapture) : [];
}

function isFailedCapture(entry: OutboxEntry) {
  return Boolean(entry.failure) && (entry.kind === 'finance-entry' || entry.kind === 'dump');
}

/** Compare the displayed version and update it in one IndexedDB transaction. */
export async function resolveFailedCapture(displayed: OutboxEntry, action: 'retry' | 'dismiss', correction?: string) {
  const owner = currentOwner;
  if (!owner || !storageAvailable() || owner !== displayed.owner) throw new Error('Your offline workspace changed.');
  const stored = await tx<StoredRecord | undefined>('outbox', false, store => store.get(displayed.id));
  const entry = await decodeRecord<OutboxEntry>(owner, 'outbox', stored);
  if (!stored || !entry || !validEntry(entry, owner) || !isFailedCapture(entry)
      || entry.attempts !== displayed.attempts || entry.failure !== displayed.failure
      || JSON.stringify(entry.body) !== JSON.stringify(displayed.body)) {
    throw new Error('This capture changed. Refresh the review and try again.');
  }
  const body = { ...entry.body };
  if (action === 'retry' && correction !== undefined) {
    if (entry.failure !== 'rejected') throw new Error('Only rejected captures can be corrected.');
    if (entry.kind === 'dump') {
      const text = correction.trim();
      if (!text || text.length > 10000) throw new Error('Enter valid capture text.');
      body.text = text;
    } else {
      if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(correction) || !/[1-9]/.test(correction)) {
        throw new Error('Enter a positive amount with at most two decimal places.');
      }
      body.amount = correction;
    }
  }
  // Retain the request ID and capture metadata on retry.
  await writeDeviceRecord('outbox', owner, entry.id,
    action === 'dismiss' ? null : { ...entry, body, nextAttemptAt: 0, failure: undefined }, stored);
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

/** Keep sealed captures sealed across logout and owner changes. */
async function purgeOtherOwners(owner: string | null) {
  if (!storageAvailable()) return;
  try {
    const reads = await tx<(StoredRecord | OfflineProtection)[]>('reads', false, store => store.getAll());
    for (const record of reads) {
      if (!isProtection(record) && !('envelope' in record) && record.owner !== owner) {
        await deleteUnsealedRead(record);
      }
    }
  } catch { /* storage trouble must never block sign-in */ }
}

async function deleteUnsealedRead(record: StoredRecord) {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('reads', 'readwrite');
    const store = transaction.objectStore('reads');
    const id = recordKey(record, 'reads');
    const prior = store.get(id);
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error);
    prior.onsuccess = () => {
      if (currentOwner !== record.owner && sameStoredOfflineValue(prior.result, record)) store.delete(id);
    };
  });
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

export async function clearDeviceData(): Promise<void> {
  const owner = currentOwner;
  if (!storageAvailable() || !owner) return;
  if (await protectionRecord(owner) && !ownerKey(owner)) throw new Error('Unlock offline protection before removing this device copy.');
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(['outbox','reads'], 'readwrite');
    for (const storeName of ['outbox','reads'] as const) {
      const store = transaction.objectStore(storeName);
      const records = store.getAll();
      records.onsuccess = () => {
        if (currentOwner !== owner) { transaction.abort(); return; }
        for (const record of records.result) {
          if (record.owner === owner) store.delete(recordKey(record, storeName));
        }
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(new Error('Could not remove the device copy.'));
  });
  offlineKey = null;
  try { localStorage.removeItem(LAST_SYNC_KEY); } catch { /* ignore */ }
  // Also drop the app-shell cache: cached authenticated navigations must
  // not survive a device-data clear.
  await clearShellCaches();
  await publishPending();
}

export function lastSyncAt(): number | null {
  try {
    const value = Number(localStorage.getItem(LAST_SYNC_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * One-time migration of the old opt-in routine queue. Unsent/attempted
 * actions become outbox entries under their original requestId, so
 * nothing the user did on this device is silently dropped. A queue for a
 * different owner remains untouched.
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
    if (queue && (queue.owner !== owner || !Array.isArray(queue.items))) return;
    if (queue && queue.owner === owner && Array.isArray(queue.items)) {
      for (const item of queue.items.slice(0, OUTBOX_LIMIT)) {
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
        if (classifyMutation('POST', url, body)) {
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
    if (currentOwner === owner) {
      localStorage.removeItem('crystrack-offline-enabled-v1');
      indexedDB.deleteDatabase('crystrack-offline-today-v1');
    }
  } catch {
    /* migration trouble must never block the app */
  }
}

/**
 * Called by AuthProvider whenever the signed-in owner is known/changes.
 * Starts the engine for that owner and clears other owners' unprotected
 * read caches. Pending captures stay on the device.
 */
export function setOfflineOwner(owner: string | null) {
  if (!storageAvailable()) return;
  const previous = currentOwner;
  // At cold start a null owner may mean the session is still resolving.
  // Only a transition away from an initialized owner can clear its data.
  if (previous === owner && (owner === null || started)) return;
  currentOwner = owner;
  if (previous !== owner) offlineKey = null;
  if (previous !== owner) emit('crystrack-outbox-changed', { pending: 0, failed: 0 });
  void (async () => {
    if (!owner) {
      await purgeOtherOwners(null);
      // Cached authenticated page shells belong to the signed-out owner.
      await clearShellCaches();
      await publishPending();
      return;
    }
    if (previous && previous !== owner) await clearShellCaches();
    await purgeOtherOwners(owner);
    await migrateLegacyQueue(owner);
    startEngine();
    await publishPending();
    void syncOutbox();
  })();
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

const readKey = (owner: string, url: string) => `${owner}\n${url}`;

export async function cacheRead(url: string, data: unknown): Promise<void> {
  if (!storageAvailable() || !currentOwner || !isCacheableRead(url)) return;
  const owner = currentOwner;
  try {
    if (JSON.stringify(data)?.length > 2_000_000) return;
    const record: ReadCacheRecord = {
      key: readKey(owner, url), owner, url, data, savedAt: Date.now(),
    };
    await writeDeviceRecord('reads', owner, record.key, record);
    const all = await tx<(ReadCacheRecord | SealedRecord | OfflineProtection)[]>('reads', false, store => store.getAll());
    const mine = all.filter((r): r is ReadCacheRecord | SealedRecord => r.owner === owner && !isProtection(r))
      .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
    for (const stale of mine.slice(READ_CACHE_LIMIT)) {
      await tx('reads', true, (s) => s.delete(recordKey(stale, 'reads')));
    }
  } catch {
    /* cache writes are best-effort */
  }
}

export async function cachedRead(url: string): Promise<unknown | undefined> {
  if (!storageAvailable() || !currentOwner || !isCacheableRead(url)) return undefined;
  const owner = currentOwner;
  try {
    const stored = await tx<StoredRecord | undefined>('reads', false, store => store.get(readKey(owner, url)));
    const record = await decodeRecord<ReadCacheRecord>(owner, 'reads', stored);
    if (!record || record.owner !== owner) return undefined;
    if (Date.now() - record.savedAt > READ_CACHE_MAX_AGE_MS) return undefined;
    if (url.split('?')[0] === '/api/tasks') {
      const day = new URL(url, 'http://device.invalid').searchParams.get('date');
      const entries = await pendingEntries(owner);
      return currentOwner === owner ? overlayPendingOutcomes(record.data, entries, day) : undefined;
    }
    return currentOwner === owner ? record.data : undefined;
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
      if (record.owner === owner && !isProtection(record)) await tx('reads', true, (s) => s.delete(record.key));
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
      await writeDeviceRecord('outbox', entry.owner, merged.id, merged);
      return merged;
    }
  }
  if (existing.length >= OUTBOX_LIMIT) {
    throw new Error('Too many changes are waiting to sync on this device.');
  }
  await writeDeviceRecord('outbox', entry.owner, entry.id, entry);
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
  if (!storageAvailable() || !currentOwner) return false;
  const classified = classifyMutation(method, url, body);
  if (!classified) return false;
  try {
    await enqueue({
      id: crypto.randomUUID(),
      owner: currentOwner,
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
  await writeDeviceRecord('outbox', entry.owner, entry.id, entry);
}

type SendResult =
  | { outcome: 'confirmed' }
  | { outcome: 'retry'; status: number | null }
  | { outcome: 'conflict' }
  | { outcome: 'drop' }
  | { outcome: 'paused' };

async function sendEntry(entry: OutboxEntry): Promise<SendResult> {
  if (await protectionRecord(entry.owner) && !ownerKey(entry.owner)) return { outcome: 'paused' };
  if (currentOwner !== entry.owner) return { outcome: 'paused' };
  let response: Response;
  try {
    const body = { ...entry.body };
    if (entry.kind === 'dump' && !body.capturedAt) body.capturedAt = new Date(entry.createdAt).toISOString();
    if (entry.kind === 'finance-entry' && !body.date) body.date = new Date(entry.createdAt).toISOString();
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
    if (entry.failure) continue;
    if (entry.nextAttemptAt > Date.now()) break; // strict FIFO ordering
    // Persist "attempted" BEFORE sending: if the app dies mid-request the
    // retry is byte-identical under the same idempotency key.
    const attempted = { ...entry, attempted: true, attempts: entry.attempts + 1 };
    await saveEntry(attempted);
    const result = await sendEntry(attempted);
    if (currentOwner !== owner) return;
    if (result.outcome === 'confirmed') {
      await removeEntry(entry.id);
      confirmedAny = true;
      continue;
    }
    if (result.outcome === 'paused') {
      // Signed out / session expired: keep everything for the same owner
      // to sync after signing back in. Never replay under another owner.
      await saveEntry({ ...attempted, nextAttemptAt: Date.now() + 60_000 });
      break;
    }
    if ((entry.kind === 'finance-entry' || entry.kind === 'dump') &&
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
      const resolved = entry.kind === 'routine-outcome'
        ? await reconcileOutcome(attempted)
        : true; // idempotency-key conflict = already recorded server-side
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
    try { localStorage.setItem(LAST_SYNC_KEY, String(Date.now())); } catch { /* ignore */ }
    await invalidateReads();
    emit('crystrack-offline-confirmed');
    emit('crystrack-activity-updated');
    emit('crystrack-crystal-updated');
  }
  await publishPending();
  const remaining = (await pendingEntries(owner).catch(() => [])).filter(entry => !entry.failure);
  if (remaining.length) {
    const nextAt = Math.min(...remaining.map((e) => e.nextAttemptAt));
    scheduleRetry(Math.min(5 * 60_000, Math.max(5_000, nextAt - Date.now())));
  }
}

/** Single-flight background sync; safe to call from anywhere, any time. */
export function syncOutbox(): Promise<void> {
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

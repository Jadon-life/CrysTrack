# Offline-first design

CrysTrack is offline-first and always on: no opt-in, no passphrase, no
setup, and no blocking offline UI. The network is always tried first;
local data is a safety net, never a gate.

## What was removed

The previous routine-only design probed `GET /api/tasks/offline/source`
unconditionally on load, turned any non-401 failure into a blocking
"Today unavailable" card, and failed closed when today's daily record was
missing/incomplete. The provider, status card, source/replay/receipt
endpoints and opt-in queue are deleted. Actions left in the old queue are
migrated into the outbox under their original requestId on first run.

## Read cache

Successful GET responses are stored in IndexedDB (`crystrack-offline-first-v1`,
`reads` store), keyed by owner + URL, capped at 120 entries / 7 days.
Cached data is served only on connectivity failure (offline, timeout,
408/429/5xx) — never on 401/403. Pending routine outcomes overlay cached
`/api/tasks` so the device view matches what the user already did, without
inventing revisions, streaks, or rewards. Confirmed writes invalidate the
owner's cached reads.

## Outbox

Only replay-safe writes queue — each carries a server-deduped idempotency
key, which is the no-double-count guard:

- Routine outcomes (`desiredStatus` + `expectedRevision` + `requestId`).
  Unsent changes coalesce to the latest desired status under the original
  key/revision; attempted entries are immutable. A 409 reconciles against
  the fresh day (already-desired = done; otherwise one retry at the fresh
  revision). Desired-state semantics cannot double-count.
- Finance entries (`requestId` receipt id for every flow kind; replay
  returns the persisted entry and never re-adjusts a savings target).
- Dumps (`idempotencyKey`; captured offline, sorted on sync).

Everything else stays online-only and fails as before. Entries are
owner-bound and revalidated before replay; sign-out/account switch purges
device data (sign-out warns first if changes are pending). Sync is
automatic (enqueue, online, focus/visibility, 60s timer, Background Sync
wake-up) with exponential backoff; 401/403 pauses without dropping.

## Service worker shell

`public/sw.js` is network-first for navigations with no timeout race: the
cached shell for a visited URL is served only when fetch actually fails,
so slow-but-working networks always get the live app. It never intercepts
`/api/`, non-GET, or cross-origin requests, never caches auth pages, and
cache-first serves only hashed static assets/icons/backgrounds. No push
handler (push stays paused). Registration failure is silent.

## UI

The only routine offline UI is a small "Saved on this device · N changes
will sync automatically" pill while something is pending, plus an
Offline & sync card in Settings (pending count, last sync, clear device
copy, legacy vault removal). No banners, no "unavailable" walls.

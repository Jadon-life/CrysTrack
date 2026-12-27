# V3 account lifecycle and independent synthetic verification

Status: development evidence only. No account deletion endpoint, hosted operation, or release approval is introduced.

## Exact checkpoint

The Phase 5 candidate at 2520f7f7c1a912bebec438e2c4876075c4a7817d has successful CI run 50220851707. The independent semantic safety audit at 126a9c8bd578d103381011397bf0c2298e6f57cf passed 474/474 application tests and both CI jobs in run 50226199996 and was merged into draft PR #117 at ed5f3c78aaca34869042ad0a1be3f3cf30b29dac. The unchanged 84 development cases still yielded 25/84 exact actions for both models; the supplemental proposal-level audit flagged 29 unflagged financial-risk cases and 31 firm-date discrepancy cases per model. These conservative diagnostic counts need adjudication, are not filing failures, and do not establish population accuracy or promotion readiness.

## Independent database evidence

The scoped GitHub Actions job in .github/workflows/v3-isolated-lifecycle-evidence.yml uses a disposable runner, the existing checksum-verified CLI, fixed loopback project, no connected hosted secrets, and serial integration tests. The job runs only for its dedicated review branch. It does not upload private logs or database archives. It must actually pass before being cited as evidence. It is PostgreSQL 15 synthetic-stack evidence, not managed PostgreSQL 17 or full database-and-Storage restoration evidence.

The catalog-only audit inventories all direct foreign keys referencing auth.users, their delete actions, owner-like columns in application/Auth/Storage schemas, and aggregate configured bucket counts. It refuses target arguments and uses the same guarded local SQL path. The catalog is an engineering aid, not a complete deletion graph: indirect relationships, owner fields under other names, object bytes, external integrations, background writers, receipts, legacy browser copies and retention requirements need separate inventory and testing.

## Deletion implementation acceptance (not yet implemented)

1. Inventory every direct and indirect dependency and record reviewed retain/delete/anonymize decisions. Verify each against privacy requirements; no silent retention or deletion.
2. Require fresh authenticated owner intent and explicit destructive confirmation. Explain export and pending offline data before any irreversible action.
3. Establish a durable owner-scoped deletion state and write barrier that rejects every server, direct database, background, and replay writer for that account. Prove race and replay behavior without weakening RLS or the transactional finance boundary.
4. Delete owner-bound private object bytes with resumable progress, then reconcile metadata and remove reviewed application/receipt/model data in dependency order. Retire Auth only when the remaining steps are safe and retryable. Handle interrupted work and sign-in attempts without resurrecting data. Do not use blind cascade or metadata-only Storage deletion.
5. Keep other accounts and shared data intact. Test two-account denial, a failed object deletion, partial progress, stale sessions, idempotent retries and surviving offline devices. Server deletion cannot erase an inaccessible or disconnected device; communicate this and provide explicit local removal instructions.
6. Rehearse the complete lifecycle on synthetic disposable accounts with representative records in every domain. Verify database absence, Storage byte denial, authentication denial, inability to replay, exact unaffected-owner financial totals and recovery behavior. Do not enable a public endpoint based only on catalog results.

Full independent recovery and owner-operated production backup remain separate release gates. No production records may be queried or altered by this evidence workflow.

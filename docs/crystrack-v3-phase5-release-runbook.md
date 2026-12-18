# CrysTrack V3 release and recovery runbook

Draft PR #117 is the integration candidate. This runbook records operations for a future separately authorized release. Use the latest readiness report for gate status.

## Pin the artifacts

- Candidate source is the final reviewed SHA on `feat/v3-readiness`. Record its exact GitHub Actions run, deployment artifact identity, and ordered migration digests.
- Write-capable recovery source is `d4711830f46eba902e6b89e6ea57c9decef4efc7`. Build it separately using Node 22 or later, `npm ci`, and `npm run build` in `crystrack/`. Retain the immutable artifact and record its build environment identity and checksum before changing traffic.
- The earlier production application at `75dc14b94e66cabd0afe4372df5c607a8866cf36` is unsuitable for write recovery after V3 grants are tightened. The pinned recovery application uses the transactional finance and trusted Dump RPCs. It can process ordinary Dump cards. Legacy reviews that already have a new review version require the candidate application to resume confirmation. Keep those cards pending when using the recovery build.
- Build and rehearse both artifacts against an isolated loopback Supabase target. Two normal Next.js servers and `node scripts/test-write-recovery-local.mjs http://127.0.0.1:3039 http://127.0.0.1:3049` exercise the exact cross-version routes with real local Auth. Use the local start guard and synthetic accounts only.

## Before the approved release window

1. Resolve the blocking gates listed in the readiness report. Record who may authorize beginning, continuing, aborting, and changing traffic.
2. Record the hosted migration inventory and compare schema preconditions to the reviewed migration chain. Include any release-marker migrations and the exact migration digests. Do not skip intermediary steps or assume hosted schema equals the local synthetic bootstrap.
3. Use the owner-operated private backup procedure and record the backup cutoff, writers disabled, encrypted archive identity, object manifest, checksums and access controls. The backup must cover the database and actual private Storage object bytes. Keep credentials and private results outside repository logs.
4. Restore the backup into a separate compatible environment. Check Auth sign-in, relationship integrity, exact ledger and savings totals, private avatars, owner access and second-account denial. Keep the production attestation separate from synthetic evidence.
5. Rehearse the reviewed write barrier against the actual candidate and recovery artifacts. Confirm HTTP writers, background integrations, and direct database writers stop and their transactions drain before migrations. Capture active-lock evidence. Ensure traffic can switch independently of the database.

## Apply and verify during the window

1. Close writes and drain them. Verify the gate from both application/API and database perspectives. Stop if old deployments, scheduled routes, credentials, or background workers bypass it.
2. Apply the exact outstanding migrations in order. Phase 5 adds `0043_legacy_dump_review.sql` and `0044_dump_and_receipt_export.sql` after 0042. Check committed versions and grants after each step. In 0043 the public filing RPC retains its signature, the old implementation moves into a private schema, and the wrapper requires the exact acknowledgment for a reclassified legacy card. In 0044 the original export RPC remains callable by the recovery application.
3. Switch to the candidate while general traffic remains held. Verify release health, Auth, canonical reads, API errors, and the effective denial of prohibited direct writes. Reopen writes for an authorized acceptance account under the approved policy, then verify one harmless task write, transactional finance intent, explicit Dump review, and owner-scoped export. Use fresh request identities for new intents and the original identity for retries.
4. Reconcile the database ledger and destinations against the smoke records and compare error rates. Record exact results and artifact identities before reopening general writes. If verification is uncertain, close writes again and follow recovery.

## Recover or abort

1. Close writes and capture the first observed failure and migration position. Preserve the current database and private object versions. Check whether failed submissions reached their transactional receipts.
2. If a migration transaction aborted, confirm its DDL, data and privileges rolled back. Resolve the cause in the reviewed migration sequence and retry from the first unapplied version. After any committed migration, default to forward fixes or the rehearsed recovery artifact against the upgraded schema.
3. Switch to the pinned recovery artifact while keeping the migrated database, current object state and tightened grants. Verify ordinary finance and Dump writes on the acceptance account. Reissue a lost response using exactly the same request identity and body. Compare reconciled totals and destinations before reopening writes.
4. Keep any legacy Dump card requiring the candidate UI pending. After correcting the candidate, restore its traffic and verify the pending cards and records created during recovery remain available. Retain the recovery artifact until the resumed candidate completes the observation period.
5. If there is data corruption, keep writes stopped and preserve the failed-state snapshot. An authorized restore requires an explicit loss-window and reconciliation decision so post-backup records are accounted for. Never restore across users or overwrite the current database simply to recover application availability.

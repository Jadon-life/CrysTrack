# CrysTrack V3 readiness report

## Executive summary

The integration candidate starts at verified GitHub `main` commit `1e44698cb479614fa54189aab5ffae8932560bad`. It addresses specific offline, Dump, financial replay, and recovery issues. The approved Arctic shell remains the presentation baseline. Commercial launch is blocked by unresolved accounting, recovery, privacy, operational, and product gates.

## Changes and before/after evidence

| Change | Before | Candidate |
| --- | --- | --- |
| Offline shell `eddef9c` | Redirects and query URL results could be saved as navigation shells. Cache writes could outlive the worker event. Clearing shell data also removed recovery assets. | Direct responses cache with event lifetime tracking. Query actions and redirects stay out of shell storage. Clearing app navigations leaves the generic recovery page available. |
| Dump model `e69ce1e` | Owner feedback alone could promote a candidate. The model lookup accepted inherited property names. | The runtime records shadow scores without approving any candidate for promotion. Only registered model versions resolve. The 24-row evaluation pilot reproduces the baseline comparison. |
| Arctic presentation `16601b6`, `6392206` | The emblem sequence took 1.25 seconds after decoding. | The approved hold, movement, and aperture now take 2.4 seconds. The reduced motion bypass and emblem destination remain covered. |
| Offline capture `1e7737e` | Some definitive rejections and conflicts removed unsynced finance and Dump data. Relative dates in queued Dumps used the replay day. | Failed entries stay in the owner’s outbox with a visible count and no automatic retry. Dump proposals resolve relative dates from the captured instant and timezone. Older queued Dumps use their stored enqueue time. A review and recovery UI is still needed. |
| Storage `1d3b829` | Existing integration covered private avatar upload authorization. | A synthetic PNG was downloaded, checksummed, and restored to a second path. A second user could neither read, replace, nor remove the restored object. |
| Finance replay `27a1c7b` | A savings release retry checked today’s balance before looking up its receipt. The default Savings category could also make an identical retry conflict. | An authenticated, owner-scoped receipt resolves first. Insert and replay use the same category, changed submissions conflict, malformed JSON returns 400, and database messages stay out of error responses. |

The candidate branch is `feat/v3-readiness`. Commit `0e3ac62` corrects the evaluation and authenticated browser harness. The first published candidate was `34884cdba39a7aa085c748bbbdffe2ee0ef40480` in [draft PR #117](https://github.com/Jadon-life/CrysTrack/pull/117).

## Prioritized engineering register

| Severity | Workstream and evidence | Acceptance criteria and remaining work |
| --- | --- | --- |
| P0 | Issue #76. Production backup and isolated recovery attestations remain outstanding. The local Storage byte test covers a single object in one local stack. | Owner captures encrypted DB and Storage artifacts. Restore both into a disposable compatible stack and reconcile checksums, metadata, permissions, totals, and identities. |
| P0 | Financial safety. The manual savings writer still checks balances separately from insertion and linked target adjustment. Dump confirmation also uses separate filing and inbox writes. | Implement reviewed atomic persisted receipts and linked effects, with concurrency, lost response, owner isolation, exact decimal, and reconciliation tests. Use a separately reviewed migration if required. |
| P1 | FUT-005. Shell and queue handling improved. The current general IndexedDB cache and queue are owner-scoped, while the older opt-in vault uses encryption. | Design protection for current data at rest, test account changes and real reconnect across tabs, and provide an owner-scoped workflow to inspect, recover, and acknowledge rejected entries. Verify legacy queued finance across midnight. |
| P1 | Dump pilot. Five of six ambiguous cases failed the pilot abstention criterion for each model. | Collect at least 5,000 diverse synthetic examples, document independent labeling and adjudication, freeze a held-out set by pattern family, and evaluate it before approving a model. |
| P1 | Security and product. Auth, RLS, export and AI consent have existing tests. The V3 review does not establish complete isolation coverage for every domain or account deletion. PR #114 covers synthetic recovery disclosure. | Verify A/B isolation for the complete domain matrix, account lifecycle, session rotation, malicious upload inputs, recovery, rate limits, and export/deletion effects. Resolve PR #114 through its existing review path. |
| P1 | Issues #78 and #18. Main already has expense USD authoring and a safe refusal when a valid quote is unavailable. Existing finance tests cover ledger exactness and timezone boundaries. | Verify full USD bill and expense authoring requirements and safe fallback against a real approved quote source. Finish migration inventory and owner release gates. |
| P2 | FUT-001–004. FUT-001 has an approximately 2.4-second approved target. Attached V2 HTML and supervision closeout identify current design and fidelity gaps. They do not specify the revised FUT-002 composition or provide distinct approved FUT-003/004 replacements. | Obtain approved revised references or acceptance criteria for those three items, then compare equivalent states with actual screenshots and keyboard checks. |
| P2 | Commercial foundations. Existing report and export functionality cover some personal workflows. Entitlement, commercial onboarding, support and deletion require product acceptance criteria. | Design/test entitlements without enforcement or live payment. Review onboarding and recovery, define support ownership, and verify account deletion and retention before beta. |
| P2 | Infrastructure. `crystrack/vercel.json` sets `fra1`. Forest asset sizes are approximately 484 KiB desktop and 144 KiB mobile, and the emblem is 32 KiB. | Establish low-end Android and constrained network measurements for bundle transfer, LCP, navigation, API latency, cache reuse and queries. Set health, incident, recovery, and cost budgets before selecting monitoring or hosting changes. |

Historical release and research issues #18, #55, #60 and #63 describe earlier phases. Their open status alone does not establish that a migration is pending. PRs #109–113 and #115–116 already delivered the learning loop and Arctic core, navigation, avatar, amount clarity, Dump date timezone, focus and caret improvements. Keep the V2 checkpoint on its own branch.

## Test evidence

- Verified `main`: `npm run check`, 461 passing tests. GitHub run [49945699707](https://github.com/Jadon-life/CrysTrack/actions/runs/49945699707) passed validation and failed the offline Chromium step. The hosted log download was forbidden. The failure did not reproduce locally on the starting code.
- Candidate synthetic Chromium: `CRYSTRACK_CHROMIUM_PATH=/usr/bin/chromium npm run test:preview` passed at the presentation checkpoint. It exercised 13 routes, the preview write boundary, the fonts and assets, responsive navigation, and Dump review. Actual screenshots cover all eight primary screens at seven viewport sizes in `crystrack/.preview-test/visual/`.
- `CRYSTRACK_CHROMIUM_PATH=/usr/bin/chromium node scripts/test-offline-browser.mjs` passed real offline reloads, fallback and reconnect, shell clearing, the API cache boundary and authenticated encrypted vault round-trip in the loopback browser harness.
- The previously resumed guarded Supabase suite completed on the Arctic V2 checkpoint with 176 passes. Treat it as prior local evidence. The new Storage byte rehearsal passed separately on the V3 branch with two synthetic users.
- Finance receipt and reconciliation checks passed 16 tests. Chromium is the verified browser. Firefox, WebKit and physical devices are unverified.
- The published candidate passed `npm run check` with 463 tests, TypeScript and ESLint. The normal production build passed with loopback Supabase credentials and external integrations blanked. The signed-in Chromium suite passed two-owner Dump isolation, offline Today reload, original Lagos capture dates, offline attendance synchronization and the resulting History entry. The initial harness needed updated Auth and History labels.
- The isolated database restoration step recovered a 409,932-byte PostgreSQL 15.8 archive in 2.46 seconds. It verified owner access, foreign denial, grants, triggers, RPCs, and rejection of a corrupt archive. The enclosing release rehearsal separately failed lock draining and the migration freeze check. This is a successful synthetic database restore step and a separate successful Storage byte rehearsal, with production and combined recovery still unverified.

## Performance and operations

The before and after Git blobs match for the desktop forest (492,954 bytes), mobile forest (145,952 bytes), and CT emblem (29,536 bytes). The Chromium preview verified both fonts and the image variants and reported no horizontal overflow across the screenshot matrix. These measurements do not establish device LCP, transferred JavaScript budgets, p95 latency, or slow network performance.

Monitor health and authentication availability, API error rates, offline queue failures by operation kind, reconciliation discrepancies, and backup age. Use aggregate counts and timings. Keep financial values, Dump text, credentials and account identifiers out of telemetry. Size monthly infrastructure costs from measured requests, function runtime, database storage and compute, Storage/monitoring egress, retained backup bytes, and any approved AI usage. Current synthetic checks used existing tooling without adding a paid service. A priced production estimate needs traffic, retention, provider quotes, and a budget approved by the owner.

## Dump Intelligence metrics

`node scripts/evaluate-dump-pilot.mjs` emits reproducible counts for a versioned pilot at a fixed Lagos clock. The labels were authored during this assignment and need independent review. Exact type lists are scored in order. Field success also requires exact types. A wrong firm result on a deliberately ambiguous case counts as a false positive even though a separate filing confirmation still applies.

| Metric | Live | Candidate |
| --- | ---: | ---: |
| Exact type lists | 11/18 | 11/18 |
| Amount | 9/14 | 9/14 |
| Currency | 4/4 | 4/4 |
| Date | 2/4 | 2/4 |
| Multi-intent lists | 1/2 | 1/2 |
| Appropriate abstention | 1/6 | 1/6 |
| Ambiguous rows with false positives | 5/6 | 5/6 |

No accuracy improvement or independent held-out result is established. Keep both classification weights and the confirmation boundary until independently reviewed data supports a change.

## Recovery, release and required owner actions

1. Follow the existing owner-only [backup checklist](../crystrack/docs/owner-private-backup-checklist.md). In addition to the logical database backup, inventory each Storage bucket/object with its key, MIME, byte length and SHA-256. Download the binary objects through authorized private access and store them encrypted alongside the manifest. Keep private data, keys, and backups out of the repository and CI artifacts.
2. Restore database records into a compatible isolated instance. Restore actual Storage bytes separately and reconcile object keys with the restored metadata and application references. Confirm owner access, foreign denial, byte hashes and aggregate totals before attesting. The synthetic Storage test verifies the per-object procedure. A complete combined restore has a separate release gate.
3. Resolve the P0/P1 rows before a release. Review Nigerian privacy obligations with a qualified adviser, including lawful basis, privacy notices, processor agreements, cross-border processing, retention, access and deletion, breach response, and any registration assessments. Review business, payment provider, consumer disclosures, refunds and complaints before charging users. Obtain owner approval for beta terms, pricing and entitlement rules. No compliance determination is made here.
4. Record the approved Git SHA, CI results, verified backup IDs, target environment identity, monitoring and error escalation contacts. Rehearse rollback in isolation and confirm the previous application revision can read data created by the candidate. If validation fails, stop the release, retain logs and pending data, roll the application back to the approved prior artifact through the owner’s deployment controls, and verify login and read/write smoke tests. Escalate database recovery separately from application rollback.

## Verdicts

- **Personal use:** Candidate for controlled synthetic and owner acceptance testing. Hosted release remains subject to accounting, backup and owner release gates.
- **Private beta:** Hold pending verified recovery, reliable offline replay and recovery, complete cross-account coverage, and support/privacy review.
- **Commercial launch:** Hold. Required legal, billing, monitoring, cost, performance and operational evidence is incomplete.

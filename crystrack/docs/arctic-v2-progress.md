# Arctic V2 continuation

Repository `Jadon-life/CrysTrack`, branch `feat/arctic-v2`, draft PR #110. The verified remote head is `eb0e7ec649e92bdfd4161b6914ef5a1610a6cb37`. The recovery checkpoint is `6412699d7f8cb92d74b0bd89114897a9fb402b82`. The candidate application revision for this report is `910893d12fb2e110336f935cc03cd332979daec4`.

The approved HTML governs presentation. The existing application and database govern authorization and accounting. The separately named V2 specification and continuation report were unavailable. The product description, supervision closeout and original HTML supplied the requirements used here.

## Milestones

- [x] Confirm the repository, branch and remote PR revision. Preserve the working tree in a local checkpoint with a verified bundle.
- [x] Recover the original photograph and emblem. Build and decode the responsive asset.
- [x] Run the normal local build, standard checks, Chromium synthetic isolation suite and Chromium offline recovery.
- [x] Run signed-in local classification, Watchlist, account isolation and offline attendance scenarios.
- [ ] Complete all visual, interaction and performance acceptance gates across the required browsers and dimensions.
- [ ] Verify the separate Cloudflare preview after environment and deployment approval.

## Deviation register

| ID | Status and evidence |
| --- | --- |
| AV2-001 | Original forest and graphite emblem recovered byte for byte. Chromium decoded desktop and mobile assets and selected the 828 px derivative at 390 px. |
| AV2-002 | The reveal uses the reference 280 ms hold, 920 ms travel and 50 ms aperture offset, with the measured header mark as its destination. It skips for reduced motion and removes inert state on interruption. Browser timing evidence belongs with the run logs. |
| AV2-003 | Today retains the single continuous overview and responsive panorama. Exact geometry and pixel gates remain open. |
| AV2-004 | Desktop camera and reduced-motion caption tours are implemented. Browser checks cover dismissal and state restoration. Exact full-tour equivalence remains open. |
| AV2-005 | The overview uses account-date context, assignment counts and an exact daily Wealth aggregate when the local migration is available. The commitment calculation and charts intentionally use real app data. Visual parity remains open. |
| AV2-006 | Today uses the Wealth reference-rate mechanism and the synthetic demo uses a fixed fixture. Hosted provider availability is unverified. |
| AV2-007 | Chromium exercised measured class details, collision avoidance, Escape and pin focus return across the required viewports. The desktop morph is bidirectional. |
| AV2-008 | Chromium tested the mobile sheet. Local database tests cover user-scope and receipts. Signed-in Chromium queued a mark offline and verified Supabase and History on reconnect and privacy from a second account. Hosted behavior and physical devices remain unverified. |
| AV2-009 | Chromium exercised desktop keyboard navigation and mobile More, Dump, Escape and focus return. Exact dock and rail styling remain part of visual acceptance. |
| AV2-010 | Chromium used keyboard selection and confirmed the active day in the This week chart. Exact chart visuals remain open. |
| AV2-011 | The seven-day horizon, existing advanced filters and real Watchlist are exposed. The brief requires rough dates to stay off the calendar. Newly filed rough dates now stay on the Watchlist, and an explicit day files the same item as an assignment. Existing stored assignments keep their dates. Signed-in Chromium verified a rough date, an undated item, date confirmation and idempotent replay. |
| AV2-012 | Goals shows a segmented schedule and real check-in data. Exact panel visuals and interactive comparison remain open. |
| AV2-013 | Calendar uses an inline agenda for the selected day and retains detail access. Exact panel visuals and interactive comparison remain open. |
| AV2-014 | Wealth chart selection is connected to the daily ledger view. Local aggregate validation included 105 matching rows beyond the display cap and isolated owners. Exact chart and ledger visuals remain open. |
| AV2-015 | History uses owner-scoped paged search and exposes attendance activity. Exact timeline visuals and complete interaction comparison remain open. |
| AV2-016 | Reviewed the pre-existing Telegram webhook change separately. It returns 401 before message handling when the configured secret is missing or mismatched. The continuation did not edit the Telegram integration. Hosted configuration and a real bot exchange remain unverified. |
| AV2-017 | Chromium matched the approved forest filter and verified the responsive source. Stable screenshots still differ from the reference. |
| AV2-018 | Chromium saw the synthetic read-only disclosure on all 13 routes. Both Google Fonts loaded from same-origin assets. The synthetic browser attempted zero external requests and the build rejected inventoried writers. |
| AV2-019 | The lint failure was repaired without disabling the class timeline lint rule. |
| AV2-020 | GitHub reports an automatic Vercel deployment for the remote PR head. Local commits are preserved without another push. The existing Cloudflare target was unreachable through the workspace HTTPS proxy. No hosting or hosted database change has been made. |

## Other findings

- Chromium exercised the network-first offline shell and separately verified the legacy encrypted snapshot in IndexedDB with WebCrypto. The former vault UI was retired by the existing production offline flow.
- Local database fixtures now check exact finance row fingerprints around test runs while retaining prior synthetic fixtures. The new attendance and weekly aggregate migrations were applied only to local Supabase.
- The production ML model, classifier, promotion thresholds and personal correction memory were preserved. Browser tests verified personal-only correction recall and shadow scoring. Unit tests exercise promotion and rollback.
- Firefox and WebKit browser downloads were denied by the CDN proxy. Both remain unverified.
- The slower reveal and revised first fold are deferred.

## Reproduce locally

From `crystrack/`, run `npm run local:start` before the database suite and signed-in browser check. See `local-supabase-free.md` for the dedicated local stack.

```bash
npm run check
npm run test:local:db
CRYSTRACK_CHROMIUM_PATH=/usr/bin/chromium node scripts/test-offline-browser.mjs
CRYSTRACK_CHROMIUM_PATH=/usr/bin/chromium npm run test:preview
```

Run `scripts/test-arctic-browser.mjs` with the URL of a running synthetic Chromium test server on loopback. Run `scripts/test-arctic-local.mjs` with the URL of a running normal build pointed at guarded local Supabase. Build the normal and synthetic variants sequentially because both write to `.next`. Keep comparison fixtures, screenshots, run logs and keys outside version control.

To recover without overwriting the worktree, import the checkpoint or candidate bundle into a new local branch. Preserve the current branch and local records. A hosted schema change or remote update requires review of the preview and release configuration.

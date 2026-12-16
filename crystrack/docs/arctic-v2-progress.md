# Arctic V2 continuation

Base revision `eb0e7ec649e92bdfd4161b6914ef5a1610a6cb37` on `feat/arctic-v2`. PR #110 remains a draft. The approved HTML governs presentation. The application and database govern live data and rules.

## Milestones

- [x] Confirm remote branch and PR head, recover assets, and decode original and mobile image files.
- [x] Exercise network-first offline recovery and owner-bound legacy vault encryption in Chromium.
- [ ] Close baseline validation with the full local database, standard checks, build and synthetic browser suite.
- [ ] Verify the opening reveal, Today interactions, attendance and navigation in real browser sessions.
- [ ] Verify all eight screens at the seven required sizes against stable equivalent-data reference states.
- [ ] Run supported browser, accessibility, performance and account-isolation checks.
- [ ] Verify a separately authorized synthetic Cloudflare preview.

## Deviation register

| ID | Working status |
| --- | --- |
| AV2-001 | Original forest and emblem recovered byte for byte. The 828 px derivative and alpha channel decoded locally. Browser network and responsive checks are part of the synthetic suite. |
| AV2-002 | Reveal timing, measured destination, responsive width, focus lock and early cleanup implemented. Timing evidence pending. |
| AV2-003 | Date context and regular, short and compact panorama spacing updated. Equivalent-state comparisons pending. |
| AV2-004 | Timed camera and caption-only tours implemented. The exact class interaction choreography and runtime coverage remain open. |
| AV2-005 | Corrected schedule and assignment totals, momentum arc and daily balance graph. The current ledger endpoint only returns 14 recent entries. Where that slice cannot establish the week, the aggregate is withheld. |
| AV2-006 | Today uses the existing Wealth reference rate. Synthetic rate remains in the preview hook. Live-provider verification pending. |
| AV2-007 | Measured card placement, bidirectional morph and focus transfer implemented. Desktop collision and short-height checks pending. |
| AV2-008 | Added accessible sheet and local attendance migration/API, replay receipts, outbox and History wiring. Real local account-isolation and persistence validation pending. |
| AV2-009 | Rail selection, More active state and keyboard-accessible sheets implemented. Browser validation pending. |
| AV2-010 | Keyboard-operable day bars and tooltips implemented. Browser validation pending. |
| AV2-011 | Selectable horizon and dedicated Watchlist/Submitted views implemented. Browser validation pending. |
| AV2-012 | Weekly goal check-in summary and segmented schedule implemented. Browser validation pending. |
| AV2-013 | Calendar selection updates the inline agenda and retains explicit detail access. Browser validation pending. |
| AV2-014 | Wealth bars and weekly record share selected day and flow. Ledger completeness remains limited by the current endpoint. |
| AV2-015 | Search goes through the owner-scoped paged History route. Search results open relevant timeline groups. Browser validation pending. |
| AV2-016 | Open. The bundled fail-closed Telegram policy needs an independent review. |
| AV2-017 | Exact Arctic forest filter and compact crop restored. Browser computed-style check added. |
| AV2-018 | Synthetic disclosure restored and browser scope checks retained. Full suite validation pending. |
| AV2-019 | Removed the memoization that failed the React compiler lint gate. Standalone lint passed at the baseline fix. |
| AV2-020 | Open. Prior branch pushes triggered Vercel previews. Confirm deployment isolation or approval before another remote update. |
| Offline recovery | Chromium passes network-first shell recovery and separate browser-based legacy vault encryption checks. The former passphrase screen was retired by the production offline flow. |
| Database baseline | Corrected bill/CSV finance clock and provenance expectations. Daily suite finance checks compare full row fingerprints across a run so retained local fixtures need no reset. |

## Resume locally

From `crystrack/`, run `npm run check`, `CRYSTRACK_CHROMIUM_PATH=/usr/bin/chromium npm run test:preview`, and `CRYSTRACK_CHROMIUM_PATH=/usr/bin/chromium node scripts/test-offline-browser.mjs`. Run the local database suite using the guarded workflow in `local-supabase-free.md`. Keep synthetic and normal builds sequential because both write to `.next`.

Capture reference and app views locally. Use fictional values when comparing and keep the supplied private reference documents, traces, credentials and personal data outside Git. For rollback, use the named base revision or revert the relevant continuation commit after review. Local candidate migrations need separate authorization for hosted use.

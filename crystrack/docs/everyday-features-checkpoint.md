# Everyday capture, money entry and quiet reminders

Implementation checkpoint: 19 December 2026.

Branch: `feat/everyday-capture-money-reminders`, based on
`ad139424c48a1ba280c51d11aac42242d1ac0533` from
`experiment/dump-temporal-constraints`.

## User-facing changes

### Everyday Dump input

`paid 1,600 for data and 900 for lunch.` produces two separate completed-expense
proposals with amounts 1,600 and 900. The same purchase context supports
`aid 1,600 for data and 900 for lunch.` as a cautious reading of “paid”. The review
shows the original segment and the suggested reading. Confirmation still controls
filing, and cancellation uses the existing acknowledged cancellation flow.

Corrections are a small contextual list at action positions, not a general text
rewriter. Names, course codes and uses such as “financial aid” are preserved.
Negation, uncertainty, third-party attribution and missing financial amounts still
require the existing review protections. Coordinated expenses can share a stated
currency without sharing their separate amounts. Foreign-currency Dump filing
continues to direct the owner to Wealth's currency-aware entry flow.

The focused everyday regression file contains 25 tests. This is practical coverage
of the agreed cases, not a claim of complete language understanding or a newly
trained model.

### Quiet Push and Telegram reminders

Settings offers Off, Push, Telegram, or both, plus category choices and quiet hours.
Delivery requires a saved opt-in. Quiet hours default to 22:00–07:00 in the saved
scheduling timezone and include urgent items. Due reminders are grouped, completed
items are rechecked, and acknowledged channels are not deliberately resent during
retries. Routine money-entry confirmations and repeated task follow-ups are absent.

Automatic urgent WhatsApp-to-Telegram alerts respect the same channel and quiet-hour
choices. Explicit bot commands and requested import replies remain direct replies.
Push checks the currently signed-in owner before display or opening. Logout clears
local consent, revokes this browser's subscription and closes existing notices
without removing the offline worker.

Activation steps, retry limits and provider-delivery limitations are recorded in
[quiet-notifications.md](quiet-notifications.md).

### NGN and USD authoring

Wealth entry forms accept NGN or USD across ordinary money entries, savings targets,
debts, repayments, expected money, budgets, bills and bill payments. Dollar input
requires confirmation of the quote and naira book value. Original source amount,
currency, rate and confirmation are saved atomically with the accounting write and
retained through retries and owner exports.

The authoritative ledger remains NGN. Dollar source amounts are distinct from the
header's current **USD estimate**. This change does not create independent dollar
wallets or automatically revalue a saved debt or recurring plan. See
[wealth-input-currency.md](wealth-input-currency.md) for the accounting contract.

### Four compact shortcuts

| Currency | One row of four amounts |
| --- | --- |
| NGN | ₦500 · ₦1,000 · ₦2,000 · ₦5,000 |
| USD | $5 · $10 · $20 · $50 |

A tap fills the field only. Changing currency clears the prior amount and
conversion confirmation. The shared entry dialog is portalled above the mobile
navigation, has an internally scrolling body, and preserves reachable controls on
small screens.

## Validation

- Full unit suite: **663/663 passed**, no skipped or cancelled tests.
- TypeScript and ESLint passed; production-mode builds also perform TypeScript
  checking.
- Isolated SQL: **19/19 scenarios passed** on PostgreSQL 17.5 through PGlite 0.3.14,
  with the 39-file synthetic migration inventory. Existing migration files were
  left unchanged. Tests cover atomic source writes and retries, tamper rejection,
  owner isolation, legacy edit/replay behavior, immutable payments, v2/v3 export
  compatibility, reminder claims, quiet hours, completion, duplicate dispatches
  and channel retry state.
- Real Chromium offline checks passed for cached navigation, encrypted reopening,
  rejected capture retention and cross-account denial.
- The normal production build and synthetic Preview build both passed. The normal
  build used the CI's placeholder configuration, without a hosted database.
- The full synthetic Preview browser gate passed across 13 routes and desktop,
  tablet and phone layouts. All 53 inventoried API writer files remained guarded;
  client artifacts contained none of the hosted credential/URL test markers.
  Browser errors and external browser requests were both zero. The restored
  Privacy & Data panel and blocked integration setup were exercised.
- The new UI flow passed at 320×640, 390×850 and 1280×850: four shortcuts in one
  row, no save from a shortcut, explicit USD confirmation, preserved source
  values and an unobstructed Save button. The reminder settings and exact “aid”
  example passed at 390 px, including original wording, both expense amounts,
  correction explanation, no automatic filing and acknowledged cancellation.

The SQL engine uses synthetic Auth/Storage definitions and serial connections.
These results do not establish hosted Supabase compatibility, real Auth/Storage
recovery, concurrent provider behavior or real-device notification delivery.
The UI harness intercepts writes as synthetic fixtures; the actual Preview server
continues to reject financial writes.

Useful commands from `crystrack/`:

```sh
npm test
npm run typecheck
npm run lint
npm run build
npm run test:preview
node scripts/test-offline-browser.mjs
node scripts/test-everyday-ui.mjs http://127.0.0.1:3086
```

The last command requires a running loopback synthetic Preview. Playwright can use
an installed Chromium through `CRYSTRACK_CHROMIUM_PATH`. The optional isolated SQL
runner is `scripts/test-everyday-sql.mjs`; point `CRYSTRACK_PGLITE_ROOT` at a separately
installed `@electric-sql/pglite` module. No application dependency was added for it.

## Release status

New migrations are `0045_wealth_source_currency.sql` and
`0046_quiet_notifications.sql`. Applying them, setting provider credentials and
enabling the scheduler belong to the approved release process. The new authoring
path reports a missing migration instead of silently discarding source currency.

PR #117 remains a separate draft at
`3ada4ab855b2bae815f47265d03310ee4380fc89`. The existing private backup/restore and
hosted compatibility gates remain unresolved. This implementation does not attest
to those gates and did not change production.

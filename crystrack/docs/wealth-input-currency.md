# Wealth entry currency and compact amount shortcuts

## What the owner can do

Money entries, savings goals, debts, repayments, expected money, monthly budgets, recurring bills and bill payments accept NGN or USD. Each amount control has four buttons in one row:

| Input currency | Quick amounts |
| --- | --- |
| NGN | ₦500 · ₦1,000 · ₦2,000 · ₦5,000 |
| USD | $5 · $10 · $20 · $50 |

Tapping a button only fills the field. It never saves a record. Changing currency clears the amount and its prior conversion confirmation. Decimal text is validated and money conversion uses integer minor units and a fixed-point quote with half-up rounding.

For USD, the control shows the proposed NGN book value and exchange rate. The owner checks the conversion confirmation before saving. The original dollar amount, exact NGN amount, rate, quote timestamp and confirmation timestamp are retained as structured metadata. Expected-money ranges preserve both endpoints. Confirming a changed amount requires a new confirmation.

## Accounting meaning

The authoritative ledger remains **NGN**. This change adds durable dollar authoring and source records; it does not create independent dollar wallets or execute currency exchanges. The Wealth header's dollar toggle continues to show an indicative valuation of the NGN ledger at the current reference rate, now labelled **USD estimate**. That estimate is distinct from the original dollar amount shown with an individual entry.

A saved budget or recurring bill edited without changing its amount retains the original USD input and the previously confirmed NGN book value, even if today's reference rate differs. Changing its amount uses a newly reviewed conversion. Recurring bills remain fixed NGN plans; the UI explicitly explains that exchange-rate changes do not automatically revalue the plan. Each actual bill payment has its own entered amount and confirmation. Debts and savings targets also retain their original inputs while their balances continue to reconcile in NGN.

The current API quote must be valid and non-stale to approve a new USD input. NGN entries do not require a quote. An already-confirmed payload keeps its exact quote during a retry so that losing a response cannot silently change the accounting amount or create another entry.

## Persistence and compatibility

Migration `0045_wealth_source_currency.sql` adds private source metadata and request receipts in `crystrack_finance_write`. The authenticated `wealth_currency_submit` wrapper calls the existing authoritative accounting writers and saves source metadata in the same database transaction. Neither direct table writes nor a separate follow-up network request can attach source metadata.

The owner and request ID bind the accounting payload and original source values. Exact retries return the saved result; changed requests conflict. A pre-existing legacy budget/bill receipt cannot be used to attach new dollar provenance to an existing or subsequently edited plan. Original bill-payment rows retain their existing immutability guard.

Read wrappers enrich the ordinary overview, budget and bill responses. Ownership stays enforced by the existing readers and private metadata joins. Old readers remain available for the pinned recovery application. If a recovery client changes an NGN book amount, a trigger clears the now-obsolete original source metadata rather than showing a mismatched dollar amount. Owner account exports include structured source records and source receipt identities.

The application can read older schemas using existing read RPCs when the new read wrapper is unavailable. New authoring controls require migration 0045; failure is reported and never silently falls back to dropping source metadata. This migration has not been applied to production by this task.

## Focused validation

`tests/wealth-source-money.test.mjs` exercises exact conversions, original-source retention, changed amounts and ranges, malformed inputs, stable retries and the actual shortcut/control callbacks. Existing currency, budgeting, billing and report tests cover the surrounding accounting contracts. The integration checkpoint additionally validates migration application, atomic replays, tampered source math, owner isolation, immutable bill payments, recovery edits and source exports on an isolated PostgreSQL engine.

Production migration and deployment remain separate release actions under the V3 runbook. This document replaces the historical Issue #78 description that stored dollar input only in notes or discarded it for budgets and bills.

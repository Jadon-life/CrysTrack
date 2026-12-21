# Task-deadline parser checkpoint — do not merge or deploy

Baseline: 21a2d8714e703b19c204d5e97fad34474f2c5cba (production main).
User-reported issue: "I need to get a Mathematics textbook latest on the 7th of January" was a tentative scheduled date, with date words retained in the title. On a December 3 capture the production parser actually returns December 7 because the bare ordinal outranks the full named date.

This checkpoint fixes full named calendar-date precedence, day/month order, year rollover, invalid calendar dates, adjacent weekday conflicts, approximate named dates, title cleanup, and a preliminary dateRole inference for common inclusive deadline cues. The actual sorter was transpiled and executed in isolation with TypeScript 5.0.4 against 16 cases using each of the two unchanged weight sets: 32/32 focused checks passed. These are not full repository or browser results. The regression file records the same cases.

**Release blocker: this is only the parser checkpoint.** dateRole is not yet persisted or consumed by production filing. The current task confirmation route creates a bounded schedule and occurrence for a firm date, and its daily outcome RPC only allows changes on the eligible open local day. That is not a real deadline workflow. Do not merge even if CI passes. Do not relabel a scheduled occurrence as a deadline and call it fixed.

Complete the end-to-end task deadline lifecycle: preserve date role and certainty from the capture through review and explicit confirmation; distinguish due-only tasks from scheduled execution and daily recurring tasks; allow one-off completion any time before or after the due date, overdue display, stable idempotency and owner isolation; no invented deadline times, no daily missed records for an unscheduled task, no unsolicited reminders. Use existing storage/contracts where genuinely suitable; if a narrow schema migration is needed, prepare and test in isolation, not production. Keep pre-existing schedules and records unchanged. Review date parsing limits including common abbreviated months, conflicting dates, and the exclusive meaning of "before"; avoid guessing. Verify current type classification does not turn an ordinary task into an assignment solely because of a deadline cue.

Use one bounded implementation pass and comprehensive focused tests before opening a release PR. No retraining, redesign, production mutation, or unrelated V3 migrations.

## Lifecycle continuation

The parser-only warning above describes the original checkpoint. Migration
0034_task_deadlines.sql is required before enabling the new confirmation path.
It adds nullable civil dates and one-off completion state on recurring_tasks.
No existing schedules are converted. Apply only to an isolated test stack for
review. The normal hosted migration and backup gates still apply.

A confirmed deadline appears on its civil day and remains actionable earlier
and later. Tentative dates stay off the calendar. New scheduled one-off tasks use the same atomic civil-date filing path as deadlines, but cannot be completed before their scheduled day. Existing recurring schedules and historical occurrences remain unchanged. The one-off revision prevents a stale completion
from undoing a later change. Completion and its history event commit together.

For a signed-in rehearsal, use the guarded local setup in local-supabase-free.md,
start the normal local app with synthetic credentials, and run
`node scripts/test-deadlines-local.mjs http://127.0.0.1:3013` with the actual
loopback port. This creates synthetic accounts and uses no hosted services.

### Preview write review

PATCH /api/tasks changes the authenticated owner's dated task and its history
through set_dated_task. It requires a revision and desired completion state.
The function uses invoker privileges, RLS, auth.uid() and a locked task row.
The generic preview fence rejects this non-GET request before authentication
or mutation. The preview writer inventory includes both POST and PATCH.

### Release compatibility correction

Production revokes direct task_occurrences writes and enforces daily_occurrence_guard. New dated one-offs never write to that table or create synthetic daily evidence. Today, Tasks and Calendar use the existing authenticated set_dated_task RPC and the owner-local day eligibility check. Firm scheduled tasks are eligible on or after the named day; deadlines can be completed early. No permissions are widened. A cleared review date is sent as null. A signed-in CI rehearsal is still mandatory before release; do not interpret a mock-only pass as hosted verification.


### Current stable test-toolchain alignment (2026-12-21)

- Supabase CLI pinned to stable 3.7.0 (v4 remains pre-release); CLI v3 requires [local_smtp] instead of [inbucket].
- Local Supabase PostgreSQL major set to 17 to match production PostgreSQL 17.6; CLI 3.7.0 currently ships Postgres 17.12.0.009. We deliberately do not move production to PostgreSQL 19 as part of this feature.
- Node.js CI/runtime set to 26.x (Active LTS; Vercel supports it).
- GitHub Actions checkout/setup-node/upload-artifact upgraded to verified immutable release SHAs.
- Next.js, TypeScript and Playwright application dependency upgrades remain a separate compatibility PR; do not mix them into this database feature.

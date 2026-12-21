# Quiet reminders production release

This migration-backed release reuses the existing Push and Telegram infrastructure, explicit per-owner consent, notification preferences, quiet hours, and grouped transport. The Supabase scheduler already runs every minute and targets the production CrysTrack URL through Vault; no new scheduler or provider credential is required.

Database prerequisites:
- Migration 0031 creates owner-scoped class attendance and its authenticated write RPC. The enum addition is applied and committed separately before the transactional remainder.
- Migration 0033 grants the service role only the columns needed to suppress completed task/class reminders.
- Migration 0033 also revokes anon/authenticated access to two historical repair snapshots and enables RLS without deleting their contents. The service role remains available for owner-controlled recovery.

The dispatcher no longer invokes daily recovery. Off and quiet-hour paths perform no database RPCs. Task/class completion checks fail closed if the required read is unavailable. Assignment and bill claims use existing owner-scoped database functions. Reminder delivery remains opt-in; production preference inventory showed no enabled Push or Telegram opt-ins at release preparation, so deployment does not broadcast alerts to existing accounts.

Grouping is per owner/channel/dispatcher invocation; concurrent invocations can divide a group. Existing unique delivery keys suppress duplicate acknowledged occurrences, but external provider acknowledgement cannot guarantee exactly-once delivery. Legacy assignment claim windows and retry semantics remain unchanged.

No finance schema, structured USD storage, V3 migration bundle, or unrelated daily-record repair is included. No user data rows are deleted or rewritten by migrations 0031 or 0033.

# Migration-free reminder candidate (production main 4237efa)

Reuses PR #122's policy, explicit device consent, owner authorization, private Telegram linking, and grouped transport. Existing assignment and bill claim/finish functions and reminder_deliveries keys are retained. No SQL, migrations, provider settings, scheduled jobs, finance routes or production aliases change.

This is a draft, not a delivery attestation. Grouping is per owner/channel/dispatcher invocation; concurrent invocations can divide a group. Existing unique claim keys suppress duplicate acknowledged occurrences, but external provider acknowledgment cannot be made exactly-once. Legacy assignment claim windows remain unchanged; missed windows are not replayed after quiet hours. The current owner's channel overrides old per-assignment channel selection; legacy partial retry behavior remains limited by old claim semantics. Read failures for daily task completion or class attendance suppress that reminder. Repository migrations restrict service-role reads of those tables; hosted access must be verified before calling those categories operational. The stronger PR #122 database claims and structured USD storage remain separate.

Opt-in defaults to Off; existing subscriptions and bot connections alone do not authorize scheduled notifications. The dispatcher no longer invokes daily recovery, including for opted-in owners. Existing daily_context calls on normal app access still recover elapsed days and apply pending scheduling-timezone transitions; this notification route no longer performs those operations in the background. Off and quiet-hours paths invoke no database RPCs.

Hosted schema access, scheduler configuration and actual provider delivery are separate release checks and have not been attested by this branch. Do not send synthetic alerts to real users or expose provider credentials. This backport contains no database migration.

Required verification: focused mock and owner-bound service worker tests, full CI, signed-in browser and actual device testing. This branch has not run hosted delivery tests.

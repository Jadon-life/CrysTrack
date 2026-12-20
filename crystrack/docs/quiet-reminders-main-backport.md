# Migration-free reminder candidate (production main 4237efa)

Reuses PR #122's policy, explicit device consent, owner authorization, private Telegram linking, and grouped transport. Existing assignment and bill claim/finish functions and reminder_deliveries keys are retained. No SQL, migrations, provider settings, scheduled jobs, finance routes or production aliases change.

This is a draft, not a delivery attestation. Grouping is per owner/channel/dispatcher invocation; concurrent invocations can divide a group. Existing unique claim keys suppress duplicate acknowledged occurrences, but external provider acknowledgment cannot be made exactly-once. Legacy assignment claim windows remain unchanged; missed windows are not replayed after quiet hours. The current owner's channel overrides old per-assignment channel selection; legacy partial retry behavior remains limited by old claim semantics. Read failures for daily task completion or class attendance suppress that reminder. Repository migrations restrict service-role reads of those tables; hosted access must be verified before calling those categories operational. The stronger PR #122 database claims and structured USD storage remain separate.

Opt-in defaults to Off; existing subscriptions and bot connections alone do not authorize scheduled notifications. Verify hosted schema, scheduler and actual provider delivery before merge/activation. Do not send synthetic alerts to real users or expose provider credentials. No migration or schedule activation is authorized by this backport.

Required verification: focused mock and owner-bound service worker tests, full CI, signed-in browser and actual device testing. This branch has not run hosted delivery tests.

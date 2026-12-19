# Quiet Push and Telegram reminders

## User behavior

Settings → Reminders has Off, Push, Telegram, or both. Reminder delivery starts only after the owner explicitly saves an enabled channel. Connecting Telegram or granting browser permission alone does not enable the scheduler. Every selected channel must be configured and connected before claims begin, so incomplete setup does not exhaust reminder attempts. Existing preferences without the new notification policy remain opted out.

The owner can enable classes, assignments, timed tasks, opted-in bills and goal deadlines separately. Goal notifications start off. New task reminders also start off and need a preferred time. New assignments use one advance reminder (24 hours by default); the editor selects one offset. If an older assignment has several offsets, quiet delivery uses the earliest advance reminder once. Task follow-ups, untimed task pings and evening nags are not dispatched. Goal check-ins stay in the app.

Quiet hours start at 22:00–07:00 on first setup, in the saved scheduling timezone, including urgent items. Still-upcoming reminders can be delivered after quiet hours. Past classes/tasks/deadlines do not generate a backlog. Bills retain their existing reminder window beginning at 09:00 on the due day; no payment is inferred. Completed assignments/tasks, recorded attendance and paid/cancelled bills are revalidated at claim time.

Each scheduler invocation groups an owner's due items into one message per selected channel. Repeated invocations reuse stored per-occurrence delivery keys; partial retries target only unsent channels. Push notifications are silent, use stable grouping tags and do not re-alert when replaced. Telegram reminders are silent private-chat messages. Existing automatic urgent WhatsApp listener alerts also honor Off, the selected Telegram channel and these quiet hours; an urgent flag does not bypass them. Explicit bot commands and owner-requested import replies remain direct responses. Multiple devices can each receive the Push batch; choosing both channels intentionally produces one copy on each channel.

## Required activation (not performed by this change)

1. Apply migration `0046_quiet_notifications.sql` only through the existing approved backup, compatibility and deployment gates. The migration adds service-role-only lease and claim functions and a private lease table. It does not opt existing users in or send anything.
2. Configure the existing `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, server-only `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (a valid `mailto:` contact or HTTPS URL). Use HTTPS. Keep private keys server-side. Generate a key pair with the existing `web-push` package; never commit it.
3. For Telegram, configure `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` and the app URL. Use the existing authenticated owner-only setup path for the webhook. Linking accepts only private Telegram chats. Each user opens their personal short-lived connection link and taps Start.
4. Configure a scheduler to call `GET` or `POST /api/reminders/dispatch` every five minutes with `Authorization: Bearer <CRON_SECRET>` (or the existing `x-cron-secret` header). The endpoint fails closed without the secret. Configure it only on the approved deployment. No scheduler, provider credentials, webhook or production setting was changed by this implementation.
5. Each user chooses and saves the desired channel, then taps **Enable Push** or **Connect Telegram**. Browser permission is requested only from that button. On iPhone/iPad, use the installed Home Screen web app where required by the browser. Unsupported/blocked permissions show a visible setup error.

Push reuses `/sw.js`. Its network-first navigation, API exclusion, auth-cache exclusion and offline outbox behavior are preserved. The worker displays a payload only when its owner ID matches the device’s explicitly enabled consent marker in IndexedDB. Unknown or unreadable consent fails closed. Before showing or opening a notification, a no-store authenticated check also verifies the current signed-in owner and saved Push choice. This prevents old-account messages after logout even if local storage and transport revocation all failed; an unavailable network/session causes the notification to be dropped. Disabling Push or signing out clears that marker before remote revocation, revokes this browser's subscription and closes its notifications (even if the subscription has expired); it does not unregister the offline worker. Server subscription endpoints are limited to supported browser push-service hosts, with key-shape checks.

## Validation and limits

`node --test tests/quiet-notifications.test.mjs` exercises opt-in, channels, saved-zone quiet hours, batching, scheduler authorization, deduped mock Telegram sends, safe Push endpoints/keys and worker click behavior. Existing offline worker tests now require the new isolated Push handler while retaining their navigation and cache protections. Database claim tests must run on the isolated synthetic stack; production delivery is not part of these tests.

The database lease serializes one owner's batch for two minutes. Source claims are revalidated under database locks; completion after an external delivery has already started cannot retract that delivery. External providers do not provide exactly-once delivery: a process crash after provider acceptance but before saving the acknowledgment may allow a later retry. Attempts are bounded at three, while existing bill semantics remain at most one external attempt per occurrence. If one Push device acknowledges a batch, the channel is treated as sent to avoid repeating it on successful devices; another offline/broken device may miss that batch. A five-minute Push TTL prevents stale queued pings after a long offline period. These limits are preferable to pretending notifications are guaranteed.

Provider documentation checked during implementation:
- https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe
- https://core.telegram.org/bots/api#sendmessage

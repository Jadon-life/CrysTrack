# CrysTrack Listener — Android WhatsApp companion

A ₦0, sideload-only Android app that watches WhatsApp notifications for the
class groups **you select**, captures them silently for CrysTrack's digest,
and fires an ASAP alert only when a message changes what you must do soon
(venue change, cancelled/moved class, deadline, your name).

**What it never does**

- Friends/family one-to-one chats: never read, never stored, popups untouched.
- Unselected groups: discarded instantly; text is never stored or logged.
- No media, no files, no message history scraping — notification text only.
- No account, no paid service, no credentials baked into the APK.
- Kill switch in the app stops all capture immediately.

**iPhone note:** iOS has no notification-listener API, so this companion is
Android-only by platform design. iPhone parity stays in CrysTrack core via
the digest + share-sheet/export import — the listener is an Android bonus,
not a requirement for the product to work.

---

## How it works

1. `WhatsAppListenerService` (Android `NotificationListenerService`) receives
   WhatsApp (`com.whatsapp` / `com.whatsapp.w4b`) notifications.
2. It keeps only **group** conversations (`android.isGroupConversation`) whose
   name you selected in settings. Everything else is dropped in the callback.
3. Selected messages go into an on-device text-only queue (max 500 items,
   2,000 chars each, deduped — WhatsApp reposts don't double-alert).
4. `UrgentDetector` scores course code + venue/change/deadline/name signals,
   with false-alarm guards for jokes (😂, "just kidding"), questions
   ("is there class today?"), and "no change / venue remains" updates.
   Urgent → immediate local notification quoting the message, with the
   reasons and a plain confidence label (Sure / Fairly sure / Not sure).
5. `SyncJobService` (JobScheduler, ≥15 min, network-required, persisted)
   batches the queue to CrysTrack's listener-sync endpoint **only if you
   configure an HTTPS endpoint + token** (created in CrysTrack → History →
   WhatsApp digest → Live capture). Placeholder default = sync off, data
   stays on phone.

### Silent-but-posting selected groups

A listener cannot mute another app's notifications per-group. Two routes:

- **Recommended:** long-press a WhatsApp group notification → Settings →
  set **Group notifications** to **Silent**. Group messages then post to the
  shade with no popup/sound (silent-but-posting), one-to-one chats keep
  normal popups, and this app re-alerts only urgent selected-group messages.
  Trade-off: *all* groups go silent, not just selected ones — which matches
  the 999+-messages problem anyway; unselected groups simply never re-alert.
- **Experimental toggle** in the app: cancels the selected group's WhatsApp
  notification and reposts a silent copy, leaving other groups' popups
  alone. Trade-off: that notification loses WhatsApp's reply/mark-read
  buttons. Off by default.

Do **not** mute groups inside WhatsApp itself: a WhatsApp-muted group may
stop posting notifications entirely, and then there is nothing to capture.

### Do Not Disturb

Off by default = alerts respect DND (an urgent message during DND posts
silently and says so). Breakthrough needs **both**: the in-app toggle **and**
DND policy access granted in system Settings. Either one alone does nothing.

### Battery

Text-only, no polling, no wakelocks, unselected messages discarded in the
callback, sync batched. Still whitelist the app (in-app button) and, on
Tecno/Infinix/Xiaomi, enable Autostart — aggressive OEM killers are the
usual reason a listener silently stops.

### Honest limitations

- Only what WhatsApp puts in a notification is visible: no history, no
  undownloaded media/files, edited/deleted messages may already be captured,
  and if WhatsApp doesn't post (muted in-app, phone off, app killed) nothing
  is captured. Materials/files still come via export/share into CrysTrack.
- Group matching is by exact group name (case/spacing-insensitive). If a
  group is renamed, re-select it.
- False alarms are reduced, not eliminated: a joke with no joke markers can
  still alert, and a real announcement in odd wording can be missed. Every
  alert quotes the original message so you can judge in one glance.

---

## Build (free)

### Option A — Android Studio (easiest)

1. Install Android Studio (free) from developer.android.com.
2. Open this folder, let Gradle sync (downloads AGP/Kotlin/JUnit, free).
3. Build → Build APK(s), or run `./gradlew :app:assembleDebug`.
4. APK: `app/build/outputs/apk/debug/app-debug.apk`.

### Option B — command line only

```bash
# JDK 17 + Android command-line tools (free), then:
sdkmanager "platforms;android-34" "build-tools;34.0.0"
echo "sdk.dir=$ANDROID_HOME" > local.properties
./gradlew :app:assembleDebug        # APK
./gradlew :app:testDebugUnitTest    # unit tests (detector + filter)
```

No AndroidX/Compose/WorkManager dependencies — framework APIs only, so the
build is small and the APK is tiny. A debug-signed APK sideloads fine; for a
release build create your own free keystore with `keytool` and add a
`signingConfig` (never commit the keystore — `.gitignore` already excludes it).

## Install on your phone (sideload, free)

1. Copy `app-debug.apk` to the phone (USB, Bluetooth, or send it to yourself).
2. Tap it → allow "Install unknown apps" for your file manager/browser when
   Android asks → Install. Play Protect may warn because it's not from Play;
   choose "Install anyway" (it's your own build from this source).
3. Open **CrysTrack Listener** → allow notification permission.
4. Tap **Open Notification Access settings** → enable CrysTrack Listener.
   - **Restricted settings (Android 13+):** if that switch is greyed out,
     go to Settings → Apps → CrysTrack Listener → ⋮ → **Allow restricted
     settings**, confirm, then return and enable Notification Access.
5. Turn on **Discovery mode**, wait for a message in each group you want,
   tick those groups, turn discovery **off** (or add group names manually).
6. Enter your first name + course codes, save.
7. Set WhatsApp **Group notifications** channel to **Silent** (above).
8. Whitelist battery (in-app button) + OEM Autostart if applicable.
9. Optional: in CrysTrack → History → WhatsApp digest → Live capture,
   create a listener token, then paste the endpoint + token (step 6 in the
   app) for batched sync. Until then everything stays on-device. The token
   is shown once, stored server-side only as a hash, scoped to WhatsApp
   sync only, and revocable in CrysTrack any time.

## Sync API contract (implemented in CrysTrack)

```
POST https://<your CrysTrack>/api/whatsapp/listener-sync
Authorization: Bearer ctw_<token created in CrysTrack History>
Content-Type: application/json

{ "messages": [
  { "group": "MTH101 Class Group", "sender": "Class Rep",
    "text": "Change of venue, now at LT2", "timestamp_ms": 1734000000000,
    "urgent": true, "dedupe_key": "123456" }
] }
```

- `2xx` = accepted (or already-known duplicates): those items leave the
  local queue. The server digests the batch in memory and stores only the
  digest (announcements with short quotes, topics, material pointers) plus
  salted dedupe hashes — never a raw transcript, never media.
- `401/403` = token revoked/expired/wrong: the app stops retrying until you
  save fresh settings; the queue is kept.
- `429` = rate limited (per-token: 6 batches/min, 20/hour, 2000
  messages/hour — normal 15-minute sync never hits this): queue kept,
  exponential backoff.
- Anything else / network error: whole batch kept for the next run.
- Batch cap 100 per request; a backlog drains up to 5 batches per run.
- The server re-judges urgency, corroboration and false alarms itself; the
  phone's `urgent` flag is advisory. The ASAP alert is local to the phone —
  sync does not re-alert.

## Project layout

```
app/src/main/java/com/crystrack/listener/
  WhatsAppListenerService.kt  capture gate: kill switch → WhatsApp → group → selected
  GroupFilter.kt              pure selection + sender-split logic (unit-tested)
  UrgentDetector.kt           pure urgent scoring + false-alarm guards (unit-tested)
  AlertNotifier.kt            ASAP alert, DND contract, silent copies
  CaptureQueue.kt             on-device text-only queue (caps + dedupe)
  SyncJobService.kt           batched JobScheduler sync (401 stop / 429 backoff)
  Prefs.kt                    settings; no shipped credentials
  MainActivity.kt             minimal settings UI
app/src/test/...              JUnit tests for detector + filter
```

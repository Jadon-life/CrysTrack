package com.crystrack.listener

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Captures WhatsApp notifications from SELECTED GROUPS ONLY.
 *
 * Guarantees, in order, for every notification that arrives:
 *  1. Kill switch on  -> discard, touch nothing.
 *  2. Not WhatsApp    -> discard.
 *  3. Not a group     -> discard. Friends/family one-to-one chats are never
 *                        read, stored, or modified; their popups are untouched.
 *  4. Group not selected -> discard instantly. Text is never stored or logged.
 *     (Exception: discovery mode records the group NAME only, no text, so the
 *     user can pick groups from a list. Off by default.)
 *  5. Selected group  -> text-only capture into the on-device queue; urgent
 *                        pattern -> ASAP local alert quoting the message.
 *
 * We never cancel or alter WhatsApp's notifications by default. Selected
 * groups stay "silent-but-posting" via Android's per-channel Silent setting
 * for WhatsApp group notifications (README); the optional experimental
 * toggle cancels + reposts a silent copy instead.
 *
 * Battery: this callback does a few string checks and, for selected groups
 * only, one small file append. No wakelocks, no polling, no media, no
 * network here — sync is batched separately by SyncJobService.
 */
class WhatsAppListenerService : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val prefs = Prefs(this)
        if (prefs.killSwitch) return
        if (sbn.packageName !in WHATSAPP_PACKAGES) return

        val extras = sbn.notification.extras ?: return
        val isGroup = extras.getBoolean(EXTRA_IS_GROUP_CONVERSATION, false)
        val conversationTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)
            ?.toString()
            ?: if (isGroup) extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() else null

        if (!isGroup) return // one-to-one: friends/family, untouched

        val group = conversationTitle?.takeIf { it.isNotBlank() } ?: return

        if (!GroupFilter.shouldCapture(true, group, prefs.selectedGroups)) {
            if (prefs.discoveryMode) {
                // Name only — never the message text.
                prefs.discoveredGroups = prefs.discoveredGroups + group
            }
            return // unselected group: discarded instantly
        }

        // Selected group: extract text. Prefer MessagingStyle messages
        // (sender + body per message); fall back to EXTRA_TEXT.
        val messages = extractMessages(extras)
        if (messages.isEmpty()) return

        val queue = CaptureQueue(this)
        for ((sender, rawText) in messages) {
            val (parsedSender, text) =
                if (sender != null) sender to rawText else GroupFilter.splitSender(rawText)
            if (text.isBlank()) continue
            // Media placeholders ("📷 Photo") carry no usable text and the
            // file itself is not in the notification — skip them.
            if (text in MEDIA_PLACEHOLDERS) continue

            val key = GroupFilter.dedupeKey(group, parsedSender, text)
            val verdict = UrgentDetector.evaluate(text, prefs.userName, prefs.userCourses)
            val added = queue.enqueue(
                CaptureQueue.Item(
                    group = group,
                    sender = parsedSender,
                    text = text.take(CaptureQueue.MAX_TEXT_CHARS),
                    timestampMs = sbn.postTime,
                    urgent = verdict.isUrgent,
                    dedupeKey = key,
                )
            )
            if (!added) continue // duplicate repost: no second alert

            if (verdict.isUrgent) {
                AlertNotifier.postUrgent(
                    context = this,
                    group = group,
                    sender = parsedSender,
                    text = text,
                    confidence = verdict.confidence,
                    reasons = verdict.reasons,
                    dndBreakthrough = prefs.dndBreakthrough,
                )
            }
            if (prefs.silenceSelectedExperimental) {
                // Replace WhatsApp's popup for this selected group with a
                // silent copy. Off by default; see Prefs/README trade-offs.
                try { cancelNotification(sbn.key) } catch (e: Exception) { /* keep original */ }
                AlertNotifier.postSilentCopy(this, group, parsedSender, text)
            }
        }
        SyncJobService.schedule(this)
    }

    /** (sender, text) pairs from MessagingStyle, or a single EXTRA_TEXT pair. */
    private fun extractMessages(extras: android.os.Bundle): List<Pair<String?, String>> {
        @Suppress("DEPRECATION")
        val parcelables = extras.getParcelableArray(Notification.EXTRA_MESSAGES)
        if (!parcelables.isNullOrEmpty()) {
            val out = mutableListOf<Pair<String?, String>>()
            for (p in parcelables) {
                val bundle = p as? android.os.Bundle ?: continue
                val text = bundle.getCharSequence("text")?.toString() ?: continue
                // "sender_person" (API 28+) carries a Person; older builds use "sender".
                val sender = (if (android.os.Build.VERSION.SDK_INT >= 28)
                    bundle.getParcelable<android.app.Person>("sender_person")?.name?.toString()
                else null)
                    ?: bundle.getCharSequence("sender")?.toString()
                out += sender to text
            }
            if (out.isNotEmpty()) return out
        }
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
            ?: extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
            ?: return emptyList()
        return listOf(null to text)
    }

    companion object {
        private val WHATSAPP_PACKAGES = setOf("com.whatsapp", "com.whatsapp.w4b")
        // MessagingStyle.EXTRA_IS_GROUP_CONVERSATION key.
        private const val EXTRA_IS_GROUP_CONVERSATION = "android.isGroupConversation"
        private val MEDIA_PLACEHOLDERS = setOf(
            "📷 Photo", "🎥 Video", "🎵 Audio", "🎤 Voice message",
            "📄 Document", "Photo", "Video", "GIF", "Sticker",
        )
    }
}

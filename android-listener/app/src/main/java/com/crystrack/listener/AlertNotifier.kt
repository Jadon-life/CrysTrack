package com.crystrack.listener

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

/**
 * Posts the ASAP alert for an urgent selected-group message.
 *
 * DND contract: by default the alert respects Do Not Disturb. It may break
 * through ONLY when (a) the user turned the breakthrough toggle on AND
 * (b) the user granted this app DND policy access in system Settings.
 * Android enforces (b): setBypassDnd(true) is ignored without policy access,
 * and we additionally check the current interruption filter ourselves so a
 * DND-period alert posts silently instead of buzzing.
 */
object AlertNotifier {
    const val CHANNEL_URGENT = "crystrack_urgent"
    const val CHANNEL_SILENT_COPY = "crystrack_silent_copy"

    fun ensureChannels(context: Context, dndBreakthrough: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val urgent = NotificationChannel(
            CHANNEL_URGENT, "Urgent class alerts", NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Venue changes, cancellations and deadlines from your selected WhatsApp groups"
            enableVibration(true)
            // Only takes effect with DND policy access; harmless otherwise.
            setBypassDnd(dndBreakthrough)
        }
        nm.createNotificationChannel(urgent)

        val silent = NotificationChannel(
            CHANNEL_SILENT_COPY, "Selected groups (silent)", NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Silent copies of selected-group messages (experimental silencing)"
            setShowBadge(true)
        }
        nm.createNotificationChannel(silent)
    }

    fun postUrgent(
        context: Context,
        group: String,
        sender: String?,
        text: String,
        confidence: String,
        reasons: List<String>,
        dndBreakthrough: Boolean,
    ) {
        ensureChannels(context, dndBreakthrough)
        val nm = context.getSystemService(NotificationManager::class.java) ?: return

        val dndActive = nm.currentInterruptionFilter !=
            NotificationManager.INTERRUPTION_FILTER_ALL
        val mayBreakThrough = dndBreakthrough &&
            nm.isNotificationPolicyAccessGranted
        val silentForDnd = dndActive && !mayBreakThrough

        val openApp = PendingIntent.getActivity(
            context, 0,
            Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val quote = if (sender != null) "$sender: \"$text\"" else "\"$text\""
        val body = buildString {
            append(quote)
            if (reasons.isNotEmpty()) append("\nWhy: ").append(reasons.joinToString(", "))
            append("  ·  ").append(confidence)
            if (silentForDnd) append("\n(Kept silent: Do Not Disturb is on)")
        }

        @Suppress("DEPRECATION")
        val notification = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            Notification.Builder(context, CHANNEL_URGENT)
        else Notification.Builder(context))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("⚠ $group — check now")
            .setContentText(quote)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setContentIntent(openApp)
            .setAutoCancel(true)
            // Respect DND unless breakthrough is fully authorised.
            .setOnlyAlertOnce(false)
            .apply {
                // Framework Builder has no setSilent (AndroidX only):
                // low priority + no defaults keeps it quiet under DND.
                if (silentForDnd) { setPriority(Notification.PRIORITY_LOW); setDefaults(0) }
                if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(
                    Notification.FOREGROUND_SERVICE_IMMEDIATE
                )
            }
            .build()

        // One alert per group: a newer urgent message replaces the older one
        // instead of stacking buzzes (false-alarm / spam safeguard).
        nm.notify(group.hashCode(), notification)
    }

    /** Silent repost used only by the experimental silencing toggle. */
    fun postSilentCopy(context: Context, group: String, sender: String?, text: String) {
        ensureChannels(context, dndBreakthrough = false)
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val body = if (sender != null) "$sender: $text" else text
        @Suppress("DEPRECATION")
        val notification = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            Notification.Builder(context, CHANNEL_SILENT_COPY)
        else Notification.Builder(context))
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle(group)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setPriority(Notification.PRIORITY_LOW)
            .setDefaults(0)
            .setAutoCancel(true)
            .build()
        nm.notify(("silent:$group").hashCode(), notification)
    }
}

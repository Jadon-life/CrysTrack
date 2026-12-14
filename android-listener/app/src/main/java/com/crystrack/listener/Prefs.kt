package com.crystrack.listener

import android.content.Context
import android.content.SharedPreferences

/** All user settings. Stored only on-device. No credentials ship in the APK. */
class Prefs(context: Context) {
    private val sp: SharedPreferences =
        context.getSharedPreferences("crystrack_listener", Context.MODE_PRIVATE)

    /** Kill switch: when true the listener discards everything immediately. */
    var killSwitch: Boolean
        get() = sp.getBoolean("kill_switch", false)
        set(v) = sp.edit().putBoolean("kill_switch", v).apply()

    /** Group names the user selected for capture. Everything else is ignored. */
    var selectedGroups: Set<String>
        get() = sp.getStringSet("selected_groups", emptySet()) ?: emptySet()
        set(v) = sp.edit().putStringSet("selected_groups", v).apply()

    /**
     * Discovery mode: record ONLY group names (never message text) so the
     * user can pick groups from a list instead of typing names exactly.
     * Off by default; the settings screen tells the user to turn it off
     * after picking.
     */
    var discoveryMode: Boolean
        get() = sp.getBoolean("discovery_mode", false)
        set(v) = sp.edit().putBoolean("discovery_mode", v).apply()

    var discoveredGroups: Set<String>
        get() = sp.getStringSet("discovered_groups", emptySet()) ?: emptySet()
        set(v) = sp.edit().putStringSet("discovered_groups", v).apply()

    /**
     * DND breakthrough: OFF by default. When off, urgent alerts respect
     * Do Not Disturb like any normal notification. When on (and the user has
     * also granted DND policy access in system Settings), the urgent channel
     * may bypass DND. Both conditions are required — see AlertNotifier.
     */
    var dndBreakthrough: Boolean
        get() = sp.getBoolean("dnd_breakthrough", false)
        set(v) = sp.edit().putBoolean("dnd_breakthrough", v).apply()

    /**
     * Experimental per-group silencing: cancel the selected group's WhatsApp
     * notification and repost a silent copy, so selected groups post without
     * popping up while other groups keep normal popups. OFF by default —
     * the recommended route is Android's per-channel "Silent" setting for
     * WhatsApp group notifications (see README). Reposting loses WhatsApp's
     * reply/mark-read actions on that notification.
     */
    var silenceSelectedExperimental: Boolean
        get() = sp.getBoolean("silence_selected", false)
        set(v) = sp.edit().putBoolean("silence_selected", v).apply()

    var userName: String
        get() = sp.getString("user_name", "") ?: ""
        set(v) = sp.edit().putString("user_name", v).apply()

    /** Comma-separated, e.g. "MTH101, PHY102, GST111". */
    var userCoursesCsv: String
        get() = sp.getString("user_courses", "") ?: ""
        set(v) = sp.edit().putString("user_courses", v).apply()

    val userCourses: List<String>
        get() = userCoursesCsv.split(",").map { it.trim() }.filter { it.isNotEmpty() }

    /**
     * CrysTrack API endpoint for batched sync. Placeholder by default:
     * sync does nothing until the user pastes a real HTTPS endpoint.
     * No real credentials are baked into this app, ever.
     */
    var syncEndpoint: String
        get() = sp.getString("sync_endpoint", PLACEHOLDER_ENDPOINT) ?: PLACEHOLDER_ENDPOINT
        set(v) = sp.edit().putString("sync_endpoint", v).apply()

    /** Bearer token the user pastes in settings. Never shipped in source. */
    var syncToken: String
        get() = sp.getString("sync_token", "") ?: ""
        set(v) = sp.edit().putString("sync_token", v).apply()

    /**
     * Set when the server answers 401/403 (token revoked/expired/wrong).
     * Sync then stops retrying — hammering a dead token wastes battery and
     * data — until the user saves fresh sync settings, which clears it.
     * The captured queue is kept, never dropped.
     */
    var syncAuthFailed: Boolean
        get() = sp.getBoolean("sync_auth_failed", false)
        set(v) = sp.edit().putBoolean("sync_auth_failed", v).apply()

    val syncConfigured: Boolean
        get() = syncEndpoint.startsWith("https://") &&
            syncEndpoint != PLACEHOLDER_ENDPOINT &&
            // CrysTrack listener tokens are ctw_ + 43-char secret, created
            // in CrysTrack History -> WhatsApp digest -> Live capture.
            syncToken.startsWith("ctw_") && syncToken.length == 47 &&
            !syncAuthFailed

    companion object {
        const val PLACEHOLDER_ENDPOINT =
            "https://YOUR-CRYSTRACK-DEPLOYMENT.example/api/whatsapp/listener-sync"
    }
}

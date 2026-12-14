package com.crystrack.listener

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast

/**
 * Minimal settings UI (programmatic views, no AndroidX/Compose).
 * Everything here writes to Prefs; the listener reads Prefs per notification,
 * so changes — including the kill switch — take effect immediately.
 */
class MainActivity : Activity() {

    private lateinit var prefs: Prefs
    private lateinit var statusView: TextView
    private lateinit var groupsBox: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        AlertNotifier.ensureChannels(this, prefs.dndBreakthrough)
        SyncJobService.schedule(this)
        setContentView(buildUi())
    }

    override fun onResume() {
        super.onResume()
        refreshStatus()
        refreshGroups()
    }

    private fun buildUi(): ScrollView {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 48, 48, 48)
        }
        fun label(text: String, size: Float = 16f) = TextView(this).apply {
            this.text = text; textSize = size
            setPadding(0, 28, 0, 8)
        }
        fun note(text: String) = TextView(this).apply {
            this.text = text; textSize = 13f
        }
        fun button(text: String, onClick: () -> Unit) = Button(this).apply {
            this.text = text; setOnClickListener { onClick() }
        }
        fun toggle(text: String, initial: Boolean, onChange: (Boolean) -> Unit) =
            Switch(this).apply {
                this.text = text; isChecked = initial
                setOnCheckedChangeListener { _, v -> onChange(v); refreshStatus() }
            }
        fun field(hint: String, initial: String) = EditText(this).apply {
            this.hint = hint; setText(initial)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        root.addView(label("CrysTrack Listener", 24f))
        statusView = note("")
        root.addView(statusView)

        root.addView(label("1. Turn on notification access"))
        root.addView(note(
            "Android only lets this app see WhatsApp notifications after you grant " +
            "Notification Access. If the switch is greyed out, that is Android's " +
            "\"restricted settings\" protection for sideloaded apps: go to Settings → " +
            "Apps → CrysTrack Listener → ⋮ (top right) → Allow restricted settings, " +
            "then come back here."
        ))
        root.addView(button("Open Notification Access settings") {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        })

        root.addView(label("2. Kill switch"))
        root.addView(toggle("STOP capturing everything", prefs.killSwitch) {
            prefs.killSwitch = it
            toast(if (it) "Listener stopped. Nothing is captured." else "Listener active.")
        })

        root.addView(label("3. Select WhatsApp groups"))
        root.addView(note(
            "Only selected groups are captured. Friends/family chats and every " +
            "unselected group are ignored completely — their popups stay normal. " +
            "Turn on discovery, let a message arrive in each group you want, then " +
            "tick them below and turn discovery OFF. Or type a group name exactly " +
            "as it appears in WhatsApp."
        ))
        root.addView(toggle(
            "Discovery mode (records group names only, never message text)",
            prefs.discoveryMode
        ) { prefs.discoveryMode = it })
        groupsBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(groupsBox)
        val manualGroup = field("Group name, exactly as in WhatsApp", "")
        root.addView(manualGroup)
        root.addView(button("Add this group") {
            val name = manualGroup.text.toString().trim()
            if (name.isNotEmpty()) {
                prefs.selectedGroups = prefs.selectedGroups + name
                manualGroup.setText("")
                refreshGroups(); refreshStatus()
            }
        })

        root.addView(label("4. Urgent alerts"))
        root.addView(note(
            "Venue changes, cancellations, deadlines and your name trigger an ASAP " +
            "alert quoting the message. Jokes and \"no change\" updates do not."
        ))
        val nameField = field("Your first name (e.g. Emmanuel)", prefs.userName)
        root.addView(nameField)
        val coursesField = field("Your courses, comma-separated (e.g. MTH101, PHY102)", prefs.userCoursesCsv)
        root.addView(coursesField)
        root.addView(button("Save name + courses") {
            prefs.userName = nameField.text.toString().trim()
            prefs.userCoursesCsv = coursesField.text.toString().trim()
            toast("Saved.")
        })
        root.addView(toggle(
            "Let urgent alerts break through Do Not Disturb",
            prefs.dndBreakthrough
        ) {
            prefs.dndBreakthrough = it
            AlertNotifier.ensureChannels(this, it)
        })
        root.addView(note(
            "Off by default: alerts respect DND. Breakthrough also needs DND policy " +
            "access granted below — both must be on."
        ))
        root.addView(button("Grant DND policy access (optional)") {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
        })
        root.addView(toggle(
            "Experimental: silence selected groups by reposting silently",
            prefs.silenceSelectedExperimental
        ) { prefs.silenceSelectedExperimental = it })
        root.addView(note(
            "Recommended instead: long-press a WhatsApp group notification → Settings → " +
            "set \"Group notifications\" to Silent. Groups then post without popping " +
            "up, and this app re-alerts only the urgent ones. The experimental toggle " +
            "cancels WhatsApp's notification and reposts a silent copy (loses reply / " +
            "mark-read buttons on that notification)."
        ))

        root.addView(label("5. Battery"))
        root.addView(note(
            "Text only, no polling, sync batched every ~15 minutes, unselected " +
            "messages discarded instantly. Still, some phones kill background apps " +
            "aggressively — whitelist this app so the listener is not stopped. On " +
            "Tecno/Infinix/Xiaomi also enable Autostart for CrysTrack Listener in " +
            "the phone's security/battery app."
        ))
        root.addView(button("Whitelist from battery optimisation") {
            val pm = getSystemService(PowerManager::class.java)
            if (pm?.isIgnoringBatteryOptimizations(packageName) == true) {
                toast("Already whitelisted.")
            } else {
                startActivity(
                    Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                        .setData(Uri.parse("package:$packageName"))
                )
            }
        })

        root.addView(label("6. Sync to CrysTrack (optional)"))
        root.addView(note(
            "Leave as-is and captured messages stay safely on this phone. To sync, " +
            "open CrysTrack -> History -> WhatsApp digest -> Live capture, create a " +
            "listener token, and paste the endpoint + token here. The token only " +
            "syncs WhatsApp batches into your account and can be revoked in " +
            "CrysTrack any time. Nothing is sent to the placeholder address."
        ))
        val endpointField = field("https://…/api/whatsapp/listener-sync", prefs.syncEndpoint)
        root.addView(endpointField)
        val tokenField = field("Token (ctw_…)", prefs.syncToken)
        root.addView(tokenField)
        root.addView(button("Save sync settings") {
            prefs.syncEndpoint = endpointField.text.toString().trim()
            prefs.syncToken = tokenField.text.toString().trim()
            // Fresh settings clear a previous 401 stop so sync can retry.
            prefs.syncAuthFailed = false
            SyncJobService.schedule(this)
            toast(
                when {
                    prefs.syncConfigured -> "Sync on (batched)."
                    prefs.syncToken.isNotEmpty() && !prefs.syncToken.startsWith("ctw_") ->
                        "That token does not look like a CrysTrack listener token (ctw_…)."
                    else -> "Sync off / not configured."
                }
            )
            refreshStatus()
        })

        return ScrollView(this).apply { addView(root) }
    }

    private fun refreshGroups() {
        if (!::groupsBox.isInitialized) return
        groupsBox.removeAllViews()
        val all = (prefs.discoveredGroups + prefs.selectedGroups).sorted()
        if (all.isEmpty()) {
            groupsBox.addView(TextView(this).apply {
                text = "No groups yet. Turn on discovery and wait for a group message, or add a name below."
                textSize = 13f
            })
            return
        }
        for (group in all) {
            groupsBox.addView(CheckBox(this).apply {
                text = group
                isChecked = group in prefs.selectedGroups
                setOnCheckedChangeListener { _, checked ->
                    prefs.selectedGroups =
                        if (checked) prefs.selectedGroups + group
                        else prefs.selectedGroups - group
                    refreshStatus()
                }
            })
        }
    }

    private fun refreshStatus() {
        if (!::statusView.isInitialized) return
        val enabled = isListenerEnabled(this)
        val queued = CaptureQueue(this).size()
        statusView.text = buildString {
            append(if (enabled) "● Notification access: ON\n" else "○ Notification access: OFF — step 1 needed\n")
            append(if (prefs.killSwitch) "● Kill switch: STOPPED\n" else "● Kill switch: off (capturing selected groups)\n")
            append("● Selected groups: ${prefs.selectedGroups.size}\n")
            append("● Captured waiting to sync: $queued\n")
            append(
                when {
                    prefs.syncAuthFailed ->
                        "● Sync: token rejected (revoked/expired?) — create a new token in CrysTrack, paste it in step 6. Queue kept."
                    prefs.syncConfigured -> "● Sync: configured (batched ~15 min)"
                    else -> "● Sync: off (on-device only)"
                }
            )
        }
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    companion object {
        fun isListenerEnabled(context: Context): Boolean {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return false
            // getEnabledNotificationListeners needs API 27+ via NotificationManager
            // on some builds; the Settings.Secure string works everywhere.
            val flat = Settings.Secure.getString(
                context.contentResolver, "enabled_notification_listeners"
            ) ?: return false
            val mine = ComponentName(context, WhatsAppListenerService::class.java)
            return flat.split(":").any {
                ComponentName.unflattenFromString(it) == mine
            }
        }
    }
}

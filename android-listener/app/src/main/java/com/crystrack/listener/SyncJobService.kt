package com.crystrack.listener

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Batched sync to the CrysTrack API (POST /api/whatsapp/listener-sync).
 *
 * Battery contract: JobScheduler periodic job, minimum 15-minute interval,
 * requires any network, persisted across reboot. No wakelock held by us,
 * no polling, no per-message network calls. If the endpoint/token are not
 * configured (placeholder defaults), the job exits immediately and captured
 * messages simply stay in the on-device queue for the digest.
 *
 * API contract (implemented server-side in CrysTrack, migration 0029):
 *   POST {endpoint}   (https://<your CrysTrack>/api/whatsapp/listener-sync)
 *   Authorization: Bearer ctw_<token created in CrysTrack History>
 *   Content-Type: application/json
 *   { "messages": [ {group, sender, text, timestamp_ms, urgent, dedupe_key}, ... ] }
 *   -> 2xx = accepted (or already known duplicates); those items leave the queue.
 *   -> 401/403 = token revoked/expired/wrong: stop retrying until the user
 *      saves fresh settings. Queue is kept.
 *   -> 429 = rate limited: keep queue, JobScheduler exponential backoff.
 *   -> anything else / network error = keep queue, retry next run.
 * The server re-judges urgency and false alarms itself; our `urgent` flag
 * is advisory (the ASAP alert already fired locally on this phone).
 */
class SyncJobService : JobService() {

    override fun onStartJob(params: JobParameters): Boolean {
        val prefs = Prefs(this)
        if (prefs.killSwitch || !prefs.syncConfigured) return false // nothing to do
        thread(name = "crystrack-sync") {
            var success = false
            try {
                val queue = CaptureQueue(this)
                success = true
                // Drain a backlog (phone was off / offline) in capped
                // batches, at most MAX_BATCHES_PER_RUN requests per run.
                var batches = 0
                while (batches < MAX_BATCHES_PER_RUN) {
                    val items = queue.readAll()
                    if (items.isEmpty()) break
                    val batch = items.take(MAX_BATCH)
                    val conn = (URL(prefs.syncEndpoint).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 15_000
                        readTimeout = 15_000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer ${prefs.syncToken}")
                    }
                    conn.outputStream.use {
                        it.write(CaptureQueue.batchJson(batch).toByteArray(Charsets.UTF_8))
                    }
                    val code = conn.responseCode
                    conn.disconnect()
                    batches++
                    when {
                        code in 200..299 -> queue.removeSynced(batch.map { it.dedupeKey }.toSet())
                        code == 401 || code == 403 -> {
                            // Dead token: stop until settings change. Do not
                            // reschedule (success=true) and keep the queue.
                            prefs.syncAuthFailed = true
                            break
                        }
                        else -> {
                            // 429 / 5xx / anything else: keep everything,
                            // JobScheduler backoff retries later.
                            success = false
                            break
                        }
                    }
                }
            } catch (e: Exception) {
                success = false // keep queue; JobScheduler backoff retries
            }
            jobFinished(params, !success)
        }
        return true // work continues on the background thread
    }

    override fun onStopJob(params: JobParameters): Boolean = true // reschedule

    companion object {
        private const val JOB_ID = 4201
        private const val MAX_BATCH = 100
        private const val MAX_BATCHES_PER_RUN = 5

        fun schedule(context: Context) {
            val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
            val job = JobInfo.Builder(
                JOB_ID, ComponentName(context, SyncJobService::class.java)
            )
                .setPeriodic(15 * 60 * 1000L) // Android minimum periodic interval
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .setBackoffCriteria(5 * 60 * 1000L, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                .build()
            scheduler.schedule(job)
        }

        fun cancel(context: Context) {
            context.getSystemService(JobScheduler::class.java)?.cancel(JOB_ID)
        }
    }
}

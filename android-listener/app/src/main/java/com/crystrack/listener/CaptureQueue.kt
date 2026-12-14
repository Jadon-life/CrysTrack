package com.crystrack.listener

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * On-device queue of captured messages (selected groups only, text only).
 *
 * Battery/storage safeguards:
 *  - text only, each message capped at [MAX_TEXT_CHARS] characters;
 *  - queue capped at [MAX_ITEMS] — oldest non-urgent items drop first;
 *  - plain JSON-lines file in internal storage, no database engine;
 *  - nothing here runs in the background; sync is a separate batched job.
 */
class CaptureQueue(context: Context) {
    private val file = File(context.filesDir, "capture_queue.jsonl")

    data class Item(
        val group: String,
        val sender: String?,
        val text: String,
        val timestampMs: Long,
        val urgent: Boolean,
        val dedupeKey: String,
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("group", group)
            put("sender", sender ?: JSONObject.NULL)
            put("text", text)
            put("timestamp_ms", timestampMs)
            put("urgent", urgent)
            put("dedupe_key", dedupeKey)
        }
    }

    @Synchronized
    fun enqueue(item: Item): Boolean {
        val existing = readAll()
        // Dedupe: WhatsApp reposts notifications (edits, summary updates).
        // Same group+sender+text within the queue = already captured.
        if (existing.any { it.dedupeKey == item.dedupeKey }) return false
        val capped = item.copy(text = item.text.take(MAX_TEXT_CHARS))
        var items = existing + capped
        if (items.size > MAX_ITEMS) {
            // Drop oldest non-urgent first; urgent items are kept longest.
            val overflow = items.size - MAX_ITEMS
            var dropped = 0
            items = items.filter { kept ->
                if (dropped < overflow && !kept.urgent) { dropped++; false } else true
            }
            if (items.size > MAX_ITEMS) items = items.takeLast(MAX_ITEMS)
        }
        writeAll(items)
        return true
    }

    @Synchronized
    fun readAll(): List<Item> {
        if (!file.exists()) return emptyList()
        return try {
            file.readLines().filter { it.isNotBlank() }.mapNotNull { line ->
                try {
                    val o = JSONObject(line)
                    Item(
                        group = o.getString("group"),
                        sender = if (o.isNull("sender")) null else o.getString("sender"),
                        text = o.getString("text"),
                        timestampMs = o.getLong("timestamp_ms"),
                        urgent = o.optBoolean("urgent", false),
                        dedupeKey = o.optString("dedupe_key", ""),
                    )
                } catch (e: Exception) { null }
            }
        } catch (e: Exception) { emptyList() }
    }

    /** Remove exactly the items that were successfully synced. */
    @Synchronized
    fun removeSynced(syncedKeys: Set<String>) {
        writeAll(readAll().filter { it.dedupeKey !in syncedKeys })
    }

    fun size(): Int = readAll().size

    private fun writeAll(items: List<Item>) {
        val tmp = File(file.parentFile, "capture_queue.tmp")
        tmp.writeText(items.joinToString("\n") { it.toJson().toString() })
        tmp.renameTo(file)
    }

    companion object {
        const val MAX_ITEMS = 500
        const val MAX_TEXT_CHARS = 2000

        fun batchJson(items: List<Item>): String =
            JSONObject().put("messages", JSONArray(items.map { it.toJson() })).toString()
    }
}

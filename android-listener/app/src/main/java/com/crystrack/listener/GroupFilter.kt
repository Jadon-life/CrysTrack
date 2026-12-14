package com.crystrack.listener

/**
 * Pure-logic group selection filter. No Android imports; unit-tested.
 *
 * The rule is strict and one-directional: ONLY a group conversation whose
 * name the user explicitly selected is captured. One-to-one chats
 * (friends/family) are never captured, even if a person's name happens to
 * match a selected group name. Unselected groups are discarded instantly —
 * their text is never stored, logged, or synced.
 */
object GroupFilter {

    fun normalize(name: String): String =
        name.trim().lowercase().replace(Regex("""\s+"""), " ")

    /**
     * @param isGroupConversation from WhatsApp's MessagingStyle flag
     * @param conversationTitle group name (null for one-to-one chats)
     * @param selectedGroups group names the user picked in settings
     */
    fun shouldCapture(
        isGroupConversation: Boolean,
        conversationTitle: String?,
        selectedGroups: Set<String>,
    ): Boolean {
        if (!isGroupConversation) return false          // friends/family: untouched
        val title = conversationTitle?.takeIf { it.isNotBlank() } ?: return false
        val normalizedSelected = selectedGroups.map { normalize(it) }.toSet()
        return normalize(title) in normalizedSelected
    }

    /**
     * WhatsApp group notifications carry text as "Sender Name: message".
     * Split that so the digest/alert can quote the sender separately.
     * One-to-one text has no such prefix; we never see it anyway.
     */
    fun splitSender(text: String): Pair<String?, String> {
        val idx = text.indexOf(": ")
        if (idx in 1..40) {
            val candidate = text.substring(0, idx)
            // Sender names don't contain sentence punctuation or newlines.
            if (!candidate.contains('\n') && !candidate.contains('.') &&
                !candidate.contains('?') && !candidate.contains('!')
            ) {
                return candidate.trim() to text.substring(idx + 2).trim()
            }
        }
        return null to text.trim()
    }

    /** Stable dedupe key: same group + same sender + same text = same message. */
    fun dedupeKey(group: String, sender: String?, text: String): String =
        (normalize(group) + "|" + normalize(sender ?: "") + "|" +
            normalize(text)).hashCode().toString()
}

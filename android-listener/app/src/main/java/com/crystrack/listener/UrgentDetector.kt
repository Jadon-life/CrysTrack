package com.crystrack.listener

/**
 * Pure-logic urgent-message detector. No Android imports, so it is fully
 * unit-testable on the JVM (see app/src/test).
 *
 * Design, from the user's real situation: selected class groups are captured
 * silently, so the ONLY thing that may interrupt him is a message that
 * changes what he must do soon — a venue change, a cancelled/moved class, a
 * deadline today/tomorrow, or his own name with an action attached.
 *
 * False alarms are a first-class concern: Nigerian class groups contain
 * jokes, questions ("is there class today?"), and "no change" updates. Those
 * must NOT fire an ASAP alert. They are still captured for the digest.
 */
object UrgentDetector {

    data class Result(
        val isUrgent: Boolean,
        val score: Int,
        val confidence: String, // "Sure" / "Fairly sure" / "Not sure"
        val reasons: List<String>,
    )

    // e.g. MTH101, PHY 102, GST111, CSC201, EEE 301
    private val COURSE_CODE = Regex("""\b[A-Za-z]{2,4}(?:-[A-Za-z]{2,4})?\s?\d{3}\b""")

    private val VENUE_WORDS = listOf(
        "venue", "hall", "lecture theatre", "lecture theater", "auditorium",
        "classroom", "laboratory", " lab", "block", "lt1", "lt2", "lt3",
        "engineering theatre", "new venue",
    )

    private val CHANGE_PHRASES = listOf(
        "change of venue", "venue change", "venue has changed", "moved to",
        "moving to", "shifted to", "now at", "now in", "instead of",
        "cancelled", "canceled", "postponed", "rescheduled", "no class",
        "class holds", "will hold", "holds at", "holds in", "venue is now",
        "correction", "ignore the previous", "ignore previous",
        "venue don change", "don move", "no go hold", "class no go hold",
        "impromptu test", "surprise test", "test go hold",
    )

    private val DEADLINE_WORDS = listOf(
        "deadline", "submit", "submission", "due", "closes", "closing",
        "test", "exam", "quiz", "assignment", "practical", "defense",
        "defence", "registration",
    )

    private val SOON_WORDS = listOf(
        "today", "tomorrow", "now", "immediately", "asap", "urgent",
        "this morning", "this afternoon", "this evening", "tonight",
        "by 8", "by 9", "by 10", "by 11", "by 12", "8am", "9am", "10am",
        "11am", "12pm", "1pm", "2pm", "3pm", "4pm",
    )

    /** Signals that this is banter, not an announcement. */
    private val JOKE_MARKERS = listOf(
        "😂", "🤣", "just kidding", "joking", "na joke", "prank", "lol",
        "lmao", "😹", "🤪",
    )

    /** "No change" updates must not alert as changes. */
    private val NO_CHANGE_PHRASES = listOf(
        "no change", "venue remains", "still at", "still in", "same venue",
        "as scheduled", "nothing changed", "no venue change",
    )

    /**
     * @param text message body (sender prefix already stripped)
     * @param userName e.g. "Emmanuel" — a direct call-out raises urgency
     * @param userCourses course codes the user takes, e.g. ["MTH101"]
     */
    fun evaluate(text: String, userName: String = "", userCourses: List<String> = emptyList()): Result {
        val t = " " + text.lowercase().trim() + " "
        val reasons = mutableListOf<String>()
        var score = 0

        val courseHit = COURSE_CODE.find(text)?.value?.replace(" ", "")?.replace("-", "")?.uppercase()
        val myCourse = courseHit != null && userCourses.any {
            it.replace(" ", "").replace("-", "").uppercase() == courseHit
        }
        if (courseHit != null) {
            score += if (myCourse) 3 else 2
            reasons += if (myCourse) "your course $courseHit" else "course code $courseHit"
        }

        val venue = VENUE_WORDS.any { t.contains(it) }
        if (venue) { score += 2; reasons += "venue mentioned" }

        val change = CHANGE_PHRASES.firstOrNull { t.contains(it) }
        if (change != null) { score += 3; reasons += "change: \"$change\"" }

        val deadline = DEADLINE_WORDS.any { t.contains(" $it") || t.contains("$it ") }
        val soon = SOON_WORDS.any { t.contains(it) }
        if (deadline && soon) { score += 3; reasons += "deadline/test + soon" }
        else if (deadline) { score += 1; reasons += "deadline/test mentioned" }
        else if (soon) { score += 1; reasons += "time pressure" }

        val nameHit = userName.isNotBlank() &&
            Regex("""\b${Regex.escape(userName.lowercase())}\b""").containsMatchIn(t)
        if (nameHit) { score += 2; reasons += "your name mentioned" }

        // ---- false-alarm guards (subtract, never add, and veto below) ----
        var guarded = false
        if (JOKE_MARKERS.any { t.contains(it) }) {
            score -= 4; reasons += "looks like a joke"; guarded = true
        }
        if (NO_CHANGE_PHRASES.any { t.contains(it) }) {
            score -= 4; reasons += "says no change"; guarded = true
        }
        val trimmed = text.trim()
        val isQuestion = trimmed.endsWith("?") &&
            listOf("is there", "any update", "who knows", "please confirm", "abeg")
                .any { t.contains(it) }
        if (isQuestion) {
            score -= 3; reasons += "question, not announcement"; guarded = true
        }

        // A venue-change announcement is urgent even without a course code,
        // because that is exactly the message that strands him at the wrong
        // hall — but never when a false-alarm guard fired.
        val strongChange = !guarded && change != null &&
            (venue || courseHit != null || soon)
        val urgent = strongChange || score >= 6

        val confidence = when {
            urgent && score >= 8 -> "Sure"
            urgent -> "Fairly sure"
            score >= 4 -> "Not sure"
            else -> "Not sure"
        }
        return Result(urgent, score, confidence, reasons)
    }
}

package com.crystrack.listener

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GroupFilterTest {

    private val selected = setOf("MTH101 Class Group", "EEE 100 Level")

    @Test fun selectedGroupCaptured() {
        assertTrue(GroupFilter.shouldCapture(true, "MTH101 Class Group", selected))
    }

    @Test fun selectedGroupCaseAndSpacingInsensitive() {
        assertTrue(GroupFilter.shouldCapture(true, "  mth101   class group ", selected))
    }

    @Test fun unselectedGroupDiscarded() {
        assertFalse(GroupFilter.shouldCapture(true, "Random Banter Group", selected))
    }

    @Test fun oneToOneNeverCapturedEvenIfNameMatches() {
        // A friend/family chat whose name matches a selected group must
        // still be untouched: group flag is mandatory.
        assertFalse(GroupFilter.shouldCapture(false, "MTH101 Class Group", selected))
    }

    @Test fun missingTitleDiscarded() {
        assertFalse(GroupFilter.shouldCapture(true, null, selected))
        assertFalse(GroupFilter.shouldCapture(true, "  ", selected))
    }

    @Test fun splitSenderFromGroupText() {
        val (sender, text) = GroupFilter.splitSender("Class Rep: venue changed to LT2")
        assertEquals("Class Rep", sender)
        assertEquals("venue changed to LT2", text)
    }

    @Test fun splitSenderLeavesPlainTextAlone() {
        val (sender, text) = GroupFilter.splitSender("Class holds by 9am. Bring your ID: it is compulsory")
        // Long prefix with a period is a sentence, not a sender name.
        assertEquals(null, sender)
        assertTrue(text.startsWith("Class holds"))
    }

    @Test fun dedupeKeyStable() {
        assertEquals(
            GroupFilter.dedupeKey("Group A", "Rep", "Venue changed"),
            GroupFilter.dedupeKey("group a", "rep", "venue  changed")
        )
    }
}

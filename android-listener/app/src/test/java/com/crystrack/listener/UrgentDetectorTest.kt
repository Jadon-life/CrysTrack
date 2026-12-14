package com.crystrack.listener

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UrgentDetectorTest {

    @Test fun venueChangeWithCourseIsUrgent() {
        val r = UrgentDetector.evaluate(
            "MTH101 change of venue: class now at Engineering Theatre by 9am",
            "Emmanuel", listOf("MTH101")
        )
        assertTrue(r.isUrgent)
    }

    @Test fun venueChangeWithoutCourseIsUrgent() {
        val r = UrgentDetector.evaluate("Change of venue, we are now at LT2")
        assertTrue(r.isUrgent)
    }

    @Test fun cancelledClassIsUrgent() {
        val r = UrgentDetector.evaluate("PHY102 class cancelled today, no class")
        assertTrue(r.isUrgent)
    }

    @Test fun deadlineTodayIsUrgentWithCourse() {
        val r = UrgentDetector.evaluate(
            "GST111 assignment submission deadline is today by 12pm",
            "Emmanuel", listOf("GST111")
        )
        assertTrue(r.isUrgent)
    }

    @Test fun jokeIsNotUrgent() {
        val r = UrgentDetector.evaluate(
            "MTH101 venue changed to my house 😂😂 just kidding"
        )
        assertFalse(r.isUrgent)
    }

    @Test fun noChangeUpdateIsNotUrgent() {
        val r = UrgentDetector.evaluate(
            "MTH101: no change, venue remains LT1 as scheduled"
        )
        assertFalse(r.isUrgent)
    }

    @Test fun questionIsNotUrgent() {
        val r = UrgentDetector.evaluate("Please is there MTH101 class today?")
        assertFalse(r.isUrgent)
    }

    @Test fun ordinaryChatIsNotUrgent() {
        val r = UrgentDetector.evaluate("Who has the notes from yesterday please")
        assertFalse(r.isUrgent)
    }

    @Test fun namePlusDeadlineIsUrgent() {
        val r = UrgentDetector.evaluate(
            "Emmanuel, submit the CSC201 assignment today, deadline closes by 4pm",
            "Emmanuel", listOf("CSC201")
        )
        assertTrue(r.isUrgent)
    }

    @Test fun hyphenatedUnilagCourseVenueChangeIsUrgent() {
        val r = UrgentDetector.evaluate(
            "LAG-CPE115 venue don change, class now at Engineering Theatre by 10am",
            "Emmanuel", listOf("LAG-CPE115")
        )
        assertTrue(r.isUrgent)
    }

    @Test fun impromptuTestTodayIsUrgent() {
        val r = UrgentDetector.evaluate("Impromptu test for MTH101 today by 2pm, come with calculator")
        assertTrue(r.isUrgent)
    }

    @Test fun correctionIsUrgent() {
        val r = UrgentDetector.evaluate(
            "Correction: ignore the previous message, PHY102 now in the lab"
        )
        assertTrue(r.isUrgent)
    }
}

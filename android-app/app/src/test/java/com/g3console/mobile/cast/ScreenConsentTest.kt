package com.g3console.mobile.cast

import android.app.Activity
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
class ScreenConsentTest {
    @Test fun grantsOnlyAnApprovedProjectionWithData() {
        assertTrue(ScreenConsent.granted(Activity.RESULT_OK, true))
        assertFalse(ScreenConsent.granted(Activity.RESULT_CANCELED, true))
        assertFalse(ScreenConsent.granted(Activity.RESULT_OK, false))
    }
}

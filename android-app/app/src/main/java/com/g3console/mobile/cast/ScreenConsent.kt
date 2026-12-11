package com.g3console.mobile.cast

import android.app.Activity
internal object ScreenConsent {
    fun granted(resultCode: Int, hasData: Boolean): Boolean = resultCode == Activity.RESULT_OK && hasData
}

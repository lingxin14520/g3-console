package com.g3console.mobile.usb

import java.util.concurrent.CopyOnWriteArrayList

/** Holds the active USB ADB connection to DJI Goggles 3 across Activity and Services. */
object G3SessionHolder {
    @Volatile var adb: UsbAdbClient? = null
    @Volatile var castRunning: Boolean = false
    @Volatile var controlMode: String = "cursor" // "cursor" | "scroll"
    private val logListeners = CopyOnWriteArrayList<(String) -> Unit>()

    fun addLogListener(listener: (String) -> Unit) { logListeners.add(listener) }
    fun removeLogListener(listener: (String) -> Unit) { logListeners.remove(listener) }

    fun log(msg: String) {
        for (l in logListeners) l(msg)
    }

    fun disconnect() {
        val client = adb
        adb = null
        try { client?.close() } catch (_: Exception) {}
    }
}

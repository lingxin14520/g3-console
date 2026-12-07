package com.g3console.mobile.control

import com.g3console.mobile.usb.G3SessionHolder
import com.g3console.mobile.usb.UsbAdbClient
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reads DJI Goggles 3 5-way joystick & BACK button from /dev/input/event* over USB ADB
 * (ported from g3-console/src/telemetry.ts) and dispatches them to GogglesControlAccessibilityService.
 */
object GogglesInputReader {
    private val running = AtomicBoolean(false)
    private val threads = mutableListOf<Thread>()
    private val streams = mutableListOf<UsbAdbClient.AdbStream>()

    private val buttons = mapOf(
        0x0067 to "上", 0x006c to "下", 0x0069 to "左", 0x006a to "右",
        0x001c to "确认", 0x0160 to "确认", 0x013a to "确认", 0x009e to "返回",
        0x0220 to "上", 0x0221 to "下", 0x0222 to "左", 0x0223 to "右"
    )
    private val actions = arrayOf("松开", "按下", "长按")

    fun isRunning(): Boolean = running.get()

    fun start(adb: UsbAdbClient, onEvent: (String) -> Unit) {
        if (!running.compareAndSet(false, true)) return
        Thread {
            try {
                val namesOut = adb.shell("for d in /sys/class/input/event*; do [ -e \"\$d\" ] && printf \"%s=%s\\n\" \"\$(basename \"\$d\")\" \"\$(cat \"\$d/device/name\" 2>/dev/null)\"; done")
                val nodes = parseSysfsNodes(namesOut)
                if (nodes.isEmpty()) {
                    G3SessionHolder.log("未在眼镜上找到输入节点。")
                    stop()
                    return@Thread
                }
                val abi = adb.shell("uname -m").trim()
                val recordSize = if (abi.contains("64")) 24 else 16
                G3SessionHolder.log("已启动眼镜五向摇杆 + 穿越摇杆 3 监听：${nodes.keys.joinToString()}")

                for ((name, path) in nodes) {
                    val stream = adb.openStream("shell:exec cat $path 2>/dev/null")
                    synchronized(streams) { streams.add(stream) }
                    val t = Thread {
                        var pending = ByteArray(0)
                        var curX = 960
                        var curY = 540
                        var dirty = false
                        var lastSent = 0L
                        var trackingDown = false
                        while (running.get() && !stream.closed.get()) {
                            val chunk = stream.readChunk(400) ?: continue
                            val data = pending + chunk
                            var offset = 0
                            while (offset + recordSize <= data.size) {
                                val fields = offset + recordSize - 8
                                val bb = ByteBuffer.wrap(data, fields, 8).order(ByteOrder.LITTLE_ENDIAN)
                                val type = bb.short.toInt() and 0xFFFF
                                val code = bb.short.toInt() and 0xFFFF
                                val value = bb.int
                                if (name == "ext_touch") {
                                    if (type == 3) {
                                        when (code) {
                                            0x35 -> { curX = value; dirty = true }
                                            0x36 -> { curY = value; dirty = true }
                                            0x39 -> {
                                                if (value >= 0 && !trackingDown) {
                                                    trackingDown = true
                                                    GogglesControlAccessibilityService.instance?.tapCurrentCursor()
                                                    onEvent("穿越摇杆 3 · 点击")
                                                } else if (value < 0) {
                                                    trackingDown = false
                                                }
                                            }
                                        }
                                    } else if (type == 0 && code == 0 && dirty) {
                                        val now = System.currentTimeMillis()
                                        if (now - lastSent >= 16) {
                                            lastSent = now
                                            dirty = false
                                            GogglesControlAccessibilityService.instance?.setCursorNormalized(curX / 1919f, curY / 1079f)
                                        }
                                    }
                                } else if (name == "wheel_keys" || name == "ext_key") {
                                    if (type == 1 && value != 0) {
                                        when (code) {
                                            103, 104, 115 -> { GogglesControlAccessibilityService.instance?.scrollVertical(false); onEvent("穿越摇杆 3 · 上滚") }
                                            108, 109, 114 -> { GogglesControlAccessibilityService.instance?.scrollVertical(true); onEvent("穿越摇杆 3 · 下滚") }
                                            1, 14, 158 -> { GogglesControlAccessibilityService.instance?.navigateBack(); onEvent("穿越摇杆 3 · 返回") }
                                            28, 57, 96, 352 -> { GogglesControlAccessibilityService.instance?.tapCurrentCursor(); onEvent("穿越摇杆 3 · 确认") }
                                        }
                                    }
                                } else {
                                    decode(type, code, value)?.let { ev ->
                                        onEvent(ev)
                                        GogglesControlAccessibilityService.instance?.handleStickEvent(ev)
                                    }
                                }
                                offset += recordSize
                            }
                            pending = data.copyOfRange(offset, data.size)
                        }
                    }.apply { isDaemon = true; start() }
                    synchronized(threads) { threads.add(t) }
                }
            } catch (e: Exception) {
                G3SessionHolder.log("摇杆监听异常：${e.message}")
                stop()
            }
        }.apply { isDaemon = true; start() }
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        synchronized(streams) {
            streams.forEach { it.close() }
            streams.clear()
        }
        synchronized(threads) {
            threads.forEach { it.interrupt() }
            threads.clear()
        }
        G3SessionHolder.log("已停止眼镜摇杆监听。")
    }

    private fun parseSysfsNodes(namesOut: String): Map<String, String> {
        val wanted = setOf("omc_keys", "gpio_keys", "ext_touch", "ext_key", "wheel_keys")
        val result = linkedMapOf<String, String>()
        for (line in namesOut.lines()) {
            val idx = line.indexOf('=')
            if (idx <= 0) continue
            val ev = line.substring(0, idx).trim()
            val name = line.substring(idx + 1).trim()
            if (name in wanted) result[name] = "/dev/input/$ev"
        }
        return result
    }

    private fun decode(type: Int, code: Int, value: Int): String? {
        if (type == 1) {
            val btn = buttons[code] ?: return null
            val act = actions.getOrNull(value) ?: return null
            return "$btn · $act"
        }
        if (type == 3 && (code == 0x10 || code == 0x11)) {
            val horiz = code == 0x10
            return when (value) {
                -1 -> if (horiz) "左 · 拨动" else "上 · 拨动"
                1 -> if (horiz) "右 · 拨动" else "下 · 拨动"
                0 -> "摇杆回中"
                else -> null
            }
        }
        return null
    }
}

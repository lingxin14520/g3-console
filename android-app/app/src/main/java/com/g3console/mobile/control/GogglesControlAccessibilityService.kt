package com.g3console.mobile.control

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Color
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import com.g3console.mobile.usb.G3SessionHolder

/**
 * AccessibilityService that lets the user operate the Android phone (including Via Browser
 * and any other app) directly from inside DJI Goggles 3 using the 5-way joystick & BACK button.
 *
 * Supports:
 * - Cursor mode: move floating red cursor, press Confirm to tap, long-press Confirm to scroll, Back = system Back.
 * - Scroll mode: Up/Down smooth page scroll, Left/Right horizontal swipe, Confirm = tap center, Back = system Back.
 */
class GogglesControlAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile var instance: GogglesControlAccessibilityService? = null
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var wm: WindowManager? = null
    private var cursorView: View? = null
    private var cursorParams: WindowManager.LayoutParams? = null
    private var cursorX = 540
    private var cursorY = 960
    private var screenW = 1080
    private var screenH = 1920

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        val dm = resources.displayMetrics
        screenW = dm.widthPixels
        screenH = dm.heightPixels
        cursorX = screenW / 2
        cursorY = screenH / 2
        setupCursorOverlay()
        G3SessionHolder.log("无障碍操控服务已就绪：可用眼镜五向摇杆直接操作手机。")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    override fun onDestroy() {
        removeCursorOverlay()
        if (instance === this) instance = null
        super.onDestroy()
    }

    private fun setupCursorOverlay() {
        mainHandler.post {
            try {
                wm = getSystemService(WINDOW_SERVICE) as WindowManager
                val dot = View(this).apply {
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(Color.argb(220, 45, 126, 247))
                        setStroke(4, Color.WHITE)
                    }
                }
                val size = 34
                val lp = WindowManager.LayoutParams(
                    size, size,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    x = cursorX - size / 2
                    y = cursorY - size / 2
                }
                wm?.addView(dot, lp)
                cursorView = dot
                cursorParams = lp
            } catch (_: Exception) {}
        }
    }

    private fun removeCursorOverlay() {
        mainHandler.post {
            try {
                cursorView?.let { wm?.removeView(it) }
            } catch (_: Exception) {}
            cursorView = null
            cursorParams = null
        }
    }

    private fun moveCursor(dx: Int, dy: Int) {
        cursorX = (cursorX + dx).coerceIn(20, screenW - 20)
        cursorY = (cursorY + dy).coerceIn(40, screenH - 40)
        updateCursorPosition()
    }

    /** DJI RC Motion 3 absolute AR cursor (normalized 0..1 from 1920x1080 ext_touch). */
    fun setCursorNormalized(nx: Float, ny: Float) {
        cursorX = (nx.coerceIn(0f, 1f) * (screenW - 1)).toInt().coerceIn(20, screenW - 20)
        cursorY = (ny.coerceIn(0f, 1f) * (screenH - 1)).toInt().coerceIn(40, screenH - 40)
        updateCursorPosition()
    }

    fun tapCurrentCursor() {
        tap(cursorX.toFloat(), cursorY.toFloat())
    }

    fun scrollVertical(down: Boolean) {
        if (down) swipe(screenW / 2f, screenH * 0.72f, screenW / 2f, screenH * 0.35f, 200)
        else swipe(screenW / 2f, screenH * 0.35f, screenW / 2f, screenH * 0.72f, 200)
    }

    fun navigateBack() {
        performGlobalAction(GLOBAL_ACTION_BACK)
    }

    private fun updateCursorPosition() {
        mainHandler.post {
            val view = cursorView ?: return@post
            val lp = cursorParams ?: return@post
            lp.x = cursorX - lp.width / 2
            lp.y = cursorY - lp.height / 2
            try { wm?.updateViewLayout(view, lp) } catch (_: Exception) {}
        }
    }

    fun handleStickEvent(eventText: String) {
        val isPress = eventText.endsWith("· 按下") || eventText.endsWith("· 拨动")
        val isHold = eventText.endsWith("· 长按")
        if (!isPress && !isHold) return

        val scrollMode = G3SessionHolder.controlMode == "scroll"
        when {
            eventText.startsWith("上") -> {
                if (scrollMode) swipe(screenW / 2f, screenH * 0.35f, screenW / 2f, screenH * 0.72f, 220)
                else moveCursor(0, if (isHold) -110 else -65)
            }
            eventText.startsWith("下") -> {
                if (scrollMode) swipe(screenW / 2f, screenH * 0.72f, screenW / 2f, screenH * 0.35f, 220)
                else moveCursor(0, if (isHold) 110 else 65)
            }
            eventText.startsWith("左") -> {
                if (scrollMode) performGlobalAction(GLOBAL_ACTION_BACK)
                else moveCursor(if (isHold) -110 else -65, 0)
            }
            eventText.startsWith("右") -> {
                if (scrollMode) swipe(screenW * 0.8f, screenH / 2f, screenW * 0.2f, screenH / 2f, 200)
                else moveCursor(if (isHold) 110 else 65, 0)
            }
            eventText.startsWith("确认") -> {
                if (isHold) {
                    swipe(screenW / 2f, screenH * 0.70f, screenW / 2f, screenH * 0.30f, 220)
                } else {
                    tap(cursorX.toFloat(), cursorY.toFloat())
                }
            }
            eventText.startsWith("返回") -> {
                if (isHold) performGlobalAction(GLOBAL_ACTION_HOME)
                else performGlobalAction(GLOBAL_ACTION_BACK)
            }
        }
    }

    private fun tap(x: Float, y: Float) {
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 50))
            .build()
        mainHandler.post { dispatchGesture(gesture, null, null) }
    }

    private fun swipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long) {
        val path = Path().apply { moveTo(x1, y1); lineTo(x2, y2) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, durationMs))
            .build()
        mainHandler.post { dispatchGesture(gesture, null, null) }
    }
}

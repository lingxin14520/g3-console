package com.g3console.mobile.cast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.g3console.mobile.usb.G3SessionHolder
import com.g3console.mobile.usb.UsbAdbClient
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Foreground MediaProjection service that casts the entire Android phone screen
 * (including Via Browser or any app) to DJI Goggles 3 over USB-C ADB,
 * OR to PC g3-console over LAN HTTP (/frame).
 */
class ScreenCastService : Service() {
    companion object {
        const val ACTION_START = "com.g3console.mobile.cast.START"
        const val ACTION_STOP = "com.g3console.mobile.cast.STOP"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_DATA = "data"
        const val EXTRA_TARGET = "target" // "usb" | "lan"
        const val EXTRA_LAN_URL = "lanUrl"
        const val EXTRA_HEIGHT = "height"
        private const val CHANNEL_ID = "g3_cast_channel"
        private const val NOTIF_ID = 1001
        private const val FB_RECEIVER_VENDOR = "/vendor/natartos/apps/stream/fb_receiver"
        private const val FB_PIPE = "/data/local/tmp/fb_pipe"
        private const val FB_STOP = "/data/local/tmp/fb_stop"
    }

    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var adbStream: UsbAdbClient.AdbStream? = null
    private val sending = AtomicBoolean(false)
    private val running = AtomicBoolean(false)
    private var targetMode = "usb"
    private var lanFrameUrl = ""
    private var lastFrameAt = 0L
    private var frameCount = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopCast()
            stopSelf()
            return START_NOT_STICKY
        }

        if (running.get()) return START_NOT_STICKY
        ensureNotificationChannel()
        startForeground(NOTIF_ID, buildNotification("正在投屏到 DJI Goggles 3…"))

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, android.app.Activity.RESULT_CANCELED) ?: android.app.Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val data: Intent? = intent?.getParcelableExtra(EXTRA_DATA)
        targetMode = intent?.getStringExtra(EXTRA_TARGET) ?: "usb"
        lanFrameUrl = intent?.getStringExtra(EXTRA_LAN_URL) ?: ""
        val capHeight = intent?.getIntExtra(EXTRA_HEIGHT, 720) ?: 720

        if (!ScreenConsent.granted(resultCode, data != null) || data == null) {
            G3SessionHolder.log("投屏授权无效，已取消。")
            stopSelf()
            return START_NOT_STICKY
        }

        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projection = try { mpm.getMediaProjection(resultCode, data) } catch (_: SecurityException) { null }
        if (projection == null) {
            G3SessionHolder.log("无法创建 MediaProjection。")
            stopSelf()
            return START_NOT_STICKY
        }

        running.set(true)
        G3SessionHolder.castRunning = true
        workerThread = HandlerThread("G3CastWorker").apply { start() }
        workerHandler = Handler(workerThread!!.looper)
        projection?.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() { stopCast(); stopSelf() }
        }, workerHandler)

        workerHandler?.post {
            try {
                if (targetMode == "usb") openGogglesReceiver()
                startCapture(capHeight)
            } catch (e: Exception) {
                G3SessionHolder.log("启动投屏失败：${e.message}")
                stopCast()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun openGogglesReceiver() {
        val adb = G3SessionHolder.adb ?: throw IllegalStateException("G3 眼镜未连接。")
        val hasVendor = adb.shell("[ -x $FB_RECEIVER_VENDOR ] && echo OK || echo NO").contains("OK")
        check(hasVendor) { "眼镜上找不到已安装的 fb_receiver，请先启动 Natartos。" }
        val receiver = FB_RECEIVER_VENDOR
        check(adb.shell("rm -f $FB_STOP && echo OK").trim() == "OK") { "接收端未就绪" }
        val isPipe = adb.shell("[ -p $FB_PIPE ] && echo PIPE || echo NONE").contains("PIPE")
        adbStream = adb.openStream(if (isPipe) "shell:cat > $FB_PIPE" else "shell:$receiver")
        G3SessionHolder.log("已连接眼镜投屏接收端，开始推送手机画面。")
    }

    private fun startCapture(capHeight: Int) {
        val dm = resources.displayMetrics
        val aspect = dm.widthPixels.toFloat() / dm.heightPixels.toFloat()
        val height = capHeight
        val width = (height * aspect).toInt().coerceAtLeast(320) and 1.inv()

        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        virtualDisplay = projection?.createVirtualDisplay(
            "G3Cast",
            width,
            height,
            dm.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader!!.surface,
            null,
            workerHandler
        )

        imageReader?.setOnImageAvailableListener({ reader ->
            val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
            val now = System.currentTimeMillis()
            if (!running.get() || now - lastFrameAt < 45 || !sending.compareAndSet(false, true)) {
                image.close()
                return@setOnImageAvailableListener
            }
            lastFrameAt = now
            try {
                val plane = image.planes[0]
                val rowPadding = plane.rowStride - plane.pixelStride * width
                val bmp = Bitmap.createBitmap(width + rowPadding / plane.pixelStride, height, Bitmap.Config.ARGB_8888)
                bmp.copyPixelsFromBuffer(plane.buffer)
                val cropped = if (rowPadding > 0) Bitmap.createBitmap(bmp, 0, 0, width, height) else bmp

                val baos = ByteArrayOutputStream()
                cropped.compress(Bitmap.CompressFormat.JPEG, 66, baos)
                if (cropped !== bmp) cropped.recycle()
                bmp.recycle()

                val jpeg = baos.toByteArray()
                if (targetMode == "usb") {
                    pushToGogglesUsb(jpeg)
                } else {
                    pushToLan(jpeg)
                }
                frameCount++
                if (frameCount % 60 == 0) {
                    G3SessionHolder.log("投屏运行中（已发送 $frameCount 帧）")
                }
            } catch (e: Exception) {
                G3SessionHolder.log("推流中断：${e.message}")
                stopCast()
                stopSelf()
            } finally {
                image.close()
                sending.set(false)
            }
        }, workerHandler)
    }

    private fun pushToGogglesUsb(jpeg: ByteArray) {
        val stream = adbStream ?: throw IllegalStateException("USB 投屏流已关闭")
        val header = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(jpeg.size).array()
        stream.write(header)
        stream.write(jpeg)
    }

    private fun pushToLan(jpeg: ByteArray) {
        val u = try { java.net.URI(lanFrameUrl) } catch (_: Exception) { throw IllegalArgumentException("无效配对链接") }
        val secret = u.rawFragment ?: ""
        require(u.scheme == "g3pair" && u.host != null && u.userInfo == null && u.port in 1024..65535 &&
            u.rawPath == "/" && u.rawQuery == null && secret.matches(Regex("[a-f0-9]{64}"))) { "请重新复制配对链接" }
        val key = ByteArray(32) { i -> secret.substring(i*2,i*2+2).toInt(16).toByte() }
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(key,"AES"))
        val plain = ByteBuffer.allocate(8+jpeg.size).putLong(System.currentTimeMillis()).put(jpeg).array()
        val body = cipher.iv + cipher.doFinal(plain)
        val conn = URL("http",u.host,u.port,"/frame").openConnection() as HttpURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.connectTimeout = 2000
            conn.readTimeout = 3000
            conn.setRequestProperty("Content-Type","application/vnd.g3.frame")
            conn.setFixedLengthStreamingMode(body.size)
            conn.outputStream.use { it.write(body) }
            check(conn.responseCode == 204) { "接收端拒绝帧，请检查配对链接和手机时间" }
        } finally { conn.disconnect();key.fill(0) }
    }

    private fun stopCast() {
        if (!running.compareAndSet(true, false)) return
        G3SessionHolder.castRunning = false
        lanFrameUrl = ""
        try { virtualDisplay?.release() } catch (_: Exception) {}
        try { imageReader?.close() } catch (_: Exception) {}
        try { projection?.stop() } catch (_: Exception) {}
        if (targetMode == "usb") {
            try { G3SessionHolder.adb?.shell("touch $FB_STOP", 1000) } catch (_: Exception) {}
        }
        try { adbStream?.close() } catch (_: Exception) {}
        adbStream = null
        workerThread?.quitSafely()
        G3SessionHolder.log("手机投屏已停止。")
    }

    override fun onDestroy() {
        stopCast()
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "G3 手机投屏", NotificationManager.IMPORTANCE_LOW)
            )
        }
    }

    private fun buildNotification(text: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("G3 手机控制台")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setOngoing(true)
            .build()
    }
}
